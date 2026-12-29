import { existsSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveDatabasePath } from './harness-event-archive.mjs';
import { extractCodeStructure, findSymbolDefinitions } from './code-structure.mjs';
import { openHarnessDatabase } from './harness-store-schema.mjs';
import { logsDir } from './logger.mjs';
import { readPersistentJsonFile } from './persistent-json-store.mjs';
import { resolveStoreFile } from './platform/paths.mjs';
import { createPromptSecretRedactor } from './prompt-secret-redactor.mjs';
import { resolveReleaseChannel } from './release-channel.mjs';
import {
  readProcessOutputLogs,
  readRunContinuationState,
  readRunGoal,
  readRunResponse,
  readRunThinking
} from './run-response-store.mjs';
import { redactRuntimeArgv } from './runtime-log-redaction.mjs';
import { diagnoseThreadHistory, readThreadHistory, scanThreadDiagnosticErrors } from './thread-history-reader.mjs';

const HEADER_SECRET_RE = /(\b(?:authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization)\s*[:=]\s*)([^\r\n;,]{4,})/giu;
const URL_SECRET_PARAM_RE = /([?&](?:token|access_token|refresh_token|api_key|apikey|key|secret|sig|signature|auth|password|passwd|session|cookie)=)([^&#\s]+)/giu;
const MAX_HOST_LOG_FILES = 6;
const MAX_HOST_LOG_TAIL_BYTES = 512 * 1024;
const MAX_LOG_LINE_CHARS = 500;
const MAX_FAILURE_TRACE_SLICE = 20;

export const FAILURE_TAXONOMY = Object.freeze({
  POLICY_OR_APPROVAL_DENIED: 'POLICY_OR_APPROVAL_DENIED',
  LEASE_OR_SANDBOX_BLOCKED: 'LEASE_OR_SANDBOX_BLOCKED',
  WEB_NETWORK_FAILURE: 'WEB_NETWORK_FAILURE',
  SHELL_COMMAND_FAILURE: 'SHELL_COMMAND_FAILURE',
  TOOL_SCHEMA_OR_ARG_ERROR: 'TOOL_SCHEMA_OR_ARG_ERROR',
  TOOL_OUTPUT_CONTRACT_ERROR: 'TOOL_OUTPUT_CONTRACT_ERROR',
  TOOL_RUNTIME_EXCEPTION: 'TOOL_RUNTIME_EXCEPTION'
});

const DIAGNOSTIC_TOOL_SOURCE_INDEX = Object.freeze({
  'web.fetch': ['runtime/src/web-lookup.mjs', 'runtime/src/controlled-tools.mjs', 'runtime/src/restricted-network-adapter.mjs', 'runtime/src/tool-registry.mjs', 'runtime/src/host/task-workspace-wiring.mjs', 'runtime/src/decision/engine.mjs'],
  'web.search': ['runtime/src/web-lookup.mjs', 'runtime/src/controlled-tools.mjs', 'runtime/src/restricted-network-adapter.mjs', 'runtime/src/tool-registry.mjs', 'runtime/src/host/task-workspace-wiring.mjs', 'runtime/src/decision/engine.mjs'],
  'network.request': ['runtime/src/controlled-tools.mjs', 'runtime/src/restricted-network-adapter.mjs', 'runtime/src/tool-registry.mjs', 'runtime/src/host/task-workspace-wiring.mjs', 'runtime/src/web-lookup.mjs', 'runtime/src/decision/engine.mjs'],
  'shell.execute': ['runtime/src/controlled-tools.mjs', 'runtime/src/tool-registry.mjs', 'runtime/src/platform/executor.mjs', 'runtime/src/restricted-windows-executor.mjs'],
  'test.execute': ['runtime/src/controlled-tools.mjs', 'runtime/src/tool-registry.mjs', 'runtime/src/decision/build-test-verification.mjs'],
  'file.write': ['runtime/src/controlled-tools.mjs', 'runtime/src/tool-registry.mjs', 'runtime/src/host/task-workspace-wiring.mjs'],
  'file.patch': ['runtime/src/controlled-tools.mjs', 'runtime/src/tool-registry.mjs', 'runtime/src/text-patch.mjs'],
  'browser.open': ['runtime/src/playwright-host.mjs', 'runtime/src/controlled-tools.mjs', 'runtime/src/tool-registry.mjs'],
  'browser.interact': ['runtime/src/playwright-host.mjs', 'runtime/src/controlled-tools.mjs', 'runtime/src/tool-registry.mjs'],
  'diagnostics.diagnose_task': ['runtime/src/diagnosis-subagent.mjs', 'runtime/src/task-diagnostics.mjs', 'runtime/src/tool-registry.mjs'],
  'diagnostics.inspect_task': ['runtime/src/diagnosis-subagent.mjs', 'runtime/src/task-diagnostics.mjs', 'runtime/src/thread-history-reader.mjs', 'runtime/src/tool-registry.mjs'],
  'diagnostics.read_process_log': ['runtime/src/diagnosis-subagent.mjs', 'runtime/src/task-diagnostics.mjs', 'runtime/src/run-response-store.mjs'],
  'diagnostics.get_event_detail': ['runtime/src/diagnosis-subagent.mjs', 'runtime/src/task-diagnostics.mjs'],
  'diagnostics.read_host_logs': ['runtime/src/diagnosis-subagent.mjs', 'runtime/src/task-diagnostics.mjs'],
  'diagnostics.list_tasks': ['runtime/src/diagnosis-subagent.mjs', 'runtime/src/task-diagnostics.mjs', 'runtime/src/thread-history-reader.mjs'],
  'diagnostics.aggregate_rsi': ['runtime/src/diagnosis-subagent.mjs', 'runtime/src/task-diagnostics.mjs', 'runtime/src/thread-history-reader.mjs'],
  'subagent.run_parallel': ['runtime/src/subagent-runtime.mjs', 'runtime/src/subagent-worktree.mjs'],
  'subagent.followup': ['runtime/src/subagent-runtime.mjs', 'runtime/src/subagent-worktree.mjs'],
  'subagent.wait': ['runtime/src/subagent-runtime.mjs', 'runtime/src/subagent-worktree.mjs'],
  'subagent.integrate': ['runtime/src/subagent-runtime.mjs', 'runtime/src/subagent-worktree.mjs'],
  'connector.list': ['runtime/src/connector-tools.mjs', 'runtime/src/connector-host.mjs', 'runtime/src/mcp-host.mjs', 'runtime/src/tool-registry.mjs'],
  'connector.call': ['runtime/src/connector-tools.mjs', 'runtime/src/connector-host.mjs', 'runtime/src/mcp-host.mjs', 'runtime/src/tool-registry.mjs'],
  'mcp.call': ['runtime/src/connector-tools.mjs', 'runtime/src/connector-host.mjs', 'runtime/src/mcp-host.mjs', 'runtime/src/tool-registry.mjs'],
  'schedule.list': ['runtime/src/schedule-tools.mjs', 'runtime/src/schedule-store.mjs', 'runtime/src/tool-registry.mjs'],
  'schedule.get': ['runtime/src/schedule-tools.mjs', 'runtime/src/schedule-store.mjs', 'runtime/src/tool-registry.mjs'],
  'schedule.create': ['runtime/src/schedule-tools.mjs', 'runtime/src/schedule-store.mjs', 'runtime/src/tool-registry.mjs'],
  'schedule.update': ['runtime/src/schedule-tools.mjs', 'runtime/src/schedule-store.mjs', 'runtime/src/tool-registry.mjs'],
  'schedule.delete': ['runtime/src/schedule-tools.mjs', 'runtime/src/schedule-store.mjs', 'runtime/src/tool-registry.mjs'],
  'memory.search': ['runtime/src/memory-tools.mjs', 'runtime/src/memory-journal.mjs', 'runtime/src/memory-verifier.mjs'],
  'memory.list': ['runtime/src/memory-tools.mjs', 'runtime/src/memory-journal.mjs', 'runtime/src/memory-verifier.mjs'],
  'memory.get': ['runtime/src/memory-tools.mjs', 'runtime/src/memory-journal.mjs', 'runtime/src/memory-verifier.mjs'],
  'memory.write': ['runtime/src/memory-tools.mjs', 'runtime/src/memory-journal.mjs', 'runtime/src/memory-verifier.mjs'],
  'memory.update': ['runtime/src/memory-tools.mjs', 'runtime/src/memory-journal.mjs', 'runtime/src/memory-verifier.mjs'],
  'memory.retract': ['runtime/src/memory-tools.mjs', 'runtime/src/memory-journal.mjs', 'runtime/src/memory-verifier.mjs'],
  'council.convene': ['runtime/src/council-tools.mjs', 'runtime/src/expert-council.mjs', 'runtime/src/council-store.mjs'],
  'council.read_transcript': ['runtime/src/council-tools.mjs', 'runtime/src/expert-council.mjs', 'runtime/src/council-store.mjs'],
  'workspace.outline': ['runtime/src/code-structure.mjs', 'runtime/src/tool-registry.mjs'],
  'workspace.symbols': ['runtime/src/code-structure.mjs', 'runtime/src/tool-registry.mjs']
});

const DIAGNOSTIC_TOOL_NAMESPACE_SOURCE_INDEX = Object.freeze({
  presentation: ['runtime/src/presentation-tools.mjs', 'runtime/src/presentation-builder.mjs', 'runtime/src/plugins/task-runner.mjs', 'runtime/src/tool-registry.mjs'],
  drama: ['runtime/src/drama-tools.mjs', 'runtime/src/drama-builder.mjs', 'runtime/src/plugins/task-runner.mjs', 'runtime/src/tool-registry.mjs'],
  diagram: ['runtime/src/diagram-tools.mjs', 'runtime/src/diagram-builder.mjs', 'runtime/src/plugins/task-runner.mjs', 'runtime/src/tool-registry.mjs'],
  ocr: ['runtime/src/ocr-tools.mjs', 'runtime/src/tool-registry.mjs'],
  skill: ['runtime/src/skill-tools.mjs', 'runtime/src/skill-store.mjs', 'runtime/src/tool-registry.mjs'],
  superagent: ['runtime/src/superagent-tools.mjs', 'runtime/src/tool-registry.mjs'],
  wechat: ['runtime/src/wechat-tools.mjs', 'runtime/src/wechat-store.mjs', 'runtime/src/wechat-ilink.mjs'],
  workspace: ['runtime/src/plugins/workspace-readonly.mjs', 'runtime/src/plugins/task-runner.mjs', 'runtime/src/code-structure.mjs', 'runtime/src/tool-registry.mjs'],
  coding_plan: ['runtime/src/coding-plan-tool.mjs', 'runtime/src/plugins/task-runner.mjs', 'runtime/src/tool-registry.mjs'],
  plan: ['runtime/src/coding-plan-tool.mjs', 'runtime/src/plugins/task-runner.mjs', 'runtime/src/tool-registry.mjs'],
  connector: ['runtime/src/connector-tools.mjs', 'runtime/src/connector-host.mjs', 'runtime/src/mcp-host.mjs', 'runtime/src/tool-registry.mjs'],
  mcp: ['runtime/src/connector-tools.mjs', 'runtime/src/connector-host.mjs', 'runtime/src/mcp-host.mjs', 'runtime/src/tool-registry.mjs'],
  schedule: ['runtime/src/schedule-tools.mjs', 'runtime/src/schedule-store.mjs', 'runtime/src/tool-registry.mjs'],
  memory: ['runtime/src/memory-tools.mjs', 'runtime/src/memory-journal.mjs', 'runtime/src/memory-verifier.mjs'],
  council: ['runtime/src/council-tools.mjs', 'runtime/src/expert-council.mjs', 'runtime/src/council-store.mjs'],
  subagent: ['runtime/src/subagent-runtime.mjs', 'runtime/src/subagent-worktree.mjs'],
  browser: ['runtime/src/playwright-host.mjs', 'runtime/src/controlled-tools.mjs', 'runtime/src/tool-registry.mjs'],
  diagnostics: ['runtime/src/diagnosis-subagent.mjs', 'runtime/src/task-diagnostics.mjs', 'runtime/src/tool-registry.mjs']
});

const DIAGNOSTIC_SOURCE_HINTS = Object.freeze({
  'runtime/src/tool-registry.mjs': 'findFirstInvalidJsonIssue / isJsonValue & failAfterEffect (lines 115-175, 637-680); validateValue / describeSchemaFailureDetails / TOOL_INVALID_INPUT wrapping (ToolInvocationCompleted stores raw inputError BEFORE task-runner enriches the model-facing output.message)',
  'runtime/src/plugins/task-runner.mjs': 'parameters: tool.promptSchema ?? tool.inputSchema (~line 396: condensed promptSchema can hide strict inputSchema nested fields from the model); buildToolInputSchemaGuidance (~lines 1994-2025) & TOOL_INVALID_INPUT catch block (~lines 4581-4635) ALREADY append allowed=[...], targetPath, and minimalExample directly into the model-facing output.message',
  'runtime/src/restricted-windows-executor.mjs': 'ACTIVE executor on win32 / WINDOWS_FULL_LOCAL: safeEnvironment builds child process env (no default PYTHONIOENCODING/PYTHONUTF8); collectProcessOutput spawns child processes. Linux-only platform/executor.mjs executionEnv is NOT used on Windows!',
  'runtime/src/platform/executor.mjs': 'LINUX_CLI-ONLY LinuxPosixExecutor / executionEnv; createPlatformExecutor routes win32 / WINDOWS_FULL_LOCAL to RestrictedWindowsExecutor (runtime/src/restricted-windows-executor.mjs)',
  'runtime/src/presentation-tools.mjs': 'slidePatchFieldsSchema spreads ...slideSchema.properties (build and patch share the same slide schema); buildPromptSchema/patchPromptSchema condense slide to additionalProperties:true; check topoStageSchema/topoNodeItemSchema/layers.items vs presentation-builder.mjs aliases; plan_storyline omits appendix',
  'runtime/src/presentation-builder.mjs': 'normalizeArchitectureBody & normalizeTopologyBody accept alias fields (label ?? title ?? name, nodes ?? items) — compare against strict JSON schemas in presentation-tools.mjs for schema-vs-builder alias drift',
  'runtime/src/drama-tools.mjs': 'drama tool schemas, promptSchema condensation & normalizeInput rules (check against drama-builder.mjs)',
  'runtime/src/drama-builder.mjs': 'drama spec normalization, alias fields & validation constraints',
  'runtime/src/diagram-tools.mjs': 'diagram tool schemas & dispatch (check against diagram-builder.mjs)',
  'runtime/src/diagram-builder.mjs': 'diagram spec normalization & validation constraints',
  'runtime/src/ocr-tools.mjs': 'reference implementation injecting PYTHONIOENCODING=utf-8 and PYTHONUTF8=1 for Python subprocesses',
  'runtime/src/host/task-workspace-wiring.mjs': 'buildActionOutcomeFields (lines 258-311) & appendActionEvent (lines 805-835): ActionFailed outcome fields',
  'runtime/src/controlled-tools.mjs': 'shell.execute / test.execute handlers (~line 1272); perUrlFailureThreshold=2 / runFailureBudget=8 & cacheableLookupResult in-run negative cache for WEB_SOURCE_CHALLENGE/403/404/410; web.search / web.fetch / network.request handlers & per-URL circuit breaker',
  'runtime/src/web-lookup.mjs': 'DEFAULT_WEB_TIMEOUT_MS / DDA_WEB_TIMEOUT_MS (lines 1-45), pageChallenge & lookupFailure & webLookupCircuitOpenOutcome (lines 231-310), readLookupResponse (lines 402-444: maps adapter EXECUTOR_NETWORK_TIMEOUT -> WEB_REQUEST_TIMEOUT, plus WEB_SOURCE_CHALLENGE / WEB_SOURCE_UNAVAILABLE / WEB_PAGE_EMPTY)',
  'runtime/src/restricted-network-adapter.mjs': 'RestrictedNetworkAdapter.request (lines 165-210): DNS/TLS/timeout handling (returns EXECUTOR_NETWORK_TIMEOUT with causeCode HEADERS_WAIT_TIMEOUT or BODY_READ_TIMEOUT; only raw network.request exposes EXECUTOR_NETWORK_TIMEOUT directly)',
  'runtime/src/diagnosis-subagent.mjs': 'createDiagnosisSubagentCoordinator: inspectTask / diagnoseTask JSON-safe output boundaries, fallback branches, per-target circuit breaker & deep report synthesis',
  'runtime/src/task-diagnostics.mjs': 'sanitizeDiagnosticJson, collectTaskDiagnosticBundle, verifyDiagnosisReportGrounding, scoreDiagnosisReportRubric & validateAndNormalizeDiagnosisReport',
  'runtime/src/decision/build-test-verification.mjs': 'requestedBuildTestItems (lines 416-455, includes isReadonlyTaskDiagnosticsPrompt & metadataLabelClause), fixedBuildTestReport (lines 487-545) & prepareBuildTestVerification (lines 1017-1118)',
  'runtime/src/verdict-policy.mjs': 'runFailureReport (lines 214-223): pendingBuildTest -> UNCERTAIN / REVIEW_BUILD_TEST_CONCLUSIONS',
  'runtime/src/role-workflows.mjs': 'isTaskDiagnosticsPrompt / isReadonlyTaskDiagnosticsPrompt / parseStructuredTaskDiagnosisCall (lines 789-850)',
  'runtime/src/text-patch.mjs': 'patch mismatch scoring, nearestMatches & line-ending normalization',
  'runtime/src/git-commit-scope.mjs': 'git commit scope attribution & staged/unstaged path guards',
  'runtime/src/delivery-contracts.mjs': 'hard delivery contract verification rules',
  'runtime/src/context-compaction.mjs': 'context window budget & pre-request compaction triggers',
  'runtime/src/vision-model.mjs': 'vision model routing & unsupported-image fallback handling',
  'runtime/src/code-structure.mjs': 'extractCodeStructure / findSymbolDefinitions AST & regex symbol outline extraction',
  'runtime/src/connector-tools.mjs': 'connector tool schema validation & call dispatch',
  'runtime/src/connector-host.mjs': 'connector authentication, allowWrite enforcement & transport execution',
  'runtime/src/mcp-host.mjs': 'MCP client connection, tool discovery & RPC error mapping',
  'runtime/src/schedule-tools.mjs': 'schedule tool schemas & dispatch',
  'runtime/src/schedule-store.mjs': 'schedule persistence, claim leases & catch-up execution',
  'runtime/src/memory-tools.mjs': 'memory read/write/retract tool handlers',
  'runtime/src/memory-journal.mjs': 'memory persistence & confidence decay',
  'runtime/src/memory-verifier.mjs': 'memory anti-poisoning verification gate',
  'runtime/src/council-tools.mjs': 'expert council tool schemas & dispatch',
  'runtime/src/expert-council.mjs': 'multi-round council deliberation & synthesis',
  'runtime/src/council-store.mjs': 'council preset persistence & transcript storage',
  'runtime/src/subagent-runtime.mjs': 'createSubagentCoordinator runParallel / followup / recursion guard',
  'runtime/src/subagent-worktree.mjs': 'isolated subagent git worktree allocation, overlap check & cleanup',
  'runtime/src/execution-scope-snapshot.mjs': 'createScopeSnapshot / compareGitObservations out-of-scope detection',
  'runtime/src/git-observer.mjs': 'Git metadata fingerprint observation & stat-cache refresh filtering'
});

const DIAGNOSTIC_SOURCE_SNIPPET_SPECS = Object.freeze({
  'runtime/src/tool-registry.mjs': [
    { label: 'invalid-json-check', anchor: /findFirstInvalidJsonIssue\s*=/u, fallbackStart: 115, maxLines: 24, excludeOnlyTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] },
    { label: 'validateValue-entry', anchor: /const validateValue\s*=/u, fallbackStart: 384, maxLines: 22, whenTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] },
    { label: 'validateValue-object-and-union', anchor: /schema\.additionalProperties\s*===\s*false/u, fallbackStart: 425, maxLines: 28, whenTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] },
    { label: 'describeSchemaFailureDetails', anchor: /const describeSchemaFailureDetails\s*=/u, fallbackStart: 540, maxLines: 24, whenTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] },
    { label: 'output-validation', anchor: /failAfterEffect\s*=/u, fallbackStart: 637, maxLines: 26, excludeOnlyTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] },
    { label: 'invoke-invalid-input', anchor: /TOOL_ERROR_CODES\.INVALID_INPUT,\s*inputError/u, fallbackStart: 774, maxLines: 14, whenTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] }
  ],
  'runtime/src/plugins/task-runner.mjs': [
    { label: 'promptSchema-exposure', anchor: /parameters:\s*tool\.promptSchema\s*\?\?\s*tool\.inputSchema/u, fallbackStart: 392, maxLines: 12, whenTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] },
    { label: 'buildToolInputSchemaGuidance', anchor: /export const buildToolInputSchemaGuidance\s*=/u, fallbackStart: 1994, maxLines: 20, whenTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] },
    { label: 'tool-invalid-input-enrichment', anchor: /nextAction:\s*'FIX_ARGS'/u, fallbackStart: 4588, maxLines: 22, whenTaxonomies: [FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR] }
  ],
  'runtime/src/restricted-windows-executor.mjs': [
    { label: 'safeEnvironment', anchor: /export const safeEnvironment\s*=/u, fallbackStart: 83, maxLines: 44, whenTaxonomies: [FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE], whenTools: ['shell.execute', 'test.execute'] }
  ],
  'runtime/src/diagnosis-subagent.mjs': [
    { label: 'inspect-and-diagnose-boundaries', anchor: /const inspectTask\s*=/u, fallbackStart: 325, maxLines: 30 },
    { label: 'diagnose-return', anchor: /return\s+(?:toJsonSafeDiagnosticOutput|sanitizeDiagnosticJson)\(\{/u, fallbackStart: 580, maxLines: 24 }
  ],
  'runtime/src/task-diagnostics.mjs': [
    { label: 'sanitizeDiagnosticJson', anchor: /export function sanitizeDiagnosticJson/u, fallbackStart: 187, maxLines: 26 },
    { label: 'collectTaskDiagnosticBundle-return', anchor: /return sanitizeDiagnosticJson\(bundle\)/u, fallbackStart: 2120, maxLines: 20 }
  ],
  'runtime/src/decision/build-test-verification.mjs': [
    { label: 'requestedBuildTestItems', anchor: /export function requestedBuildTestItems/u, fallbackStart: 416, maxLines: 28 },
    { label: 'fixedBuildTestReport', anchor: /export function fixedBuildTestReport/u, fallbackStart: 487, maxLines: 28 }
  ],
  'runtime/src/verdict-policy.mjs': [
    { label: 'runFailureReport', anchor: /export const runFailureReport/u, fallbackStart: 210, maxLines: 18 }
  ],
  'runtime/src/role-workflows.mjs': [
    { label: 'isReadonlyTaskDiagnosticsPrompt', anchor: /export function isReadonlyTaskDiagnosticsPrompt/u, fallbackStart: 789, maxLines: 24 }
  ],
  'runtime/src/host/task-workspace-wiring.mjs': [
    { label: 'buildActionOutcomeFields', anchor: /export function buildActionOutcomeFields/u, fallbackStart: 258, maxLines: 28 }
  ],
  'runtime/src/web-lookup.mjs': [
    { label: 'pageChallenge-and-lookupFailure', anchor: /const pageChallenge\s*=/u, fallbackStart: 231, maxLines: 32 },
    { label: 'readLookupResponse', anchor: /const readLookupResponse\s*=/u, fallbackStart: 402, maxLines: 44 }
  ],
  'runtime/src/restricted-network-adapter.mjs': [
    { label: 'network-timeout-handling', anchor: /EXECUTOR_NETWORK_TIMEOUT/u, fallbackStart: 165, maxLines: 28 }
  ],
  'runtime/src/controlled-tools.mjs': [
    { label: 'shell-execute-handler', anchor: /name:\s*'shell\.execute'/u, fallbackStart: 1270, maxLines: 22, whenTaxonomies: [FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE], whenTools: ['shell.execute'] },
    { label: 'web-thresholds-and-negative-cache', anchor: /const perUrlFailureThreshold\s*=/u, fallbackStart: 1258, maxLines: 36, whenTaxonomies: [FAILURE_TAXONOMY.WEB_NETWORK_FAILURE], whenTools: ['web.fetch', 'web.search', 'network.request'] },
    { label: 'web-negative-cache-predicate', anchor: /const cacheableLookupResult\s*=/u, fallbackStart: 1303, maxLines: 24, whenTaxonomies: [FAILURE_TAXONOMY.WEB_NETWORK_FAILURE], whenTools: ['web.fetch', 'web.search', 'network.request'] },
    { label: 'web-fetch-circuit-breaker', anchor: /priorFailure\.consecutiveFailures >= perUrlFailureThreshold/u, fallbackStart: 1365, maxLines: 26, whenTaxonomies: [FAILURE_TAXONOMY.WEB_NETWORK_FAILURE], whenTools: ['web.fetch', 'web.search', 'network.request'] }
  ]
});

const MAX_PRE_SLICED_SOURCE_FILES = 10;
const MAX_PRE_SLICED_SOURCE_BYTES = 1024 * 1024;
const MAX_PRE_SLICED_TOTAL_CHARS = 16_000;
const MAX_DYNAMIC_DISCOVERED_FILES = 6;
const MAX_OUTLINE_SYMBOLS_PER_FILE = 12;

const DYNAMIC_SOURCE_PATH_RE = /((?:[A-Za-z]:[\\/]|[\\/])?(?:[\w.-]+[\\/])*(?:runtime|desktop|packages|entry|gateway|linux-cli|offloop|contracts|src|lib|app|test)[\\/][A-Za-z0-9._\\/-]+\.(?:mjs|cjs|js|ts|tsx|ets|rs|py|json5?|toml)|(?:^|[\s"'`(])(?:package\.json|Cargo\.toml|tauri\.conf\.json|build-profile\.json5))(?::(\d{1,6}))?/gu;
const STACK_SYMBOL_RE = /\bat\s+(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$.]{2,60})\s*\(/gu;
const CODE_OUTLINE_EXT_RE = /\.(?:mjs|cjs|js|jsx|ts|tsx|ets|rs|py)$/iu;

const normalizeCandidateRelPath = (rawCandidate, workspaceCwd) => {
  let candidate = String(rawCandidate ?? '').trim().replace(/^['"`(\s]+|['"`),\s]+$/gu, '').replaceAll('\\', '/');
  if (!candidate) return undefined;
  const wsNorm = String(workspaceCwd ?? '').trim().replaceAll('\\', '/').replace(/\/+$/u, '');
  if (wsNorm) {
    const lowerCand = candidate.toLowerCase();
    const lowerWs = wsNorm.toLowerCase();
    if (lowerCand.startsWith(`${lowerWs}/`)) {
      candidate = candidate.slice(wsNorm.length + 1);
    } else if (/^[A-Za-z]:\//u.test(candidate) || candidate.startsWith('//')) {
      return undefined;
    }
  } else if (/^[A-Za-z]:\//u.test(candidate) || candidate.startsWith('//')) {
    return undefined;
  }
  candidate = candidate.replace(/^\.\/+/u, '').replace(/^\/+/u, '');
  if (!candidate || candidate.includes('..') || /[*<>|?]/u.test(candidate)) return undefined;
  return candidate;
};

export function discoverDynamicSourceTargets({ runs = [], failureEvents = [], hostLogs, workspaceCwd } = {}) {
  const empty = { files: [], targetsByFile: {} };
  if (typeof workspaceCwd !== 'string' || !workspaceCwd.trim()) return empty;
  const root = workspaceCwd.trim();
  try {
    if (!existsSync(root) || !statSync(root).isDirectory()) return empty;
  } catch {
    return empty;
  }

  const targetsByFile = {};
  const orderedFiles = [];
  const registerTarget = (relPath, lineHint, symbolHints = []) => {
    if (!relPath) return;
    const fullPath = join(root, relPath);
    try {
      if (!existsSync(fullPath) || !statSync(fullPath).isFile()) return;
    } catch {
      return;
    }
    if (!targetsByFile[relPath]) {
      if (orderedFiles.length >= MAX_DYNAMIC_DISCOVERED_FILES) return;
      orderedFiles.push(relPath);
      targetsByFile[relPath] = { lineHints: [], symbolHints: [] };
    }
    const entry = targetsByFile[relPath];
    if (Number.isInteger(lineHint) && lineHint >= 1 && lineHint <= 200_000
      && !entry.lineHints.includes(lineHint) && entry.lineHints.length < 3) {
      entry.lineHints.push(lineHint);
    }
    for (const sym of symbolHints) {
      const cleanSym = String(sym ?? '').trim().split('.').pop();
      if (cleanSym && cleanSym.length >= 3 && /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(cleanSym)
        && !entry.symbolHints.includes(cleanSym) && entry.symbolHints.length < 4) {
        entry.symbolHints.push(cleanSym);
      }
    }
  };

  const scanText = (rawText) => {
    if (typeof rawText !== 'string' || !rawText) return;
    const localSymbols = [];
    STACK_SYMBOL_RE.lastIndex = 0;
    let symMatch;
    while ((symMatch = STACK_SYMBOL_RE.exec(rawText)) !== null && localSymbols.length < 8) {
      localSymbols.push(symMatch[1]);
    }
    DYNAMIC_SOURCE_PATH_RE.lastIndex = 0;
    let pathMatch;
    while ((pathMatch = DYNAMIC_SOURCE_PATH_RE.exec(rawText)) !== null) {
      const rel = normalizeCandidateRelPath(pathMatch[1], root);
      const lineNum = pathMatch[2] ? Number(pathMatch[2]) : undefined;
      if (rel) registerTarget(rel, lineNum, localSymbols);
    }
  };

  for (const evt of Array.isArray(failureEvents) ? failureEvents : []) {
    scanText(evt?.errorMessage);
    scanText(evt?.failureSummary);
    const argPath = evt?.sanitizedArgs?.path || evt?.sanitizedArgs?.filePath;
    if (typeof argPath === 'string' && argPath.trim()) {
      registerTarget(normalizeCandidateRelPath(argPath, root), undefined, []);
    }
  }
  for (const run of Array.isArray(runs) ? runs : []) {
    scanText(run?.taskFailed?.message);
    scanText(run?.taskFailed?.summary);
    for (const proc of Array.isArray(run?.processLogs) ? run.processLogs : []) {
      scanText(proc?.stderrTail);
      scanText(proc?.stdoutTail);
    }
  }
  for (const entry of Array.isArray(hostLogs?.entries) ? hostLogs.entries : []) {
    scanText(entry?.text);
  }

  return { files: orderedFiles, targetsByFile };
}

const escapeRegExp = (str) => String(str ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const parseRejectedSchemaEvent = (evt) => {
  const tool = String(evt?.tool ?? '').trim();
  const msg = String(evt?.errorMessage ?? evt?.failureSummary ?? evt?.message ?? '');
  if (!msg) return undefined;
  const nestedAnyOfMatch = /\((input(?:\.[A-Za-z0-9_$]+|\[\d+\])+)\s+(is not allowed|is required|must be|is shorter|is longer|does not match|is not an allowed)/u.exec(msg);
  const directMatch = /(input(?:\.[A-Za-z0-9_$]+|\[\d+\])+)\s+(is not allowed|is required|must be|is shorter|is longer|does not match|is not an allowed|does not satisfy (?:anyOf|oneOf|allOf))/u.exec(msg);
  const chosen = nestedAnyOfMatch ?? directMatch;
  if (!chosen) return undefined;
  const fullPath = chosen[1];
  const reason = chosen[2];
  const propMatches = [...fullPath.matchAll(/\.([A-Za-z0-9_$]+)/gu)].map((m) => m[1]);
  const rejectedKey = propMatches.length > 0 ? propMatches[propMatches.length - 1] : undefined;
  const parentKey = propMatches.length >= 2 ? propMatches[propMatches.length - 2] : undefined;
  const constraintKind = reason.includes('is not allowed')
    ? 'ADDITIONAL_PROPERTY'
    : reason.includes('is required')
      ? 'MISSING_REQUIRED'
      : reason.includes('must be')
        ? 'TYPE_MISMATCH'
        : reason.includes('is longer') || reason.includes('is shorter')
          ? 'LENGTH_BOUND'
          : reason.includes('does not satisfy')
            ? 'UNION_CONSTRAINT'
            : reason.includes('not an allowed')
              ? 'ENUM_MISMATCH'
              : 'SCHEMA_CONSTRAINT';
  return {
    tool,
    path: fullPath,
    ...(parentKey ? { parentKey } : {}),
    ...(rejectedKey ? { rejectedKey } : {}),
    ancestors: propMatches.slice(0, -1),
    constraintKind
  };
};

export function discoverSchemaFailureTargets({ failureEvents = [], toolSourceIndex = {}, workspaceCwd } = {}) {
  const targetsByFile = {};
  if (typeof workspaceCwd !== 'string' || !workspaceCwd.trim()) return targetsByFile;
  const root = workspaceCwd.trim();
  const schemaEvents = (Array.isArray(failureEvents) ? failureEvents : [])
    .filter((evt) => evt?.taxonomy === FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR);
  if (schemaEvents.length === 0) return targetsByFile;

  const fileCache = new Map();
  const readLines = (relPath) => {
    if (fileCache.has(relPath)) return fileCache.get(relPath);
    let lines = null;
    try {
      const fullPath = join(root, relPath);
      if (existsSync(fullPath) && statSync(fullPath).isFile() && statSync(fullPath).size <= MAX_PRE_SLICED_SOURCE_BYTES) {
        lines = readFileSync(fullPath, 'utf8').split(/\r?\n/u);
      }
    } catch {
      lines = null;
    }
    fileCache.set(relPath, lines);
    return lines;
  };
  const addLineSlice = (relPath, lineOneBased, label) => {
    if (!Number.isInteger(lineOneBased) || lineOneBased < 1) return;
    const entry = targetsByFile[relPath] ?? { lineHints: [], symbolHints: [], customSlices: [] };
    if (entry.customSlices.length >= 4) return;
    if (entry.customSlices.some((s) => Math.abs(s.line - lineOneBased) <= 10)) return;
    entry.customSlices.push({ line: lineOneBased, label, before: 2, after: 22 });
    targetsByFile[relPath] = entry;
  };

  for (const evt of schemaEvents) {
    const tool = String(evt?.tool ?? '').trim();
    const ns = tool.includes('.') ? tool.split('.')[0] : '';
    const candidateFiles = [
      ...(toolSourceIndex?.[tool] ?? []),
      ...(ns ? [`runtime/src/${ns}-tools.mjs`, `runtime/src/${ns}-builder.mjs`] : [])
    ].filter((f, idx, arr) => typeof f === 'string' && f.endsWith('-tools.mjs') && arr.indexOf(f) === idx);
    const parsed = parseRejectedSchemaEvent(evt);
    for (const relPath of candidateFiles) {
      const lines = readLines(relPath);
      if (!lines) continue;
      if (tool) {
        const regIdx = lines.findIndex((l) => new RegExp(`name:\\s*['"]${escapeRegExp(tool)}['"]`, 'u').test(l));
        if (regIdx >= 0) addLineSlice(relPath, regIdx + 1, `tool-${tool}`);
      }
      const promptSchemaIdx = lines.findIndex((l) => /\b(?:build|patch|create|plan)PromptSchema\s*=/u.test(l));
      if (promptSchemaIdx >= 0 && tool.includes('.')) {
        const actionPart = tool.split('.')[1];
        const specificIdx = lines.findIndex((l) => new RegExp(`\\b${escapeRegExp(actionPart)}PromptSchema\\s*=`, 'iu').test(l));
        addLineSlice(relPath, (specificIdx >= 0 ? specificIdx : promptSchemaIdx) + 1, `promptSchema-${actionPart}`);
      }
      if (parsed?.parentKey) {
        const parentRe = new RegExp(`^\\s*${escapeRegExp(parsed.parentKey)}\\s*:\\s*\\{`, 'u');
        const parentIdx = lines.findIndex((l) => parentRe.test(l));
        if (parentIdx >= 0) addLineSlice(relPath, parentIdx + 1, `schema-${parsed.parentKey}`);
      }
      if (parsed?.parentKey === 'stages') {
        const topoIdx = lines.findIndex((l) => /export const topoStageSchema\s*=/u.test(l));
        if (topoIdx >= 0) addLineSlice(relPath, topoIdx + 1, 'topoStageSchema');
      }
      if (parsed?.parentKey === 'nodes') {
        const nodeIdx = lines.findIndex((l) => /const topoNodeItemSchema\s*=/u.test(l));
        if (nodeIdx >= 0) addLineSlice(relPath, nodeIdx + 1, 'topoNodeItemSchema');
      }
      if (tool === 'presentation.patch') {
        const patchSlideIdx = lines.findIndex((l) => /const slidePatchFieldsSchema\s*=/u.test(l));
        if (patchSlideIdx >= 0) addLineSlice(relPath, patchSlideIdx + 1, 'slidePatchFieldsSchema');
      }
    }
  }
  return targetsByFile;
}

const collectWorkspaceSourceContext = ({
  toolSourceIndex,
  workspaceCwd,
  latestRunEventMs,
  dynamicTargets = {},
  activeTaxonomies = new Set(),
  activeTools = new Set(),
  redactor
}) => {
  const modifiedSinceRunFiles = [];
  if (!toolSourceIndex || typeof toolSourceIndex !== 'object' || typeof workspaceCwd !== 'string' || !workspaceCwd.trim()) {
    return { modifiedSinceRunFiles, toolSourceSnippets: undefined, toolSourceOutlines: undefined };
  }
  const uniqueFiles = [];
  const seen = new Set();
  for (const files of Object.values(toolSourceIndex)) {
    if (!Array.isArray(files)) continue;
    for (const relPath of files) {
      if (typeof relPath !== 'string' || seen.has(relPath)) continue;
      seen.add(relPath);
      uniqueFiles.push(relPath);
    }
  }
  const snippetSpecMatches = (spec) => {
    if (Array.isArray(spec.excludeOnlyTaxonomies) && spec.excludeOnlyTaxonomies.length > 0 && activeTaxonomies.size > 0) {
      const onlyExcluded = [...activeTaxonomies].every((t) => spec.excludeOnlyTaxonomies.includes(t));
      if (onlyExcluded) return false;
    }
    const hasTaxFilter = Array.isArray(spec.whenTaxonomies) && spec.whenTaxonomies.length > 0;
    const hasToolFilter = Array.isArray(spec.whenTools) && spec.whenTools.length > 0;
    if (!hasTaxFilter && !hasToolFilter) return true;
    if (hasTaxFilter && spec.whenTaxonomies.some((t) => activeTaxonomies.has(t))) return true;
    if (hasToolFilter && spec.whenTools.some((t) => activeTools.has(t))) return true;
    return false;
  };
  const snippets = {};
  const outlines = {};
  let totalChars = 0;
  let slicedFiles = 0;
  let outlinedFiles = 0;
  for (const relPath of uniqueFiles) {
    const rawSpecs = DIAGNOSTIC_SOURCE_SNIPPET_SPECS[relPath];
    const specs = Array.isArray(rawSpecs) ? rawSpecs.filter(snippetSpecMatches) : undefined;
    const dynTarget = dynamicTargets?.[relPath];
    const hasDynamic = Boolean(
      dynTarget && (dynTarget.lineHints?.length > 0 || dynTarget.symbolHints?.length > 0 || dynTarget.customSlices?.length > 0)
    );
    const isCodeOutlineFile = CODE_OUTLINE_EXT_RE.test(relPath);
    if ((!specs || specs.length === 0) && !hasDynamic && !isCodeOutlineFile && !/\.(?:json5?|toml)$/iu.test(relPath)) continue;
    const fullPath = join(workspaceCwd, relPath);
    if (!existsSync(fullPath)) continue;
    let st;
    try {
      st = statSync(fullPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (Number.isFinite(latestRunEventMs) && latestRunEventMs > 0 && st.mtimeMs > latestRunEventMs + 1000) {
      modifiedSinceRunFiles.push(relPath);
    }
    if (st.size > MAX_PRE_SLICED_SOURCE_BYTES) continue;
    const wantSlices = slicedFiles < MAX_PRE_SLICED_SOURCE_FILES
      && totalChars < MAX_PRE_SLICED_TOTAL_CHARS
      && ((specs && specs.length > 0) || hasDynamic || (toolSourceIndex['discovered.stack_or_target'] ?? []).includes(relPath));
    const wantOutline = isCodeOutlineFile && outlinedFiles < MAX_PRE_SLICED_SOURCE_FILES;
    if (!wantSlices && !wantOutline) continue;
    let content;
    try {
      content = readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/u);
    const fileSlices = [];
    const sliceRanges = [];
    const pushSlice = (label, startLineOneBased, endLineOneBased) => {
      if (totalChars >= MAX_PRE_SLICED_TOTAL_CHARS) return;
      const startIdx = Math.max(0, startLineOneBased - 1);
      const endIdx = Math.min(lines.length, endLineOneBased);
      if (startIdx >= endIdx) return;
      if (sliceRanges.some((r) => startIdx >= r.start && endIdx <= r.end)) return;
      const rawExcerpt = lines
        .slice(startIdx, endIdx)
        .map((line, offset) => `${startIdx + offset + 1}: ${line}`)
        .join('\n');
      const remaining = MAX_PRE_SLICED_TOTAL_CHARS - totalChars;
      if (remaining < 120) return;
      const bounded = redactDiagnosticText(rawExcerpt, redactor).slice(0, remaining);
      totalChars += bounded.length;
      sliceRanges.push({ start: startIdx, end: endIdx });
      fileSlices.push({
        label,
        startLine: startIdx + 1,
        endLine: endIdx,
        excerpt: bounded
      });
    };

    let structure;
    const ensureStructure = () => {
      if (structure !== undefined) return structure;
      if (!isCodeOutlineFile) {
        structure = null;
        return null;
      }
      try {
        structure = extractCodeStructure(content, relPath, { maxSymbols: 80 });
      } catch {
        structure = null;
      }
      return structure;
    };

    if (wantSlices) {
      if (specs && specs.length > 0) {
        for (const spec of specs) {
          let startIdx = Math.max(0, (spec.fallbackStart ?? 1) - 1);
          if (spec.anchor instanceof RegExp) {
            const foundIdx = lines.findIndex((line) => spec.anchor.test(line));
            if (foundIdx >= 0) startIdx = Math.max(0, foundIdx - 2);
          }
          pushSlice(spec.label, startIdx + 1, startIdx + (spec.maxLines ?? 24));
        }
      }

      if (hasDynamic) {
        for (const custom of dynTarget.customSlices ?? []) {
          pushSlice(custom.label, Math.max(1, custom.line - (custom.before ?? 2)), Math.min(lines.length, custom.line + (custom.after ?? 22)));
        }
        for (const lineHint of dynTarget.lineHints ?? []) {
          pushSlice(`stack-line-${lineHint}`, Math.max(1, lineHint - 12), Math.min(lines.length, lineHint + 16));
        }
        for (const symbolHint of dynTarget.symbolHints ?? []) {
          const parsed = ensureStructure();
          const def = parsed ? findSymbolDefinitions(parsed, symbolHint)[0] : undefined;
          if (def && Number.isInteger(def.line)) {
            pushSlice(`symbol-${def.name}`, Math.max(1, def.line - 2), Math.min(lines.length, def.line + 26));
          }
        }
      }

      if ((!specs || specs.length === 0) && !hasDynamic && (toolSourceIndex['discovered.stack_or_target'] ?? []).includes(relPath)) {
        pushSlice('discovered-head', 1, Math.min(lines.length, 32));
      }

      if (fileSlices.length > 0) {
        snippets[relPath] = fileSlices;
        slicedFiles += 1;
      }
    }

    if (wantOutline) {
      const parsed = ensureStructure();
      if (parsed && Array.isArray(parsed.symbols) && parsed.symbols.length > 0) {
        outlines[relPath] = parsed.symbols
          .filter((sym) => sym?.name && Number.isInteger(sym.line))
          .slice(0, MAX_OUTLINE_SYMBOLS_PER_FILE)
          .map((sym) => ({
            name: sym.name,
            kind: sym.kind,
            line: sym.line,
            ...(Number.isInteger(sym.endLine) && sym.endLine > sym.line ? { endLine: sym.endLine } : {})
          }));
        outlinedFiles += 1;
      }
    }
  }
  return {
    modifiedSinceRunFiles,
    toolSourceSnippets: Object.keys(snippets).length > 0 ? snippets : undefined,
    toolSourceOutlines: Object.keys(outlines).length > 0 ? outlines : undefined
  };
};

const SEMVER_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/u;

const resolveHostAppVersion = () => {
  const fromEnv = process.env.DDA_APP_VERSION?.trim();
  if (fromEnv && SEMVER_VERSION_RE.test(fromEnv)) return fromEnv;
  try {
    const srcDir = dirname(fileURLToPath(import.meta.url));
    const runtimeRoot = dirname(srcDir);
    const repoRoot = dirname(runtimeRoot);
    for (const versionFile of [join(repoRoot, 'app-version.txt'), join(runtimeRoot, 'app-version.txt')]) {
      if (!existsSync(versionFile)) continue;
      const raw = readFileSync(versionFile, 'utf8').trim();
      if (raw && SEMVER_VERSION_RE.test(raw)) return raw;
    }
    const tauriConfPath = join(repoRoot, 'desktop', 'src-tauri', 'tauri.conf.json');
    if (existsSync(tauriConfPath)) {
      const parsed = JSON.parse(readFileSync(tauriConfPath, 'utf8'));
      const ver = typeof parsed?.version === 'string' ? parsed.version.trim() : '';
      if (ver && SEMVER_VERSION_RE.test(ver)) return ver;
    }
  } catch {
    // Host version resolution is best-effort.
  }
  return undefined;
};

const POLICY_DENIAL_CODE_RE = /^(?:NETWORK_URL_NOT_REVIEWED|APPROVAL_REJECTED|APPROVAL_DENIED|APPROVAL_TIMEOUT|TOOL_NOT_ALLOWED_IN_MODE|TOOL_OUTSIDE_EXECUTION_SCOPE|POLICY_DENIED|BLOCK(?:ED)?)$/iu;
const LEASE_SANDBOX_CODE_RE = /^(?:SAFETY_LEASE_REQUIRED|SAFETY_NETWORK_INVALID|SCOPE_VIOLATION|PROTECTED_PATH.*|LEASE_.*|EXECUTION_LEASE_.*)$/iu;
const SCHEMA_ARG_CODE_RE = /^(?:TOOL_CALL_ARGUMENTS_.*|TOOL_INVALID_INPUT|INVALID_INPUT|TOOL_DUPLICATE_REQUEST|SCHEMA_.*|(?:PRESENTATION|DIAGRAM|DRAMA)_(?:ZONE_NOT_FOUND|PATCH_INVALID|SPEC_INVALID)|SCHEDULE_(?:TIMEZONE|SPEC|CRON)_INVALID|INVALID_PLAN_STEPS)$/iu;
const OUTPUT_CONTRACT_CODE_RE = /^(?:TOOL_OUTPUT_AFTER_EFFECT|TOOL_OUTPUT_TOO_LARGE|TOOL_INVALID_OUTPUT)$/iu;
const WEB_TOOL_NAMES = new Set(['web.fetch', 'web.search', 'network.request', 'browser.open', 'browser.interact']);
const SHELL_TOOL_NAMES = new Set(['shell.execute', 'test.execute']);

export function classifyFailureTaxonomy(item = {}) {
  const tool = String(item?.tool ?? item?.name ?? '').trim();
  const code = String(item?.errorCode ?? '').trim();
  const decisionReason = String(item?.decisionReason ?? item?.reason ?? '').trim();
  if (POLICY_DENIAL_CODE_RE.test(code) || POLICY_DENIAL_CODE_RE.test(decisionReason) || item?.gateDecision === 'BLOCK') {
    return { taxonomy: FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED, isPolicyBlock: true };
  }
  if (LEASE_SANDBOX_CODE_RE.test(code) || LEASE_SANDBOX_CODE_RE.test(decisionReason)) {
    return { taxonomy: FAILURE_TAXONOMY.LEASE_OR_SANDBOX_BLOCKED, isPolicyBlock: true };
  }
  if (OUTPUT_CONTRACT_CODE_RE.test(code)) {
    return { taxonomy: FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR, isPolicyBlock: false };
  }
  if (SCHEMA_ARG_CODE_RE.test(code)) {
    return { taxonomy: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR, isPolicyBlock: false };
  }
  if (WEB_TOOL_NAMES.has(tool) || /^WEB_/u.test(code) || typeof item?.url === 'string' || typeof item?.host === 'string') {
    return { taxonomy: FAILURE_TAXONOMY.WEB_NETWORK_FAILURE, isPolicyBlock: false };
  }
  if (SHELL_TOOL_NAMES.has(tool) || (typeof item?.command === 'string' && item.command.trim())) {
    return { taxonomy: FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE, isPolicyBlock: false };
  }
  return { taxonomy: FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION, isPolicyBlock: false };
}
const HIGHLIGHT_EVENT_KINDS = new Set([
  'TaskRunCreated',
  'RunStateChanged',
  'TaskSafetyPrechecked',
  'ModelRouteResolved',
  'WorkspaceSnapshotCreated',
  'RoleWorkflowsSelected',
  'PlanStepStateChanged',
  'ApprovalRequested',
  'ApprovalResolved',
  'LeaseFailed',
  'LeaseExecutionFailed',
  'ActionFailed',
  'ToolActionNotExecuted',
  'VerificationCompleted',
  'SemanticVerificationCompleted',
  'BuildTestProcessObserved',
  'SubagentStarted',
  'SubagentCompleted',
  'CouncilStarted',
  'CouncilCompleted',
  'TaskRunPaused',
  'TaskRunCancelled',
  'TaskRunFailed',
  'TaskRunCompleted'
]);

const unwrapPayload = (event) => {
  const p = event?.payload;
  if (p && typeof p === 'object' && !Array.isArray(p)
    && p.type === 'RuntimeEvent' && p.kind === event.kind
    && p.payload && typeof p.payload === 'object' && !Array.isArray(p.payload)) {
    return p.payload;
  }
  return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
};

const createDiagnosticRedactor = () => createPromptSecretRedactor({ enabled: true });

export function redactDiagnosticText(value, redactor = createDiagnosticRedactor()) {
  if (typeof value !== 'string' || !value) return typeof value === 'string' ? value : '';
  const firstPass = redactor.redactText(value).text;
  return firstPass
    .replace(HEADER_SECRET_RE, (_match, prefix) => `${prefix}[REDACTED]`)
    .replace(URL_SECRET_PARAM_RE, (_match, prefix) => `${prefix}[REDACTED]`);
}

export function redactDiagnosticValue(value, redactor = createDiagnosticRedactor(), depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactDiagnosticText(value, redactor);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => redactDiagnosticValue(item, redactor, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined || typeof child === 'function' || typeof child === 'symbol') continue;
      if (/^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|private[_-]?key|authorization|cookie)$/iu.test(key)) {
        out[key] = '[REDACTED]';
        continue;
      }
      const sanitized = redactDiagnosticValue(child, redactor, depth + 1);
      if (sanitized !== undefined) out[key] = sanitized;
    }
    return out;
  }
  return undefined;
}

export function sanitizeDiagnosticJson(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const clean = sanitizeDiagnosticJson(item, seen);
      if (clean !== undefined) out.push(clean);
    }
    seen.delete(value);
    return out;
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
    const clean = sanitizeDiagnosticJson(child, seen);
    if (clean !== undefined) out[key] = clean;
  }
  seen.delete(value);
  return out;
}

const boundTail = (text, maxChars) => {
  const clean = String(text ?? '');
  if (!clean || clean.length <= maxChars) return clean;
  return `…[truncated ${clean.length - maxChars} leading chars]\n${clean.slice(-maxChars)}`;
};

const boundHead = (text, maxChars) => {
  const clean = String(text ?? '');
  if (!clean || clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}…[truncated ${clean.length - maxChars} trailing chars]`;
};

const workspaceLabelFromCwd = (cwd) => {
  if (typeof cwd !== 'string' || !cwd.trim()) return '未绑定项目';
  const normalized = cwd.trim().replace(/[\\/]+$/u, '');
  return basename(normalized) || normalized;
};

const resolveDefaultStores = (options = {}) => {
  const harnessPath = options.harnessPath ?? process.env.DDA_HARNESS_EVENT_STORE ?? resolveStoreFile('hmcodex.db');
  const threadPath = options.threadPath ?? process.env.DDA_THREAD_STORE ?? resolveStoreFile('threads.json');
  const trajectoryPath = options.trajectoryPath ?? process.env.DDA_TRAJECTORY_STORE ?? resolveStoreFile('trajectory.jsonl');
  const executionStatePath = options.executionStatePath ?? process.env.DDA_EXECUTION_STATE_STORE ?? resolveStoreFile('execution-state.json');
  const decisionTracePath = options.decisionTracePath ?? process.env.DDA_DECISION_TRACE_STORE ?? resolveStoreFile('decision-trace.json');
  const logDir = options.logDir ?? logsDir();
  return {
    harnessPath,
    threadPath,
    trajectoryPath,
    executionStatePath,
    decisionTracePath,
    logDir,
    explicitThreadStore: options.explicitThreadStore === true
  };
};

/**
 * List local DDA tasks (threads) available for issue diagnosis.
 */
export async function listDiagnosableTasks(options = {}) {
  const stores = resolveDefaultStores(options);
  const limit = Number.isInteger(options.limit) ? Math.min(Math.max(1, options.limit), 50) : 25;
  const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : '';
  const stateFilter = typeof options.stateFilter === 'string' ? options.stateFilter.trim().toUpperCase() : 'ALL';
  const redactor = createDiagnosticRedactor();

  let rawThreads = [];
  let errorIndex = {};
  try {
    const [history, scanned] = await Promise.all([
      readThreadHistory({
        harnessPath: stores.harnessPath,
        threadPath: stores.threadPath,
        trajectoryPath: stores.trajectoryPath,
        explicitThreadStore: stores.explicitThreadStore,
        listOnly: true
      }),
      scanThreadDiagnosticErrors({
        harnessPath: stores.harnessPath,
        threadPath: stores.threadPath,
        trajectoryPath: stores.trajectoryPath,
        explicitThreadStore: stores.explicitThreadStore
      }).catch(() => ({ ok: true, threads: {} }))
    ]);
    rawThreads = Array.isArray(history?.threads) ? history.threads : [];
    errorIndex = scanned?.threads && typeof scanned.threads === 'object' ? scanned.threads : {};
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const mapped = rawThreads.map((thread) => {
    const state = String(thread?.state ?? 'IDLE').toUpperCase();
    const err = errorIndex[thread.id];
    const hasErrors = state === 'FAILED'
      || Boolean(thread?.recoveryBlock)
      || err?.hasErrors === true;
    const needsAttention = hasErrors
      || state === 'PAUSED'
      || state === 'RUNNING';
    const errorCodes = Array.isArray(err?.errorCodes)
      ? [...new Set(err.errorCodes
          .filter((code) => typeof code === 'string' && code.trim())
          .map((code) => redactDiagnosticText(code.trim(), redactor)))]
      : [];
    return {
      threadId: thread.id,
      title: redactDiagnosticText(String(thread.title || `Thread ${String(thread.id ?? '').slice(-8)}`), redactor),
      state,
      ...(typeof thread.stateReason === 'string' && thread.stateReason ? { stateReason: thread.stateReason } : {}),
      cwd: typeof thread.cwd === 'string' ? thread.cwd : '',
      workspaceLabel: workspaceLabelFromCwd(thread.cwd),
      turnCount: Number.isInteger(thread.turnCount) ? thread.turnCount : 0,
      createdAtMs: Number.isFinite(thread.createdAtMs) ? thread.createdAtMs : 0,
      updatedAtMs: Number.isFinite(thread.updatedAtMs) ? thread.updatedAtMs : 0,
      ...(typeof thread.activeRunId === 'string' && thread.activeRunId ? { activeRunId: thread.activeRunId } : {}),
      resumable: thread.resumable === true,
      ...(typeof thread.resumeMode === 'string' ? { resumeMode: thread.resumeMode } : {}),
      ...(thread.recoveryBlock ? { recoveryBlock: thread.recoveryBlock } : {}),
      hasErrors,
      errorCount: Number.isInteger(err?.errorCount) ? err.errorCount : 0,
      hardFailureCount: Number.isInteger(err?.hardFailureCount) ? err.hardFailureCount : 0,
      failedRunCount: Number.isInteger(err?.failedRunCount) ? err.failedRunCount : 0,
      leaseFailureCount: Number.isInteger(err?.leaseFailureCount) ? err.leaseFailureCount : 0,
      subagentFailureCount: Number.isInteger(err?.subagentFailureCount) ? err.subagentFailureCount : 0,
      verificationFailureCount: Number.isInteger(err?.verificationFailureCount) ? err.verificationFailureCount : 0,
      ...(typeof err?.latestErrorCode === 'string' && err.latestErrorCode
        ? { latestErrorCode: redactDiagnosticText(err.latestErrorCode, redactor) }
        : {}),
      ...(err?.selfHealedTransientOnly === true ? { selfHealedTransientOnly: true } : {}),
      ...(errorCodes.length > 0 ? { errorCodes } : {}),
      needsAttention
    };
  });

  const filtered = mapped.filter((item) => {
    if ((stateFilter === 'HAS_ERRORS' || stateFilter === 'ERRORS') && !item.hasErrors) return false;
    if (stateFilter === 'ATTENTION' && !item.needsAttention) return false;
    if (stateFilter !== 'ALL' && stateFilter !== 'ATTENTION' && stateFilter !== 'HAS_ERRORS' && stateFilter !== 'ERRORS' && item.state !== stateFilter) return false;
    if (!query) return true;
    return item.title.toLowerCase().includes(query)
      || item.threadId.toLowerCase().includes(query)
      || item.workspaceLabel.toLowerCase().includes(query)
      || item.cwd.toLowerCase().includes(query)
      || (typeof item.latestErrorCode === 'string' && item.latestErrorCode.toLowerCase().includes(query))
      || (Array.isArray(item.errorCodes) && item.errorCodes.some((code) => code.toLowerCase().includes(query)));
  });

  return sanitizeDiagnosticJson({
    ok: true,
    total: filtered.length,
    tasks: filtered.slice(0, limit)
  });
}

const LOG_LINE_RE = /^\[([^\]]+)\]\s+\[([A-Z]+)\]\s+(.*)$/u;

const parseLogLine = (line) => {
  const match = LOG_LINE_RE.exec(line);
  if (!match) return { timestampMs: null, level: 'INFO', message: line };
  const parsedMs = Date.parse(match[1]);
  return {
    timestampMs: Number.isFinite(parsedMs) ? parsedMs : null,
    level: match[2],
    message: match[3]
  };
};

const readTailUtf8 = async (filePath, maxBytes) => {
  const info = await stat(filePath);
  if (info.size <= maxBytes) {
    return readFile(filePath, 'utf8');
  }
  const buffer = await readFile(filePath);
  const sliced = buffer.subarray(buffer.length - maxBytes).toString('utf8');
  const firstNewline = sliced.indexOf('\n');
  return firstNewline >= 0 ? sliced.slice(firstNewline + 1) : sliced;
};

/**
 * Search and correlate secret-redacted host logs (`desktop-*.log` and `runtime-*.log`)
 * for a task/run or time window.
 */
export async function readTaskDiagnosticHostLogs({
  logDir = logsDir(),
  runIds = [],
  threadId,
  startMs,
  endMs,
  query,
  level = 'WARN_OR_ERROR',
  maxLines = 80
} = {}) {
  const boundedMax = Number.isInteger(maxLines) ? Math.min(Math.max(1, maxLines), 200) : 80;
  if (!logDir || !existsSync(logDir)) {
    return {
      ok: true,
      logDirAvailable: false,
      scannedFiles: [],
      matchedCount: 0,
      truncated: false,
      entries: []
    };
  }

  const redactor = createDiagnosticRedactor();
  const normalizedRunIds = (Array.isArray(runIds) ? runIds : [runIds])
    .filter((id) => typeof id === 'string' && id.trim())
    .map((id) => id.trim());
  const normalizedThreadId = typeof threadId === 'string' && threadId.trim() ? threadId.trim() : '';
  const normalizedQuery = typeof query === 'string' && query.trim() ? query.trim().toLowerCase() : '';
  const normalizedLevel = String(level ?? 'WARN_OR_ERROR').toUpperCase();
  const hasWindow = Number.isFinite(startMs) && Number.isFinite(endMs);
  const windowStart = hasWindow ? startMs - 30_000 : null;
  const windowEnd = hasWindow ? endMs + 60_000 : null;

  let fileNames = [];
  try {
    const entries = await readdir(logDir);
    fileNames = entries
      .filter((name) => /^(?:desktop|runtime)-\d{8}\.log(?:\.1)?$/iu.test(name))
      .sort()
      .reverse()
      .slice(0, MAX_HOST_LOG_FILES);
  } catch {
    fileNames = [];
  }

  const matched = [];
  const scannedFiles = [];
  const severeLevels = new Set(['WARN', 'ERROR', 'FATAL']);
  const errorOnlyLevels = new Set(['ERROR', 'FATAL']);

  for (const name of fileNames) {
    const fullPath = join(logDir, name);
    let content = '';
    try {
      content = await readTailUtf8(fullPath, MAX_HOST_LOG_TAIL_BYTES);
      scannedFiles.push(name);
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/u);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const parsed = parseLogLine(line);
      const lower = line.toLowerCase();
      const matchedRunId = normalizedRunIds.find((id) => line.includes(id));
      const matchedThread = Boolean(normalizedThreadId && line.includes(normalizedThreadId));
      const matchedQuery = Boolean(normalizedQuery && lower.includes(normalizedQuery));
      const inWindow = hasWindow && parsed.timestampMs !== null
        && parsed.timestampMs >= windowStart
        && parsed.timestampMs <= windowEnd;

      const levelMatches = normalizedLevel === 'ALL'
        || (normalizedLevel === 'ERROR' && errorOnlyLevels.has(parsed.level))
        || (normalizedLevel === 'WARN_OR_ERROR' && severeLevels.has(parsed.level))
        || parsed.level === normalizedLevel;

      let correlation = '';
      if (matchedRunId) correlation = `runId:${matchedRunId}`;
      else if (matchedThread) correlation = `threadId:${normalizedThreadId}`;
      else if (matchedQuery && (!hasWindow || inWindow || normalizedLevel === 'ALL')) correlation = 'query';
      else if (inWindow && levelMatches && !normalizedQuery) correlation = 'time_window';
      else if (!hasWindow && normalizedRunIds.length === 0 && !normalizedThreadId && !normalizedQuery && levelMatches) {
        correlation = 'recent_level';
      }

      if (!correlation) continue;
      if (normalizedQuery && !matchedQuery && !matchedRunId && !matchedThread) continue;

      matched.push({
        file: name,
        timestampMs: parsed.timestampMs,
        level: parsed.level,
        correlation,
        text: boundHead(redactDiagnosticText(parsed.message, redactor), MAX_LOG_LINE_CHARS)
      });
    }
  }

  matched.sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0));
  const truncated = matched.length > boundedMax;
  const kept = truncated ? matched.slice(-boundedMax) : matched;
  return sanitizeDiagnosticJson({
    ok: true,
    logDirAvailable: true,
    scannedFiles,
    matchedCount: matched.length,
    truncated,
    entries: kept
  });
}

/**
 * Paginated, secret-redacted reader for a saved process output log captured
 * during a previous run.
 */
export async function readTaskDiagnosticProcessLog(options = {}) {
  const stores = resolveDefaultStores(options);
  const runId = typeof options.runId === 'string' ? options.runId.trim() : '';
  if (!runId) throw new Error('DIAGNOSTIC_RUN_ID_REQUIRED');

  const contentStoragePath = stores.harnessPath ?? stores.trajectoryPath ?? stores.threadPath;
  const logs = await readProcessOutputLogs(contentStoragePath, runId);
  const entries = Object.entries(logs);
  if (entries.length === 0) {
    return { ok: false, errorCode: 'PROCESS_LOG_NOT_FOUND', runId, availableDigests: [] };
  }

  let outputDigest = typeof options.outputDigest === 'string' ? options.outputDigest.trim() : '';
  let entry = outputDigest ? logs[outputDigest] : undefined;
  if (!entry && !outputDigest) {
    const failedEntries = entries
      .filter(([, item]) => item && (item.exitCode !== 0 || item.timedOut === true || item.aborted === true))
      .sort((a, b) => (b[1]?.recordedAtMs ?? 0) - (a[1]?.recordedAtMs ?? 0));
    const picked = failedEntries[0] ?? entries.sort((a, b) => (b[1]?.recordedAtMs ?? 0) - (a[1]?.recordedAtMs ?? 0))[0];
    outputDigest = picked[0];
    entry = picked[1];
  }
  if (!entry) {
    const redactor = createDiagnosticRedactor();
    return sanitizeDiagnosticJson({
      ok: false,
      errorCode: 'PROCESS_LOG_DIGEST_NOT_FOUND',
      runId,
      availableDigests: entries.map(([digest, item]) => ({
        outputDigest: digest,
        ...(item?.command ? { command: item.command } : {}),
        exitCode: item?.exitCode ?? null,
        ...(item?.failureSummary ? { failureSummary: redactDiagnosticText(item.failureSummary, redactor) } : {})
      }))
    });
  }

  const redactor = createDiagnosticRedactor();
  const stream = ['stdout', 'stderr', 'both'].includes(options.stream) ? options.stream : 'both';
  const offsetChars = Number.isInteger(options.offsetChars) && options.offsetChars >= 0 ? options.offsetChars : 0;
  const maxChars = Number.isInteger(options.maxChars) ? Math.min(Math.max(256, options.maxChars), 24_000) : 8000;

  const redactedStdout = redactDiagnosticText(entry.stdout ?? '', redactor);
  const redactedStderr = redactDiagnosticText(entry.stderr ?? '', redactor);
  const combined = stream === 'stderr'
    ? redactedStderr
    : stream === 'stdout'
      ? redactedStdout
      : [
          redactedStderr ? `[STDERR]\n${redactedStderr}` : '',
          redactedStdout ? `[STDOUT]\n${redactedStdout}` : ''
        ].filter(Boolean).join('\n\n');

  const slice = combined.slice(offsetChars, offsetChars + maxChars);
  return sanitizeDiagnosticJson({
    ok: true,
    runId,
    outputDigest,
    stream,
    ...(entry.command ? { command: entry.command } : {}),
    ...(Array.isArray(entry.args) ? { args: redactRuntimeArgv(entry.args).map((a) => redactDiagnosticText(a, redactor)) } : {}),
    ...(entry.cwd ? { cwd: entry.cwd } : {}),
    exitCode: entry.exitCode ?? null,
    timedOut: entry.timedOut === true,
    aborted: entry.aborted === true,
    ...(entry.failureSummary ? { failureSummary: redactDiagnosticText(entry.failureSummary, redactor) } : {}),
    ...(entry.testCounts ? { testCounts: entry.testCounts } : {}),
    ...(Array.isArray(entry.testFailures) ? { testFailures: redactDiagnosticValue(entry.testFailures, redactor) } : {}),
    offsetChars,
    returnedChars: slice.length,
    totalChars: combined.length,
    hasMore: offsetChars + slice.length < combined.length,
    content: slice
  });
}

const readAllEventsForRuns = (dbs, runIds) => {
  const byRun = new Map();
  for (const runId of runIds) {
    const byId = new Map();
    for (const db of dbs) {
      const rows = db.prepare('SELECT sequence, envelope FROM trajectory_events WHERE run_id = ? ORDER BY sequence ASC').all(runId);
      for (const row of rows) {
        try {
          const event = JSON.parse(row.envelope);
          if (event?.eventId) byId.set(event.eventId, event);
        } catch {
          // Skip malformed row without blocking diagnosis.
        }
      }
    }
    byRun.set(
      runId,
      [...byId.values()].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || (a.emittedAtMs ?? 0) - (b.emittedAtMs ?? 0))
    );
  }
  return byRun;
};

/**
 * Read a single secret-redacted trajectory event (plus immediate prev/next
 * neighbor events in the same run) by runId + eventId/sequence/toolCallId so
 * diagnosis subagents can drill down into exact failure payloads on demand.
 */
export async function readTaskDiagnosticEventDetail(options = {}) {
  const stores = resolveDefaultStores(options);
  const runId = typeof options.runId === 'string' ? options.runId.trim() : '';
  if (!runId) throw new Error('DIAGNOSTIC_RUN_ID_REQUIRED');

  const eventId = typeof options.eventId === 'string' && options.eventId.trim() ? options.eventId.trim() : '';
  const toolCallId = typeof options.toolCallId === 'string' && options.toolCallId.trim() ? options.toolCallId.trim() : '';
  const sequence = Number.isInteger(options.sequence) && options.sequence >= 0 ? options.sequence : null;
  const maxChars = Number.isInteger(options.maxChars) ? Math.min(Math.max(512, options.maxChars), 16_000) : 4000;
  if (!eventId && !toolCallId && sequence === null) {
    throw new Error('DIAGNOSTIC_EVENT_LOCATOR_REQUIRED');
  }

  const readers = [];
  let events = [];
  try {
    if (stores.harnessPath?.endsWith('.db') && existsSync(stores.harnessPath)) {
      const db = openHarnessDatabase(stores.harnessPath, { readOnly: true, verifyIntegrity: false });
      db.exec('BEGIN');
      readers.push(db);
      const archivePath = archiveDatabasePath(stores.harnessPath);
      if (archivePath && existsSync(archivePath)) {
        const archiveDb = openHarnessDatabase(archivePath, { readOnly: true, verifyIntegrity: false });
        archiveDb.exec('BEGIN');
        readers.push(archiveDb);
      }
      events = readAllEventsForRuns(readers, [runId]).get(runId) ?? [];
    }
  } finally {
    for (const reader of readers) {
      try { reader.exec('ROLLBACK'); } finally { reader.close(); }
    }
  }

  const redactor = createDiagnosticRedactor();
  const matchedIndex = events.findIndex((evt) => {
    const p = unwrapPayload(evt);
    if (eventId && evt.eventId === eventId) return true;
    if (sequence !== null && evt.sequence === sequence) return true;
    if (toolCallId && (p.id === toolCallId || p.toolCallId === toolCallId)) return true;
    return false;
  });

  if (matchedIndex < 0) {
    const failureSequences = events
      .filter((evt) => {
        const p = unwrapPayload(evt);
        return evt.kind === 'ActionFailed'
          || evt.kind === 'ToolActionNotExecuted'
          || evt.kind === 'LeaseFailed'
          || evt.kind === 'LeaseExecutionFailed'
          || evt.kind === 'TaskRunFailed'
          || (evt.kind === 'ToolInvocationCompleted' && (p.ok === false || String(p.status ?? '').toUpperCase() === 'FAILED'));
      })
      .slice(-20)
      .map((evt) => ({
        ...(evt.eventId ? { eventId: evt.eventId } : {}),
        sequence: evt.sequence,
        kind: evt.kind
      }));
    return sanitizeDiagnosticJson({
      ok: false,
      errorCode: 'DIAGNOSTIC_EVENT_NOT_FOUND',
      runId,
      availableFailureEvents: failureSequences
    });
  }

  const formatEvent = (evt, includeFullPayload = false) => {
    if (!evt) return undefined;
    const p = unwrapPayload(evt);
    const redactedPayload = includeFullPayload
      ? redactDiagnosticValue(p, redactor)
      : (summarizeHighlightPayload(evt.kind, p, redactor) ?? redactDiagnosticValue({
          name: p.name,
          capability: p.capability,
          ok: p.ok,
          errorCode: p.errorCode,
          status: p.status
        }, redactor));
    let payloadOut = redactedPayload;
    let truncated = false;
    if (includeFullPayload) {
      const encoded = JSON.stringify(redactedPayload ?? {});
      if (encoded.length > maxChars) {
        truncated = true;
        payloadOut = {
          truncated: true,
          originalChars: encoded.length,
          preview: boundHead(encoded, maxChars)
        };
      }
    }
    return {
      ...(evt.eventId ? { eventId: evt.eventId } : {}),
      sequence: evt.sequence,
      emittedAtMs: evt.emittedAtMs,
      kind: evt.kind,
      ...(truncated ? { truncated: true } : {}),
      payload: payloadOut
    };
  };

  return sanitizeDiagnosticJson({
    ok: true,
    runId,
    event: formatEvent(events[matchedIndex], true),
    ...(matchedIndex > 0 ? { prevEvent: formatEvent(events[matchedIndex - 1], false) } : {}),
    ...(matchedIndex + 1 < events.length ? { nextEvent: formatEvent(events[matchedIndex + 1], false) } : {})
  });
}

const summarizeHighlightPayload = (kind, p, redactor) => {
  if (kind === 'RunStateChanged') {
    return redactDiagnosticValue({
      from: p.from,
      to: p.to,
      ...(p.reason ? { reason: p.reason } : {})
    }, redactor);
  }
  if (kind === 'ModelRouteResolved') {
    return redactDiagnosticValue({
      provider: p.provider ?? p.selected?.provider,
      model: p.model ?? p.selected?.model,
      protocol: p.protocol ?? p.selected?.protocol,
      ...(p.reasonCode ? { reasonCode: p.reasonCode } : {})
    }, redactor);
  }
  if (kind === 'TaskRunFailed') {
    return redactDiagnosticValue({
      code: p.code,
      message: typeof p.message === 'string' ? boundHead(p.message, 400) : undefined,
      phase: p.phase,
      stepId: p.stepId,
      stepErrorCode: p.stepErrorCode,
      reportStatus: p.reportStatus,
      nextAction: p.nextAction,
      httpStatus: p.httpStatus,
      transportPhase: p.transportPhase,
      transportCause: p.transportCause,
      failureCodes: Array.isArray(p.failureCodes) ? p.failureCodes.slice(0, 8) : undefined
    }, redactor);
  }
  if (kind === 'TaskRunCompleted') {
    return {
      outcomeStatus: p.outcomeStatus ?? 'SUCCEEDED',
      ...(p.summary ? { summary: boundHead(redactDiagnosticText(String(p.summary), redactor), 240) } : {})
    };
  }
  if (kind === 'ActionFailed' || kind === 'LeaseFailed' || kind === 'LeaseExecutionFailed') {
    return redactDiagnosticValue({
      capability: p.capability,
      errorCode: p.errorCode,
      exitCode: p.exitCode,
      timedOut: p.timedOut === true ? true : undefined,
      aborted: p.aborted === true ? true : undefined,
      reason: p.reason,
      url: p.url,
      host: p.host,
      httpStatus: Number.isInteger(p.httpStatus) ? p.httpStatus : undefined,
      message: typeof p.message === 'string' ? boundHead(p.message, 240) : undefined
    }, redactor);
  }
  if (kind === 'ToolInvocationCompleted' || kind === 'ToolActionNotExecuted') {
    return redactDiagnosticValue({
      name: p.name,
      ok: p.ok,
      status: p.status,
      httpStatus: Number.isInteger(p.httpStatus) ? p.httpStatus : (Number.isInteger(p.status) ? p.status : undefined),
      errorCode: p.errorCode,
      outcomeClass: p.outcomeClass,
      command: p.command,
      url: p.url,
      host: p.host,
      query: p.query,
      engine: p.engine,
      exitCode: p.exitCode,
      timedOut: p.timedOut === true ? true : undefined,
      aborted: p.aborted === true ? true : undefined,
      durationMs: Number.isFinite(p.durationMs) ? p.durationMs : undefined,
      decisionReason: p.decisionReason ?? p.gateReason ?? p.reason,
      nextAction: p.nextAction,
      message: typeof p.message === 'string' ? boundHead(p.message, 240) : undefined,
      failureSummary: typeof p.failureSummary === 'string' ? boundHead(p.failureSummary, 240) : undefined
    }, redactor);
  }
  if (kind === 'ApprovalRequested' || kind === 'ApprovalResolved') {
    return redactDiagnosticValue({
      capability: p.capability,
      approved: p.approved,
      decision: p.decision,
      reason: p.reason,
      command: p.command
    }, redactor);
  }
  if (kind === 'VerificationCompleted' || kind === 'SemanticVerificationCompleted') {
    return redactDiagnosticValue({
      status: p.status ?? p.reportStatus,
      summary: typeof p.summary === 'string' ? boundHead(p.summary, 280) : undefined,
      failureCodes: Array.isArray(p.failureCodes) ? p.failureCodes.slice(0, 8) : undefined,
      nextAction: p.nextAction
    }, redactor);
  }
  if (kind === 'SubagentStarted' || kind === 'SubagentCompleted') {
    return redactDiagnosticValue({
      agentId: p.agentId ?? p.subagentId,
      name: p.name,
      mode: p.mode,
      state: p.state,
      errorCode: p.errorCode,
      model: p.model
    }, redactor);
  }
  if (kind === 'PlanStepStateChanged') {
    return redactDiagnosticValue({
      stepId: p.stepId,
      state: p.state ?? p.to,
      ...(p.reason ? { reason: redactDiagnosticText(String(p.reason), redactor).slice(0, 160) } : {})
    }, redactor);
  }
  if (kind === 'TaskSafetyPrechecked') {
    return redactDiagnosticValue({ status: p.status, reason: p.reason }, redactor);
  }
  if (kind === 'RoleWorkflowsSelected') {
    return redactDiagnosticValue({ roles: p.roles }, redactor);
  }
  if (kind === 'BuildTestProcessObserved' && p.receipt) {
    return redactDiagnosticValue({
      kind: p.receipt.kind,
      command: p.receipt.command,
      exitCode: p.receipt.exitCode,
      timedOut: p.receipt.timedOut === true ? true : undefined
    }, redactor);
  }
  return undefined;
};

const readCorrelatedExecutionRecords = async (executionStatePath, runIdSet, redactor) => {
  if (!executionStatePath || !existsSync(executionStatePath)) return [];
  try {
    const parsed = await readPersistentJsonFile(executionStatePath);
    const records = Array.isArray(parsed?.records)
      ? parsed.records
      : parsed?.records && typeof parsed.records === 'object'
        ? Object.values(parsed.records)
        : [];
    return records
      .filter((rec) => rec && runIdSet.has(rec.runId))
      .slice(-30)
      .map((rec) => redactDiagnosticValue({
        recordId: rec.recordId,
        recordType: rec.recordType,
        runId: rec.runId,
        state: rec.state,
        capability: rec.capability,
        reason: rec.reason ?? rec.errorCode,
        updatedAtMs: rec.updatedAtMs
      }, redactor));
  } catch {
    return [];
  }
};

const readCorrelatedDecisionTraces = async (decisionTracePath, runIdSet, redactor) => {
  if (!decisionTracePath || !existsSync(decisionTracePath)) return [];
  try {
    const parsed = await readPersistentJsonFile(decisionTracePath);
    const records = Array.isArray(parsed?.records)
      ? parsed.records
      : Array.isArray(parsed?.decisions)
        ? parsed.decisions
        : Array.isArray(parsed)
          ? parsed
          : [];
    return records
      .filter((rec) => rec && runIdSet.has(rec.runId ?? rec.taskId))
      .slice(-20)
      .map((rec) => redactDiagnosticValue({
        decisionId: rec.decisionId,
        runId: rec.runId ?? rec.taskId,
        decisionType: rec.decisionType,
        role: rec.role,
        status: rec.status,
        selectedOptionId: rec.selectedOptionId,
        reasonCodes: Array.isArray(rec.reasonCodes) ? rec.reasonCodes.slice(0, 8) : []
      }, redactor));
  } catch {
    return [];
  }
};

const buildNeighborSummary = (events, seq, { ownActionFailedSeq, ownToolCallId, pairedActionFailedSeqs } = {}) => {
  if (!Array.isArray(events) || events.length === 0 || !Number.isInteger(seq)) return undefined;
  const idx = events.findIndex((evt) => evt.sequence === seq);
  if (idx < 0) return undefined;
  const describe = (evt) => {
    if (!evt) return undefined;
    const p = unwrapPayload(evt);
    const tool = p.name || p.capability || '';
    const outcome = evt.kind === 'ToolInvocationCompleted'
      ? (p.ok === false ? 'FAILED' : 'OK')
      : evt.kind === 'ActionFailed'
        ? 'FAILED'
        : '';
    return [evt.kind, tool, outcome].filter(Boolean).join(':');
  };
  const isCandidateNeighbor = (evt) => {
    if (evt.kind !== 'ToolInvocationCompleted' && evt.kind !== 'ActionFailed' && evt.kind !== 'ToolActionNotExecuted') {
      return false;
    }
    if (evt.kind === 'ActionFailed') {
      if (Number.isInteger(ownActionFailedSeq) && evt.sequence === ownActionFailedSeq) return false;
      if (pairedActionFailedSeqs?.has(evt.sequence)) return false;
      if (ownToolCallId) {
        const p = unwrapPayload(evt);
        if (typeof p.toolCallId === 'string' && p.toolCallId.trim() === ownToolCallId) return false;
      }
    }
    return true;
  };
  const prevTool = events.slice(0, idx).reverse().find(isCandidateNeighbor);
  const nextTool = events.slice(idx + 1).find(isCandidateNeighbor);
  const prev = describe(prevTool ?? events[idx - 1]);
  const next = describe(nextTool ?? events[idx + 1]);
  if (!prev && !next) return undefined;
  return { ...(prev ? { prev } : {}), ...(next ? { next } : {}) };
};

const buildSanitizedFailureArgs = (item, redactor) => {
  const args = {};
  if (typeof item.command === 'string' && item.command) args.command = item.command;
  if (Array.isArray(item.args) && item.args.length) {
    args.args = redactRuntimeArgv(item.args).map((part) => redactDiagnosticText(String(part), redactor));
  }
  if (typeof item.cwd === 'string' && item.cwd) args.cwd = item.cwd;
  if (typeof item.url === 'string' && item.url) args.url = redactDiagnosticText(item.url, redactor);
  if (typeof item.host === 'string' && item.host) args.host = item.host;
  if (typeof item.method === 'string' && item.method) args.method = item.method;
  if (typeof item.path === 'string' && item.path) args.path = redactDiagnosticText(item.path, redactor);
  if (typeof item.query === 'string' && item.query) args.query = redactDiagnosticText(item.query, redactor);
  if (typeof item.engine === 'string' && item.engine) args.engine = item.engine;
  if (typeof item.browserAction === 'string' && item.browserAction) {
    args.browserAction = redactDiagnosticText(item.browserAction, redactor);
  }
  return Object.keys(args).length > 0 ? args : undefined;
};

const isRawPayloadDigestOnly = (rawEvent) => {
  if (!rawEvent) return false;
  const p = unwrapPayload(rawEvent);
  if (!p || typeof p !== 'object') return false;
  const hasDigest = (typeof p.outputDigest === 'string' && p.outputDigest.trim().length > 0)
    || (typeof p.outcomeDigest === 'string' && p.outcomeDigest.trim().length > 0);
  if (!hasDigest) return false;
  const hasDetail = Boolean(
    (typeof p.errorCode === 'string' && p.errorCode.trim())
    || (typeof p.message === 'string' && p.message.trim())
    || (typeof p.failureSummary === 'string' && p.failureSummary.trim())
    || (typeof p.decisionReason === 'string' && p.decisionReason.trim())
    || (typeof p.gateReason === 'string' && p.gateReason.trim())
    || (typeof p.reason === 'string' && p.reason.trim())
    || (typeof p.causeCode === 'string' && p.causeCode.trim())
    || (Number.isInteger(p.httpStatus) && p.httpStatus >= 100 && p.httpStatus <= 599)
    || (Number.isInteger(p.status) && p.status >= 100 && p.status <= 599)
    || (p.exitCode !== undefined && p.exitCode !== null)
    || p.timedOut === true
    || p.aborted === true
  );
  return !hasDetail;
};

const hasExtraRawPayloadDetail = (rawEvent, surfaced = {}) => {
  if (!rawEvent) return false;
  const p = unwrapPayload(rawEvent);
  if (!p || typeof p !== 'object') return false;
  const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
  if (nonEmpty(p.errorCode) && !nonEmpty(surfaced.errorCode)) return true;
  if (nonEmpty(p.causeCode) && !nonEmpty(surfaced.causeCode)) return true;
  const rawHttp = Number.isInteger(p.httpStatus) && p.httpStatus >= 100 && p.httpStatus <= 599
    ? p.httpStatus
    : Number.isInteger(p.status) && p.status >= 100 && p.status <= 599
      ? p.status
      : undefined;
  if (rawHttp !== undefined && !Number.isInteger(surfaced.httpStatus)) return true;
  if ((nonEmpty(p.message) || nonEmpty(p.failureSummary) || nonEmpty(p.outputTail)) && !nonEmpty(surfaced.errorMessage)) return true;
  if ((nonEmpty(p.decisionReason) || nonEmpty(p.gateReason) || nonEmpty(p.reason)) && !nonEmpty(surfaced.decisionReason) && !nonEmpty(surfaced.errorMessage)) return true;
  return false;
};

const buildRunFailureEvents = (runId, baseRun, events, redactor) => {
  const pairedActionFailedSeqs = new Set(
    (baseRun.actionFailures ?? [])
      .filter((af) => Number.isInteger(af?.actionFailedSequence) && Number.isInteger(af?.toolCompletedSequence))
      .map((af) => af.actionFailedSequence)
  );
  const combined = [
    ...(baseRun.actionFailures ?? [])
      .filter((item) => !item?.expectedMiss)
      .map((item) => ({ ...item, source: 'ActionFailed', seq: item.toolCompletedSequence ?? item.actionFailedSequence })),
    ...(baseRun.otherToolFailures ?? [])
      .filter((item) => !item?.expectedMiss)
      .map((item) => ({ ...item, source: item.kind || 'ToolInvocationCompleted', seq: item.sequence }))
  ].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || (a.emittedAtMs ?? 0) - (b.emittedAtMs ?? 0));

  return combined.map((item) => {
    const { taxonomy, isPolicyBlock } = classifyFailureTaxonomy(item);
    const sanitizedArgs = buildSanitizedFailureArgs(item, redactor);
    const rawMsg = item.failureSummary || item.message || item.decisionReason || item.outputTail || '';
    const errorMessage = rawMsg ? boundHead(redactDiagnosticText(String(rawMsg), redactor), 500) : undefined;
    const neighborSummary = buildNeighborSummary(events, item.seq, {
      ownActionFailedSeq: item.actionFailedSequence,
      ownToolCallId: item.toolCallId,
      pairedActionFailedSeqs
    });
    const missingDetail = !item.errorCode
      && !item.decisionReason
      && !errorMessage
      && !Number.isInteger(item.httpStatus)
      && (item.exitCode === undefined || item.exitCode === null)
      && item.timedOut !== true
      && item.aborted !== true;
    const rawEvent = events.find((evt) => (item.eventId && evt.eventId === item.eventId) || (Number.isInteger(item.seq) && evt.sequence === item.seq));
    const digestOnlyUnrecoverable = missingDetail && isRawPayloadDigestOnly(rawEvent);
    const noExtraDetailInStore = Boolean(rawEvent) && !missingDetail && !digestOnlyUnrecoverable && !hasExtraRawPayloadDetail(rawEvent, { ...item, errorMessage });
    return redactDiagnosticValue({
      ...(item.eventId ? { eventId: item.eventId } : {}),
      runId,
      ...(Number.isInteger(item.seq) ? { sequence: item.seq } : {}),
      ...(Number.isInteger(item.round) ? { round: item.round } : {}),
      ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}),
      ...(Number.isFinite(item.emittedAtMs) ? { emittedAtMs: item.emittedAtMs } : {}),
      source: item.source,
      tool: item.tool || 'unknown',
      taxonomy,
      isPolicyBlock,
      ...(sanitizedArgs ? { sanitizedArgs } : {}),
      ...(item.errorCode ? { errorCode: item.errorCode } : {}),
      ...(item.causeCode ? { causeCode: item.causeCode } : {}),
      ...(item.decisionReason ? { decisionReason: item.decisionReason } : {}),
      ...(Number.isInteger(item.httpStatus) ? { httpStatus: item.httpStatus } : {}),
      ...(item.exitCode !== undefined && item.exitCode !== null ? { exitCode: item.exitCode } : {}),
      ...(item.timedOut === true ? { timedOut: true } : {}),
      ...(item.aborted === true ? { aborted: true } : {}),
      ...(Number.isInteger(item.timeoutMs) && item.timeoutMs >= 1 ? { timeoutMs: item.timeoutMs } : {}),
      ...(item.circuitBroken === true ? { circuitBroken: true } : {}),
      ...(Number.isInteger(item.consecutiveFailures) && item.consecutiveFailures >= 1 ? { consecutiveFailures: item.consecutiveFailures } : {}),
      ...(Number.isFinite(item.durationMs) ? { durationMs: item.durationMs } : {}),
      ...(Number.isInteger(item.httpDurationMs) && item.httpDurationMs >= 0 ? { httpDurationMs: item.httpDurationMs } : {}),
      ...(Number.isInteger(item.redirectHops) && item.redirectHops >= 1 ? { redirectHops: item.redirectHops } : {}),
      ...(errorMessage ? { errorMessage } : {}),
      ...(item.nextAction ? { nextAction: item.nextAction } : {}),
      ...(digestOnlyUnrecoverable ? { digestOnlyUnrecoverable: true } : {}),
      ...(noExtraDetailInStore ? { noExtraDetailInStore: true } : {}),
      ...(neighborSummary ? { neighborSummary } : {})
    }, redactor);
  });
};

const buildRelevantToolSourceHints = (toolSourceIndex) => {
  if (!toolSourceIndex || typeof toolSourceIndex !== 'object') return undefined;
  const hints = {};
  for (const files of Object.values(toolSourceIndex)) {
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      if (DIAGNOSTIC_SOURCE_HINTS[file] && !hints[file]) {
        hints[file] = DIAGNOSTIC_SOURCE_HINTS[file];
      }
    }
  }
  return Object.keys(hints).length > 0 ? hints : undefined;
};

const isWindowsPlatformContext = ({ platform = process.platform, releaseChannel } = {}) =>
  platform === 'win32' || releaseChannel === 'WINDOWS_FULL_LOCAL';

const buildRelevantToolSourceIndex = (runs, failureEvents, signals, options = {}) => {
  const index = {};
  const isWin = isWindowsPlatformContext(options);
  const addTool = (tool) => {
    if (!tool || index[tool]) return;
    if (tool === 'shell.execute') {
      index[tool] = isWin
        ? [
            'runtime/src/controlled-tools.mjs',
            'runtime/src/restricted-windows-executor.mjs',
            'runtime/src/platform/windows-command.mjs',
            'runtime/src/platform/windows-env.mjs',
            'runtime/src/tool-registry.mjs'
          ]
        : [
            'runtime/src/controlled-tools.mjs',
            'runtime/src/platform/executor.mjs',
            'runtime/src/platform/environment-policy.mjs',
            'runtime/src/tool-registry.mjs'
          ];
      return;
    }
    if (tool === 'test.execute') {
      index[tool] = isWin
        ? [
            'runtime/src/controlled-tools.mjs',
            'runtime/src/restricted-windows-executor.mjs',
            'runtime/src/tool-registry.mjs',
            'runtime/src/decision/build-test-verification.mjs'
          ]
        : [
            'runtime/src/controlled-tools.mjs',
            'runtime/src/platform/executor.mjs',
            'runtime/src/tool-registry.mjs',
            'runtime/src/decision/build-test-verification.mjs'
          ];
      return;
    }
    if (DIAGNOSTIC_TOOL_SOURCE_INDEX[tool]) {
      index[tool] = DIAGNOSTIC_TOOL_SOURCE_INDEX[tool];
      return;
    }
    const ns = String(tool).includes('.') ? String(tool).split('.')[0] : '';
    if (ns && DIAGNOSTIC_TOOL_NAMESPACE_SOURCE_INDEX[ns]) {
      index[tool] = DIAGNOSTIC_TOOL_NAMESPACE_SOURCE_INDEX[ns];
    }
  };
  for (const evt of failureEvents) addTool(evt.tool);
  for (const run of runs) {
    for (const lf of run.leaseFailures ?? []) addTool(lf.capability);
    for (const ap of run.approvals ?? []) addTool(ap.capability);
    if ((run.subagentFailures ?? []).length > 0) addTool('subagent.run_parallel');
  }
  const hasSchemaError = (Array.isArray(failureEvents) ? failureEvents : [])
    .some((evt) => evt?.taxonomy === FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR);
  if (hasSchemaError) {
    const alreadyIndexed = new Set(Object.values(index).flat());
    const missing = ['runtime/src/plugins/task-runner.mjs', 'runtime/src/tool-registry.mjs']
      .filter((f) => !alreadyIndexed.has(f));
    if (missing.length > 0) {
      index['schema-validation'] = missing;
    }
  }
  const signalCodes = new Set((signals ?? []).map((s) => s.code));
  if (signalCodes.has('SCOPE_VIOLATION') || signalCodes.has('LEASE_REVOKED')) {
    index['lease/scope'] = [
      'runtime/src/runtime-safety-monitor.mjs',
      'runtime/src/host/task-workspace-wiring.mjs',
      'runtime/src/execution-scope-snapshot.mjs',
      'runtime/src/git-observer.mjs'
    ];
  }
  if (signalCodes.has('VERIFICATION_FAILED')) {
    index['verification'] = ['runtime/src/deliverable-verifier.mjs', 'runtime/src/decision/build-test-verification.mjs', 'runtime/src/verdict-policy.mjs', 'runtime/src/role-workflows.mjs'];
  }
  if (signalCodes.has('MODEL_OR_TRANSPORT_FAILURE')) {
    index['model-transport'] = ['runtime/src/plugins/model-openai.mjs', 'runtime/src/plugins/model-deepseek.mjs'];
  }
  if (signalCodes.has('PATCH_MISMATCH_LOOP')) {
    index['patch-mismatch'] = ['runtime/src/text-patch.mjs', 'runtime/src/controlled-tools.mjs'];
  }
  if (signalCodes.has('GIT_PUSH_UNVERIFIED') || signalCodes.has('GIT_PUSH_AUTH_REQUIRED')
    || signalCodes.has('GIT_PUSH_FAILED') || signalCodes.has('GIT_COMMIT_FAILED')) {
    index['git-delivery'] = ['runtime/src/git-commit-scope.mjs', 'runtime/src/delivery-contracts.mjs', 'runtime/src/verdict-policy.mjs'];
  }
  if (signalCodes.has('CONTEXT_OR_VISION_CAPABILITY_MISMATCH')) {
    index['context-vision'] = ['runtime/src/context-compaction.mjs', 'runtime/src/vision-model.mjs', 'runtime/src/model-context-limits.mjs'];
  }
  return Object.keys(index).length > 0 ? index : undefined;
};

const buildFirstFailureAnchor = (enrichedRuns = [], allFailureEvents = []) => {
  const firstEvent = (Array.isArray(allFailureEvents) ? allFailureEvents : []).find((evt) => evt && !evt.expectedMiss);
  if (firstEvent) {
    return {
      runId: firstEvent.runId,
      ...(Number.isInteger(firstEvent.sequence) ? { sequence: firstEvent.sequence } : {}),
      kind: firstEvent.source || 'ToolFailure',
      ...(firstEvent.tool ? { tool: firstEvent.tool } : {}),
      ...(firstEvent.taxonomy ? { taxonomy: firstEvent.taxonomy } : {}),
      ...(firstEvent.errorCode || firstEvent.decisionReason ? { errorCode: firstEvent.errorCode || firstEvent.decisionReason } : {}),
      summary: String(firstEvent.errorMessage || firstEvent.failureSummary || firstEvent.message || firstEvent.errorCode || firstEvent.tool || '首次失败事件').slice(0, 220),
      ...(firstEvent.neighborSummary ? { neighborSummary: firstEvent.neighborSummary } : {})
    };
  }
  for (const run of Array.isArray(enrichedRuns) ? enrichedRuns : []) {
    const lf = run?.leaseFailures?.[0];
    if (lf) {
      return {
        runId: run.runId,
        ...(Number.isInteger(lf.sequence) ? { sequence: lf.sequence } : {}),
        kind: lf.kind || 'LeaseFailed',
        ...(lf.capability ? { tool: lf.capability } : {}),
        taxonomy: FAILURE_TAXONOMY.LEASE_OR_SANDBOX_BLOCKED,
        ...(lf.errorCode || lf.reason ? { errorCode: lf.errorCode || lf.reason } : {}),
        summary: String(lf.reason || lf.errorCode || '首次租约失败').slice(0, 220)
      };
    }
    const failedVer = (run?.verifications ?? []).find((v) => !['PASS', 'PASSED', 'SUCCEEDED'].includes(String(v?.status ?? '').toUpperCase()));
    if (failedVer) {
      return {
        runId: run.runId,
        ...(Number.isInteger(failedVer.sequence) ? { sequence: failedVer.sequence } : {}),
        kind: failedVer.kind || 'VerificationCompleted',
        tool: 'verifier',
        taxonomy: FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION,
        ...(failedVer.failureCodes?.[0] ? { errorCode: failedVer.failureCodes[0] } : {}),
        summary: String(failedVer.summary || failedVer.failureCodes?.join(', ') || '首次验收未通过').slice(0, 220)
      };
    }
    const subFail = run?.subagentFailures?.[0];
    if (subFail) {
      return {
        runId: run.runId,
        ...(Number.isInteger(subFail.sequence) ? { sequence: subFail.sequence } : {}),
        kind: 'SubagentCompleted',
        tool: subFail.name || 'subagent',
        taxonomy: FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION,
        ...(subFail.errorCode ? { errorCode: subFail.errorCode } : {}),
        summary: String(subFail.summary || subFail.errorCode || '首次子Agent失败').slice(0, 220)
      };
    }
    if (run?.taskFailed) {
      return {
        runId: run.runId,
        kind: 'TaskRunFailed',
        tool: run.taskFailed.phase || 'runtime',
        taxonomy: run.taskFailed.httpStatus ? 'MODEL_TRANSPORT' : FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION,
        ...(run.taskFailed.code ? { errorCode: run.taskFailed.code } : {}),
        summary: String(run.taskFailed.message || run.taskFailed.summary || run.taskFailed.code || '任务失败').slice(0, 220)
      };
    }
  }
  return undefined;
};

const extractWebFailureHost = (evt) => {
  const directHost = evt?.sanitizedArgs?.host || evt?.host;
  if (typeof directHost === 'string' && directHost.trim()) return directHost.trim().toLowerCase();
  const rawUrl = evt?.sanitizedArgs?.url || evt?.url;
  if (typeof rawUrl === 'string' && rawUrl.trim()) {
    try {
      return new URL(rawUrl.trim()).hostname.replace(/^\[|\]$/gu, '').toLowerCase();
    } catch {
      return undefined;
    }
  }
  return undefined;
};

const normalizeWebFailureTarget = (evt) => {
  const rawUrl = evt?.sanitizedArgs?.url || evt?.url;
  if (typeof rawUrl === 'string' && rawUrl.trim()) {
    try {
      const parsed = new URL(rawUrl.trim());
      parsed.hash = '';
      return `${parsed.origin}${parsed.pathname}`.toLowerCase();
    } catch {
      return rawUrl.trim().toLowerCase().slice(0, 200);
    }
  }
  return extractWebFailureHost(evt);
};

const SPECIFIC_WEB_ERROR_CODE_RE = /^(?:WEB_|HTTP_\d{3}$|EXECUTOR_NETWORK_TIMEOUT$|EXECUTOR_ABORTED$|EXECUTOR_NETWORK_ABORTED$|SAFETY_NETWORK_)/u;

export function analyzeWebNetworkFailures(failureEvents = []) {
  const webEvents = (Array.isArray(failureEvents) ? failureEvents : [])
    .filter((evt) => evt?.taxonomy === FAILURE_TAXONOMY.WEB_NETWORK_FAILURE);
  if (webEvents.length === 0) return undefined;
  const hostCounts = new Map();
  const targetCounts = new Map();
  let timedOutCount = 0;
  let challengeCount = 0;
  let circuitBrokenCount = 0;
  let missingUnderlyingCauseCount = 0;

  for (const evt of webEvents) {
    const host = extractWebFailureHost(evt);
    if (host) hostCounts.set(host, (hostCounts.get(host) ?? 0) + 1);
    const target = normalizeWebFailureTarget(evt);
    if (target) targetCounts.set(target, (targetCounts.get(target) ?? 0) + 1);
    const isTimedOut = evt.timedOut === true
      || evt.errorCode === 'WEB_REQUEST_TIMEOUT'
      || evt.errorCode === 'EXECUTOR_NETWORK_TIMEOUT'
      || evt.errorCode === 'EXECUTION_TIMED_OUT';
    if (isTimedOut) timedOutCount += 1;
    if (evt.errorCode === 'WEB_SOURCE_CHALLENGE') challengeCount += 1;
    if (evt.circuitBroken === true || evt.errorCode === 'WEB_URL_CIRCUIT_OPEN' || evt.errorCode === 'WEB_LOOKUP_FAILURE_BUDGET_EXCEEDED') {
      circuitBrokenCount += 1;
    }
    const hasUnderlyingCause = isTimedOut
      || evt.aborted === true
      || Number.isInteger(evt.httpStatus)
      || (typeof evt.causeCode === 'string' && evt.causeCode.trim().length > 0)
      || (typeof evt.errorCode === 'string' && SPECIFIC_WEB_ERROR_CODE_RE.test(evt.errorCode));
    if (!hasUnderlyingCause) missingUnderlyingCauseCount += 1;
  }

  const distinctHosts = [...hostCounts.keys()];
  const repeatedHosts = [...hostCounts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([host, count]) => ({ host, count }));
  const repeatedTargets = [...targetCounts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([target, count]) => ({ target, count }));
  const allChallengeFailures = webEvents.length > 0 && challengeCount === webEvents.length;

  const degradedToSearchAndSucceeded = webEvents.length > 0
    && webEvents.every((evt) => typeof evt?.neighborSummary?.next === 'string' && evt.neighborSummary.next.endsWith(':OK'));

  return {
    totalWebFailures: webEvents.length,
    distinctHostCount: distinctHosts.length,
    ...(distinctHosts.length > 0 ? { distinctHosts: distinctHosts.slice(0, 8) } : {}),
    timedOutCount,
    challengeCount,
    ...(allChallengeFailures ? { allChallengeFailures: true } : {}),
    circuitBrokenCount,
    missingUnderlyingCauseCount,
    ...(repeatedHosts.length > 0 ? { repeatedHosts } : {}),
    ...(repeatedTargets.length > 0 ? { repeatedTargets } : {}),
    ...(degradedToSearchAndSucceeded ? { degradedToSearchAndSucceeded: true } : {}),
    multiHostFailureSuspected: distinctHosts.length >= 2,
    observabilityGapSuspected: missingUnderlyingCauseCount > 0
  };
}

export function assessDiagnosticEvidence({
  runs = [],
  failureEvents = [],
  preliminarySignals = [],
  hostLogs,
  workspaceCwd,
  platform = process.platform,
  releaseChannel
} = {}) {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const safeFailures = Array.isArray(failureEvents) ? failureEvents : [];
  const hasConcreteFailureDetail = (evt) => Boolean(
    evt?.errorCode
    || evt?.decisionReason
    || (typeof evt?.errorMessage === 'string' && evt.errorMessage.trim())
    || Number.isInteger(evt?.httpStatus)
    || (evt?.exitCode !== undefined && evt?.exitCode !== null)
    || evt?.timedOut === true
    || evt?.aborted === true
  );

  const eventsWithErrorDetail = safeFailures.filter(hasConcreteFailureDetail).length;
  const eventsMissingErrorDetail = safeFailures.length - eventsWithErrorDetail;

  const hasTaskFailedDetail = safeRuns.some((r) => Boolean(
    r?.taskFailed && (r.taskFailed.code || r.taskFailed.message || r.taskFailed.httpStatus || r.taskFailed.summary)
  ));
  const hasLeaseDetail = safeRuns.some((r) => (r?.leaseFailures ?? []).some((lf) => Boolean(lf?.errorCode || lf?.reason)));
  const hasVerificationDetail = safeRuns.some((r) => (r?.verifications ?? []).some((v) =>
    !['PASS', 'PASSED', 'SUCCEEDED'].includes(String(v?.status ?? '').toUpperCase())
    && Boolean((v?.failureCodes?.length ?? 0) > 0 || v?.summary)
  ));
  const hasHostErrorLog = (hostLogs?.entries ?? []).some((e) => e.level === 'ERROR' || e.level === 'FATAL');
  const totalHardFailures = safeRuns.reduce((sum, r) => sum + (r?.hardFailureCount ?? 0), 0);
  const hasAnySignal = (preliminarySignals ?? []).length > 0 || totalHardFailures > 0 || safeFailures.length > 0;

  const missingEvidence = [];
  const recommendedDrillDownCalls = [];
  if (totalHardFailures > 0 && safeFailures.length === 0) {
    missingEvidence.push(`存在 ${totalHardFailures} 次硬失败计数，但未提取到任何失败事件明细。`);
  }
  let historicalDigestOnlyCount = 0;
  for (const evt of safeFailures) {
    if (!hasConcreteFailureDetail(evt)) {
      if (evt.digestOnlyUnrecoverable === true) {
        historicalDigestOnlyCount += 1;
        missingEvidence.push(`事件 ${evt.eventId || `seq=${evt.sequence}`} (${evt.tool}) 属旧版历史落盘仅存摘要（digestOnlyUnrecoverable=true，底层 SQLite 无 errorCode/httpStatus/message 原文，调用 diagnostics.get_event_detail 亦无法补采）。`);
        continue;
      }
      missingEvidence.push(`事件 ${evt.eventId || `seq=${evt.sequence}`} (${evt.tool}) 缺失 errorCode / errorMessage / httpStatus 原文。`);
      if (evt.noExtraDetailInStore !== true && recommendedDrillDownCalls.length < 4 && evt.runId && (evt.eventId || Number.isInteger(evt.sequence))) {
        recommendedDrillDownCalls.push({
          tool: 'diagnostics.get_event_detail',
          args: {
            runId: evt.runId,
            ...(evt.eventId ? { eventId: evt.eventId } : { sequence: evt.sequence })
          }
        });
      }
    }
  }

  let level = 'NONE';
  if (hasAnySignal) {
    const hasAnyConcreteOtherEvidence = hasTaskFailedDetail || hasLeaseDetail || hasVerificationDetail || hasHostErrorLog;
    if ((totalHardFailures > 0 || safeFailures.length > 0) && eventsWithErrorDetail === 0 && !hasAnyConcreteOtherEvidence) {
      level = 'INSUFFICIENT';
    } else if (eventsMissingErrorDetail > 0 && eventsWithErrorDetail > 0) {
      level = 'PARTIAL';
    } else if (eventsWithErrorDetail > 0 || hasAnyConcreteOtherEvidence) {
      level = 'CONFIRMED';
    } else {
      level = 'INSUFFICIENT';
    }
  }

  const webNetworkDiagnostics = analyzeWebNetworkFailures(safeFailures);
  const patchSchemaRaw = analyzePatchAndSchemaFailures(safeFailures, safeRuns, { workspaceCwd });
  const schemaContractDiagnostics = patchSchemaRaw.schemaContractFailureCount > 0
    ? {
        schemaContractFailureCount: patchSchemaRaw.schemaContractFailureCount,
        jsonParseFailureCount: patchSchemaRaw.jsonParseFailureCount,
        affectedTools: patchSchemaRaw.affectedTools,
        ...(patchSchemaRaw.rejectedSchemaPaths?.length ? { rejectedSchemaPaths: patchSchemaRaw.rejectedSchemaPaths } : {}),
        ...(patchSchemaRaw.modelFacingGuidanceAlreadyInTaskRunner !== undefined
          ? { modelFacingGuidanceAlreadyInTaskRunner: patchSchemaRaw.modelFacingGuidanceAlreadyInTaskRunner }
          : {}),
        ...(patchSchemaRaw.promptSchemaExposureActive !== undefined
          ? { promptSchemaExposureActive: patchSchemaRaw.promptSchemaExposureActive }
          : {}),
        ...(patchSchemaRaw.toolsWithCondensedPromptSchema?.length
          ? { toolsWithCondensedPromptSchema: patchSchemaRaw.toolsWithCondensedPromptSchema }
          : {}),
        ...(patchSchemaRaw.sharedBuildAndPatchSlideSchema !== undefined
          ? { sharedBuildAndPatchSlideSchema: patchSchemaRaw.sharedBuildAndPatchSlideSchema }
          : {}),
        ...(patchSchemaRaw.schemaBuilderAliasDrifts?.length
          ? { schemaBuilderAliasDrifts: patchSchemaRaw.schemaBuilderAliasDrifts }
          : {}),
        ...(patchSchemaRaw.promptSchemaCrossToolConflicts?.length
          ? { promptSchemaCrossToolConflicts: patchSchemaRaw.promptSchemaCrossToolConflicts }
          : {})
      }
    : undefined;
  const shellEnvironmentDiagnostics = analyzeShellEnvironmentFailures(safeFailures, safeRuns, { platform, releaseChannel });
  const historicalLegacyOutcomeCount = safeFailures.filter(
    (evt) => evt?.source === 'ActionFailed' && !evt?.errorCode && !evt?.digestOnlyUnrecoverable
  ).length;

  return {
    level,
    canAssertCodeFixable: level === 'CONFIRMED' || level === 'PARTIAL',
    totalFailureEvents: safeFailures.length,
    eventsWithErrorDetail,
    eventsMissingErrorDetail,
    ...(historicalDigestOnlyCount > 0
      ? {
          historicalDigestOnlyCount,
          historicalSchemaNote: '检测到旧版运行时落盘的仅摘要历史事件（底层无 errorCode/message 原文，不可通过补采恢复）；核查当前代码是否存在可观测性缺口时，必须同时核对 runtime/src/tool-registry.mjs 与 runtime/src/host/task-workspace-wiring.mjs 的当前实现，严禁仅凭旧轨迹缺字段断言当前源码未修复，也严禁建议用户重复补采此类仅摘要事件。'
        }
      : {}),
    ...(historicalLegacyOutcomeCount > 0
      ? {
          historicalLegacyOutcomeCount,
          historicalLegacyOutcomeNote: '检测到旧构建落盘的 ActionFailed 事件未携带 errorCode（当前源码 buildActionOutcomeFields 已默认写入 EXECUTION_TIMED_OUT / HTTP_* / EXECUTOR_RESULT_FAILED）；归因时须区分「旧运行版本落盘缺口」与「当前待修源码缺陷」。'
        }
      : {}),
    ...(webNetworkDiagnostics ? { webNetworkDiagnostics } : {}),
    ...(schemaContractDiagnostics ? { schemaContractDiagnostics } : {}),
    ...(shellEnvironmentDiagnostics ? { shellEnvironmentDiagnostics } : {}),
    ...(missingEvidence.length > 0 ? { missingEvidence: missingEvidence.slice(0, 8) } : {}),
    ...(recommendedDrillDownCalls.length > 0 ? { recommendedDrillDownCalls } : {})
  };
}

const derivePreliminarySignals = (runs, executionRecords, hostLogs, failureEvents = []) => {
  const signals = [];
  const push = (code, severity, summary, runId) => {
    if (signals.some((item) => item.code === code && item.runId === runId)) return;
    signals.push({ code, severity, summary, ...(runId ? { runId } : {}) });
  };

  for (const run of runs) {
    if (run.isLive) {
      push('RUN_STILL_LIVE_OR_CRASHED', 'WARN', `Run ${run.runId} 尚未记录终态事件（当前状态 ${run.state}，seq=${run.latestSequence}），可能仍在运行或异常中断。`, run.runId);
    }
    const tf = run.taskFailed;
    if (tf) {
      if (tf.httpStatus || tf.transportPhase || tf.transportCause || /MODEL|RATE_LIMIT|TIMEOUT|NETWORK|FETCH|429|5\d\d/iu.test(String(tf.code ?? ''))) {
        push('MODEL_OR_TRANSPORT_FAILURE', 'HIGH', `模型/传输层报错：code=${tf.code ?? 'UNKNOWN'}${tf.httpStatus ? ` http=${tf.httpStatus}` : ''}${tf.transportPhase ? ` phase=${tf.transportPhase}` : ''}${tf.transportCause ? ` cause=${tf.transportCause}` : ''}`, run.runId);
      } else if (/SCOPE_VIOLATION/iu.test(String(tf.code ?? '') + String(tf.message ?? ''))) {
        push('SCOPE_VIOLATION', 'HIGH', `触发执行范围越界保护（SCOPE_VIOLATION）：${tf.message ?? ''}`, run.runId);
      } else if (/VERIF|BUILD_TEST/iu.test(String(tf.code ?? '') + String(tf.nextAction ?? ''))) {
        push('VERIFICATION_FAILED', 'HIGH', `验收/构建测试门禁未通过：code=${tf.code ?? 'UNKNOWN'} status=${tf.reportStatus ?? ''}`, run.runId);
      } else {
        push('TASK_RUN_FAILED', 'HIGH', `任务以失败结束：code=${tf.code ?? 'UNKNOWN'} ${tf.message ?? ''}`.trim(), run.runId);
      }
    }
    if (run.continuation?.failureCode) {
      push('CONTINUATION_FAILURE_SNAPSHOT', 'MEDIUM', `中断续跑快照记录失败：${run.continuation.failureCode}（phase=${run.continuation.failurePhase || 'unknown'}, round=${run.continuation.failedRound}）`, run.runId);
    }
    const scopeFailures = (run.leaseFailures ?? []).filter((item) => /SCOPE_VIOLATION/iu.test(String(item.errorCode ?? '')));
    if (scopeFailures.length > 0) {
      push('SCOPE_VIOLATION', 'HIGH', `检测到 ${scopeFailures.length} 次租约范围越界（SCOPE_VIOLATION）。`, run.runId);
    }
    const rejectedApprovals = (run.approvals ?? []).filter((item) => item.approved === false || String(item.decision ?? '').toUpperCase() === 'REJECTED');
    if (rejectedApprovals.length > 0) {
      push('APPROVAL_REJECTED', 'MEDIUM', `检测到 ${rejectedApprovals.length} 次人工审批拒绝或超时取消。`, run.runId);
    }
    const failedVerifications = (run.verifications ?? []).filter((item) => !['PASS', 'PASSED', 'SUCCEEDED'].includes(String(item.status ?? '').toUpperCase()));
    if (failedVerifications.length > 0) {
      const vCodes = [...new Set(failedVerifications.flatMap((item) => (Array.isArray(item.failureCodes) ? item.failureCodes : [])).filter((c) => typeof c === 'string' && c.trim()))];
      push('VERIFICATION_FAILED', 'HIGH', `检测到 ${failedVerifications.length} 次验证未通过${vCodes.length > 0 ? `（${vCodes.slice(0, 6).join(', ')}）` : ''}。`, run.runId);
      for (const code of ['GIT_PUSH_UNVERIFIED', 'GIT_PUSH_AUTH_REQUIRED', 'GIT_PUSH_FAILED', 'GIT_COMMIT_FAILED']) {
        if (vCodes.includes(code)) {
          const severity = code === 'GIT_PUSH_UNVERIFIED' ? 'MEDIUM' : 'HIGH';
          push(code, severity, `交付契约未满足：${code}。`, run.runId);
        }
      }
    }

    const runFailures = failureEvents.filter((evt) => evt.runId === run.runId);
    const byTax = {};
    for (const evt of runFailures) {
      byTax[evt.taxonomy] = (byTax[evt.taxonomy] ?? 0) + 1;
    }
    if ((run.hardFailureCount ?? 0) > 0) {
      const actionHard = (run.actionFailures ?? []).filter((i) => !i.expectedMiss).length;
      const unmatchedHard = (run.otherToolFailures ?? []).filter((i) => !i.expectedMiss).length;
      const taxSummary = Object.entries(byTax).map(([k, v]) => `${k}=${v}`).join(', ');
      push(
        'TOOL_OR_COMMAND_HARD_FAILURE',
        'HIGH',
        `存在 ${run.hardFailureCount} 次硬失败（ActionFailed=${actionHard}，未配对工具失败=${unmatchedHard}${taxSummary ? `；分类：${taxSummary}` : ''}）。`,
        run.runId
      );
      if (byTax[FAILURE_TAXONOMY.WEB_NETWORK_FAILURE]) {
        push(FAILURE_TAXONOMY.WEB_NETWORK_FAILURE, 'HIGH', `联网取数/检索工具失败 ${byTax[FAILURE_TAXONOMY.WEB_NETWORK_FAILURE]} 次。`, run.runId);
      }
      if (byTax[FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE]) {
        push(FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE, 'HIGH', `Shell/测试命令执行失败 ${byTax[FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE]} 次。`, run.runId);
      }
      if (byTax[FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED]) {
        push(FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED, 'MEDIUM', `策略/审批拦截 ${byTax[FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED]} 次（属受控拦截，需与代码故障区分）。`, run.runId);
      }
      if (byTax[FAILURE_TAXONOMY.LEASE_OR_SANDBOX_BLOCKED]) {
        push(FAILURE_TAXONOMY.LEASE_OR_SANDBOX_BLOCKED, 'HIGH', `租约/安全边界拦截 ${byTax[FAILURE_TAXONOMY.LEASE_OR_SANDBOX_BLOCKED]} 次。`, run.runId);
      }
      if (byTax[FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR]) {
        push(FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR, 'MEDIUM', `工具参数/契约校验失败 ${byTax[FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR]} 次。`, run.runId);
      }
      if (byTax[FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR]) {
        push(FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR, 'MEDIUM', `工具输出超限或返回契约失败 ${byTax[FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR]} 次（命令已执行但输出超出预算或格式失配）。`, run.runId);
      }
      if (byTax[FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION]) {
        push(FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION, 'HIGH', `工具运行时异常 ${byTax[FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION]} 次。`, run.runId);
      }
    }
    if ((run.subagentFailures ?? []).length > 0) {
      push('SUBAGENT_FAILURE', 'MEDIUM', `存在 ${run.subagentFailures.length} 次子Agent失败。`, run.runId);
    }
  }

  const revokedLeases = executionRecords.filter((rec) => rec.recordType === 'LEASE' && rec.state === 'REVOKED');
  if (revokedLeases.length > 0) {
    push('LEASE_REVOKED', 'MEDIUM', `执行状态库中存在 ${revokedLeases.length} 条已撤销租约（常见原因：进程中断或作用域越界）。`);
  }
  const errorHostLogs = (hostLogs?.entries ?? []).filter((entry) => entry.level === 'ERROR' || entry.level === 'FATAL');
  if (errorHostLogs.length > 0) {
    push('HOST_LOG_ERRORS', 'MEDIUM', `桌面端/运行时宿主日志中命中 ${errorHostLogs.length} 条 ERROR/FATAL 记录。`);
  }

  const webDiag = analyzeWebNetworkFailures(failureEvents);
  if (webDiag?.multiHostFailureSuspected) {
    push(
      'WEB_MULTI_HOST_FAILURE_PATTERN',
      'MEDIUM',
      webDiag.allChallengeFailures
        ? `本次任务涉及 ${webDiag.distinctHostCount} 个不同外部域名返回 HTTP 403 反爬验证页（${(webDiag.distinctHosts ?? []).slice(0, 4).join(', ')}；超时 0 次），属第三方站点 WAF 共性拦截（若本机使用数据中心代理/VPN 出口会显著放大拦截概率），非 DNS/TLS 或超时缺陷。`
        : `本次任务涉及 ${webDiag.distinctHostCount} 个不同外部域名联网失败（${(webDiag.distinctHosts ?? []).slice(0, 4).join(', ')}；超时 ${webDiag.timedOutCount} 次），需同时核查本机代理/DNS/TLS/默认超时阈值等共性环境因素，避免仅归咎于单一远端站点。`
    );
  }
  if (webDiag?.observabilityGapSuspected) {
    push(
      'WEB_FAILURE_OBSERVABILITY_GAP',
      'MEDIUM',
      `有 ${webDiag.missingUnderlyingCauseCount}/${webDiag.totalWebFailures} 次联网失败缺少明确底层错误码/HTTP状态/超时标记，归因时需标注工具层可观测性缺口，不宜直接断定 100% 属远端站点故障。`
    );
  }
  if ((webDiag?.repeatedTargets?.length ?? 0) > 0 && webDiag.circuitBrokenCount === 0) {
    const topTarget = webDiag.repeatedTargets[0];
    push(
      'WEB_REPEATED_TARGET_RETRY',
      'MEDIUM',
      `同一目标（如 ${topTarget.target}，失败 ${topTarget.count} 次）被重复抓取且未触发熔断降级，需同时评估联网工具熔断与失败反馈指引清晰度。`
    );
  }

  const patchDiag = analyzePatchAndSchemaFailures(failureEvents, runs);
  if (patchDiag.patchFailureCount > 0) {
    const severity = patchDiag.patchFailureCount >= 2 ? 'HIGH' : 'MEDIUM';
    const fileNote = patchDiag.repeatedPatchFiles.length > 0
      ? `，重复失配文件：${patchDiag.repeatedPatchFiles.slice(0, 2).map((item) => item.file).join(', ')}`
      : '';
    push(
      'PATCH_MISMATCH_LOOP',
      severity,
      `检测到 ${patchDiag.patchFailureCount} 次文件补丁上下文失配${fileNote}。`
    );
  }

  const loopDiag = analyzePathAnomaliesAndLoops(runs, failureEvents);
  if (loopDiag.repeatedIdenticalFailures.length > 0) {
    const topLoop = loopDiag.repeatedIdenticalFailures[0];
    push(
      'REPEATED_IDENTICAL_FAILURE_LOOP',
      'HIGH',
      `同一工具与目标（${topLoop.tool} / ${topLoop.target || topLoop.errorCode || 'unknown'}）重复硬失败 ${topLoop.count} 次且未收敛。`
    );
  }
  if (loopDiag.highTurnRuns.length > 0) {
    push(
      'HIGH_TURN_PATH_ANOMALY',
      'MEDIUM',
      `检测到 ${loopDiag.highTurnRuns.length} 次高轮次路径异常（最高事件 ${loopDiag.maxEventCount}，模型调用 ${loopDiag.maxModelCalls} 次）。`,
      loopDiag.highTurnRuns[0]?.runId
    );
  }
  if (loopDiag.contextOverflowDetected || loopDiag.visionMismatchDetected) {
    const kinds = [
      loopDiag.contextOverflowDetected ? '上下文超限' : '',
      loopDiag.visionMismatchDetected ? '视觉/多模态能力失配' : ''
    ].filter(Boolean).join(' / ');
    push(
      'CONTEXT_OR_VISION_CAPABILITY_MISMATCH',
      'MEDIUM',
      `检测到模型能力边界异常：${kinds}。`
    );
  }

  return signals;
};

const PATCH_ERROR_CODE_RE = /^(?:PATCH_CONTEXT_MISMATCH|PATCH_TARGET_NOT_FOUND|OLD_TEXT_NOT_UNIQUE|EXCERPT_NOT_FOUND|EXCERPT_AMBIGUOUS|PATCH_MATCH_COUNT)$/iu;
const PATCH_ERROR_TEXT_RE = /(?:patch\s+mismatch|PATCH_CONTEXT_MISMATCH|PATCH_TARGET_NOT_FOUND|OLD_TEXT_NOT_UNIQUE|EXCERPT_NOT_FOUND|EXCERPT_AMBIGUOUS|PATCH_MATCH_COUNT)/iu;
const SCHEMA_ARG_ERROR_TEXT_RE = /(?:INVALID_JSON|TOOL_CALL_ARGUMENTS|TOOL_INVALID_INPUT|SCHEMA_)/iu;
const CONTEXT_OVERFLOW_RE = /(?:context_length|maximum\s+context|token\s+limit|too\s+many\s+tokens)/iu;
const VISION_MISMATCH_RE = /(?:vision.*unsupported|multimodal|image.*not\s+supported|does\s+not\s+support\s+images)/iu;
const GIT_DELIVERY_SIGNAL_CODES = Object.freeze([
  'GIT_PUSH_UNVERIFIED',
  'GIT_PUSH_AUTH_REQUIRED',
  'GIT_PUSH_FAILED',
  'GIT_COMMIT_FAILED'
]);

const normalizePatchTargetFile = (evt) => {
  const raw = evt?.sanitizedArgs?.path || evt?.sanitizedArgs?.filePath || evt?.path || '';
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return raw.trim().replaceAll('\\', '/').slice(0, 120);
};

const WINDOWS_PYTHON_ENCODING_RE = /(?:UnicodeEncodeError[^'\r\n]*['"](?:gbk|cp936)['"]|['"](?:gbk|cp936)['"]\s+codec\s+can't\s+encode|illegal\s+multibyte\s+sequence)/iu;
const JSON_PARSE_ERROR_RE = /^(?:INVALID_JSON|TOOL_CALL_ARGUMENTS_.*|JSON_PARSE_ERROR)$/iu;
const SCHEMA_CONTRACT_ERROR_RE = /(?:is not allowed|is required|does not satisfy (?:anyOf|oneOf|allOf)|must be |is longer than|is shorter than|is not an allowed value|TOOL_INVALID_INPUT|PRESENTATION_(?:PATCH|SPEC)_INVALID|DRAMA_(?:PATCH|SPEC)_INVALID|DIAGRAM_(?:PATCH|SPEC)_INVALID)/iu;

const inspectWorkspaceSchemaContractFacts = (rejectedPaths, affectedTools, workspaceCwd) => {
  if (typeof workspaceCwd !== 'string' || !workspaceCwd.trim()) return undefined;
  const root = workspaceCwd.trim();
  const safeRead = (relPath) => {
    try {
      const fullPath = join(root, relPath);
      if (!existsSync(fullPath)) return null;
      const st = statSync(fullPath);
      if (!st.isFile() || st.size > MAX_PRE_SLICED_SOURCE_BYTES) return null;
      return readFileSync(fullPath, 'utf8');
    } catch {
      return null;
    }
  };
  const taskRunnerText = safeRead('runtime/src/plugins/task-runner.mjs');
  const modelFacingGuidanceAlreadyInTaskRunner = Boolean(
    taskRunnerText && taskRunnerText.includes('buildToolInputSchemaGuidance') && taskRunnerText.includes("nextAction: 'FIX_ARGS'")
  );
  const promptSchemaExposureActive = Boolean(
    taskRunnerText && /parameters:\s*tool\.promptSchema\s*\?\?\s*tool\.inputSchema/u.test(taskRunnerText)
  );

  const toolsWithCondensedPromptSchema = [];
  const schemaBuilderAliasDrifts = [];
  const promptSchemaCrossToolConflicts = [];
  let sharedBuildAndPatchSlideSchema;

  const seenTools = new Set();
  const seenDrifts = new Set();
  const seenConflicts = new Set();
  const fileCache = new Map();
  const loadText = (relPath) => {
    if (fileCache.has(relPath)) return fileCache.get(relPath);
    const val = safeRead(relPath);
    fileCache.set(relPath, val);
    return val;
  };

  for (const entry of affectedTools ?? []) {
    const tool = String(entry?.tool ?? '').trim();
    if (!tool || seenTools.has(tool) || !tool.includes('.')) continue;
    seenTools.add(tool);
    const ns = tool.split('.')[0];
    const toolsFile = `runtime/src/${ns}-tools.mjs`;
    const toolsText = loadText(toolsFile);
    if (!toolsText) continue;
    const toolLines = toolsText.split(/\r?\n/u);
    const regIdx = toolLines.findIndex((line) => new RegExp(`name:\\s*['"]${escapeRegExp(tool)}['"]`, 'u').test(line));
    if (regIdx >= 0) {
      const endScan = Math.min(toolLines.length, regIdx + 60);
      for (let i = regIdx + 1; i < endScan; i += 1) {
        if (/registry\.register\(/u.test(toolLines[i])) break;
        if (/\bpromptSchema\s*:/u.test(toolLines[i])) {
          toolsWithCondensedPromptSchema.push(tool);
          break;
        }
      }
    }
    if (tool === 'presentation.patch' && toolsText.includes('slidePatchFieldsSchema') && toolsText.includes('...slideSchema.properties')) {
      sharedBuildAndPatchSlideSchema = true;
    }
  }

  for (const item of rejectedPaths ?? []) {
    const tool = String(item?.tool ?? '').trim();
    const rejectedKey = item?.rejectedKey;
    if (!tool.includes('.') || !rejectedKey) continue;
    const ns = tool.split('.')[0];
    const builderFile = `runtime/src/${ns}-builder.mjs`;
    const builderText = loadText(builderFile);
    if (builderText && item.constraintKind === 'ADDITIONAL_PROPERTY') {
      const keyEsc = escapeRegExp(rejectedKey);
      const aliasRe = new RegExp(`(?:\\?\\?\\s*[A-Za-z_$][\\w$]*\\.${keyEsc}\\b|\\.${keyEsc}\\s*\\?\\?|[A-Za-z_$][\\w$]*\\.${keyEsc}\\s*\\)\\s*\\?)`, 'u');
      const builderLines = builderText.split(/\r?\n/u);
      for (let i = 0; i < builderLines.length; i += 1) {
        if (!aliasRe.test(builderLines[i])) continue;
        const keySig = `${builderFile}:${item.parentKey || ''}:${rejectedKey}`;
        if (seenDrifts.has(keySig)) break;
        seenDrifts.add(keySig);
        schemaBuilderAliasDrifts.push({
          file: builderFile,
          line: i + 1,
          tool,
          ...(item.parentKey ? { parentKey: item.parentKey } : {}),
          rejectedKey,
          excerpt: builderLines[i].trim().slice(0, 140)
        });
        break;
      }
    }
    const toolsFile = `runtime/src/${ns}-tools.mjs`;
    const toolsText = loadText(toolsFile);
    if (toolsText && item.constraintKind === 'ADDITIONAL_PROPERTY') {
      const toolLines = toolsText.split(/\r?\n/u);
      const promptStart = toolLines.findIndex((line) => /[A-Za-z0-9_]PromptSchema\s*=/u.test(line));
      if (promptStart >= 0 && !toolsWithCondensedPromptSchema.includes(tool)) {
        const keyRe = new RegExp(`^\\s*${escapeRegExp(rejectedKey)}\\s*:\\s*\\{`, 'u');
        const scanEnd = Math.min(toolLines.length, promptStart + 180);
        for (let i = promptStart; i < scanEnd; i += 1) {
          if (keyRe.test(toolLines[i])) {
            const sig = `${toolsFile}:${tool}:${rejectedKey}`;
            if (!seenConflicts.has(sig)) {
              seenConflicts.add(sig);
              promptSchemaCrossToolConflicts.push({
                file: toolsFile,
                line: i + 1,
                tool,
                rejectedKey,
                excerpt: toolLines[i].trim().slice(0, 120)
              });
            }
            break;
          }
        }
      }
    }
  }

  return {
    modelFacingGuidanceAlreadyInTaskRunner,
    promptSchemaExposureActive,
    ...(toolsWithCondensedPromptSchema.length > 0 ? { toolsWithCondensedPromptSchema } : {}),
    ...(sharedBuildAndPatchSlideSchema !== undefined ? { sharedBuildAndPatchSlideSchema } : {}),
    ...(schemaBuilderAliasDrifts.length > 0 ? { schemaBuilderAliasDrifts: schemaBuilderAliasDrifts.slice(0, 8) } : {}),
    ...(promptSchemaCrossToolConflicts.length > 0 ? { promptSchemaCrossToolConflicts: promptSchemaCrossToolConflicts.slice(0, 6) } : {})
  };
};

export function analyzeShellEnvironmentFailures(failureEvents = [], runs = [], options = {}) {
  const safeEvents = Array.isArray(failureEvents) ? failureEvents : [];
  const safeRuns = Array.isArray(runs) ? runs : [];
  const isWin = isWindowsPlatformContext(options);
  let shellFailureCount = 0;
  let windowsPythonEncodingFailureCount = 0;
  const seenRunProc = new Set();

  for (const evt of safeEvents) {
    if (evt?.taxonomy === FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE) {
      shellFailureCount += 1;
      const text = `${evt?.errorMessage ?? ''} ${evt?.failureSummary ?? ''} ${evt?.message ?? ''}`;
      if (WINDOWS_PYTHON_ENCODING_RE.test(text)) {
        windowsPythonEncodingFailureCount += 1;
      }
    }
  }
  for (const run of safeRuns) {
    for (const proc of Array.isArray(run?.processLogs) ? run.processLogs : []) {
      const text = `${proc?.stderrTail ?? ''}\n${proc?.stdoutTail ?? ''}`;
      if (!WINDOWS_PYTHON_ENCODING_RE.test(text)) continue;
      const key = `${run?.runId ?? ''}:${proc?.outputDigest ?? ''}`;
      if (seenRunProc.has(key)) continue;
      seenRunProc.add(key);
      if (windowsPythonEncodingFailureCount === 0) windowsPythonEncodingFailureCount += 1;
    }
  }
  if (shellFailureCount === 0 && windowsPythonEncodingFailureCount === 0) return undefined;
  return {
    shellFailureCount,
    windowsPythonEncodingFailureCount,
    isWindowsExecutor: isWin,
    activeExecutorModule: isWin ? 'runtime/src/restricted-windows-executor.mjs' : 'runtime/src/platform/executor.mjs',
    activeEnvFunction: isWin ? 'safeEnvironment' : 'executionEnv'
  };
}

export function analyzePatchAndSchemaFailures(failureEvents = [], runs = [], options = {}) {
  const safeEvents = Array.isArray(failureEvents) ? failureEvents : [];
  const safeRuns = Array.isArray(runs) ? runs : [];
  let patchFailureCount = 0;
  let schemaArgFailureCount = 0;
  let jsonParseFailureCount = 0;
  let schemaContractFailureCount = 0;
  let outputContractFailureCount = 0;
  const patchFileCounts = new Map();
  const schemaToolCounts = new Map();
  const outputToolCounts = new Map();
  const rejectedSchemaPaths = [];
  const seenRejected = new Set();

  const inspect = (evt) => {
    const tool = String(evt?.tool ?? '').trim();
    const errorCode = String(evt?.errorCode ?? '').trim();
    const msg = `${errorCode} ${String(evt?.errorMessage ?? evt?.failureSummary ?? evt?.message ?? '')}`;
    const isPatch = tool === 'file.patch' || PATCH_ERROR_CODE_RE.test(errorCode) || PATCH_ERROR_TEXT_RE.test(msg);
    if (isPatch) {
      patchFailureCount += 1;
      const file = normalizePatchTargetFile(evt);
      if (file) patchFileCounts.set(file, (patchFileCounts.get(file) ?? 0) + 1);
    }
    const isOutputContract = evt?.taxonomy === FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR
      || OUTPUT_CONTRACT_CODE_RE.test(errorCode);
    if (isOutputContract) {
      outputContractFailureCount += 1;
      const key = tool || 'unknown';
      outputToolCounts.set(key, (outputToolCounts.get(key) ?? 0) + 1);
      return;
    }
    const isSchemaArg = evt?.taxonomy === FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR
      || SCHEMA_ARG_ERROR_TEXT_RE.test(errorCode)
      || (errorCode && /^INVALID_JSON/iu.test(errorCode));
    if (isSchemaArg) {
      schemaArgFailureCount += 1;
      const key = tool || 'unknown';
      schemaToolCounts.set(key, (schemaToolCounts.get(key) ?? 0) + 1);
      if (JSON_PARSE_ERROR_RE.test(errorCode) || /\bINVALID_JSON\b/iu.test(msg)) {
        jsonParseFailureCount += 1;
      } else if (SCHEMA_CONTRACT_ERROR_RE.test(msg)) {
        schemaContractFailureCount += 1;
      }
      const parsed = parseRejectedSchemaEvent(evt);
      if (parsed) {
        const sig = `${parsed.tool}|${parsed.path}|${parsed.constraintKind}`;
        if (!seenRejected.has(sig) && rejectedSchemaPaths.length < 8) {
          seenRejected.add(sig);
          rejectedSchemaPaths.push({
            tool: parsed.tool,
            path: parsed.path,
            ...(parsed.parentKey ? { parentKey: parsed.parentKey } : {}),
            ...(parsed.rejectedKey ? { rejectedKey: parsed.rejectedKey } : {}),
            constraintKind: parsed.constraintKind
          });
        }
      }
    }
  };

  for (const evt of safeEvents) inspect(evt);
  if (safeEvents.length === 0 && safeRuns.length > 0) {
    for (const run of safeRuns) {
      for (const item of [...(run?.actionFailures ?? []), ...(run?.otherToolFailures ?? [])]) {
        if (!item?.expectedMiss) inspect(item);
      }
    }
  }

  const repeatedPatchFiles = [...patchFileCounts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([file, count]) => ({ file, count }));

  const affectedTools = [...schemaToolCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([tool, count]) => ({ tool, count }));

  const outputAffectedTools = [...outputToolCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([tool, count]) => ({ tool, count }));

  const staticFacts = schemaContractFailureCount > 0 && options?.workspaceCwd
    ? inspectWorkspaceSchemaContractFacts(rejectedSchemaPaths, affectedTools, options.workspaceCwd)
    : undefined;

  return {
    patchFailureCount,
    repeatedPatchFiles,
    schemaArgFailureCount,
    jsonParseFailureCount,
    schemaContractFailureCount,
    affectedTools,
    ...(rejectedSchemaPaths.length > 0 ? { rejectedSchemaPaths } : {}),
    ...(staticFacts ? staticFacts : {}),
    outputContractFailureCount,
    outputAffectedTools
  };
}

const normalizeLoopFailureTarget = (evt) => {
  const args = evt?.sanitizedArgs ?? {};
  if (typeof args.url === 'string' && args.url.trim()) return normalizeWebFailureTarget(evt) || '';
  if (typeof args.path === 'string' && args.path.trim()) return args.path.trim().replaceAll('\\', '/').toLowerCase().slice(0, 120);
  if (typeof args.filePath === 'string' && args.filePath.trim()) return args.filePath.trim().replaceAll('\\', '/').toLowerCase().slice(0, 120);
  const cmd = typeof args.command === 'string' ? args.command.trim() : (typeof evt?.command === 'string' ? evt.command.trim() : '');
  const cmdArgs = Array.isArray(args.args)
    ? args.args.slice(0, 3).map((part) => String(part ?? '').trim()).filter(Boolean)
    : (Array.isArray(evt?.args) ? evt.args.slice(0, 3).map((part) => String(part ?? '').trim()).filter(Boolean) : []);
  if (cmd) return [cmd, ...cmdArgs].join(' ').toLowerCase().slice(0, 140);
  return '';
};

export function analyzePathAnomaliesAndLoops(runs = [], failureEvents = []) {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const safeEvents = Array.isArray(failureEvents) ? failureEvents : [];
  const identicalCounts = new Map();

  for (const evt of safeEvents) {
    if (!evt || evt.taxonomy === FAILURE_TAXONOMY.WEB_NETWORK_FAILURE) continue;
    const tool = String(evt.tool ?? 'unknown').trim().toLowerCase();
    const target = normalizeLoopFailureTarget(evt);
    const errorCode = String(evt.errorCode ?? evt.decisionReason ?? 'UNKNOWN').trim().toUpperCase();
    const key = `${tool}|${target}|${errorCode}`;
    const prev = identicalCounts.get(key) ?? { tool, target, errorCode, count: 0 };
    prev.count += 1;
    identicalCounts.set(key, prev);
  }

  const repeatedIdenticalFailures = [...identicalCounts.values()]
    .filter((entry) => entry.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const highTurnRuns = [];
  let maxEventCount = 0;
  let maxModelCalls = 0;
  let contextOverflowDetected = false;
  let visionMismatchDetected = false;

  for (const run of safeRuns) {
    const eventCount = Number(run?.eventCount ?? 0);
    const modelCalls = Number(run?.modelUsage?.calls ?? 0);
    const toolRounds = Number(run?.continuation?.toolRounds ?? 0);
    if (eventCount > maxEventCount) maxEventCount = eventCount;
    if (modelCalls > maxModelCalls) maxModelCalls = modelCalls;
    if (eventCount >= 40 || modelCalls >= 8 || toolRounds >= 10) {
      highTurnRuns.push({
        runId: run.runId,
        eventCount,
        modelCalls,
        toolRounds
      });
    }
    const tfText = `${run?.taskFailed?.code ?? ''} ${run?.taskFailed?.message ?? ''} ${run?.taskFailed?.summary ?? ''}`;
    if (CONTEXT_OVERFLOW_RE.test(tfText)) contextOverflowDetected = true;
    if (VISION_MISMATCH_RE.test(tfText)) visionMismatchDetected = true;
  }

  for (const evt of safeEvents) {
    const text = `${evt?.errorCode ?? ''} ${evt?.errorMessage ?? ''}`;
    if (CONTEXT_OVERFLOW_RE.test(text)) contextOverflowDetected = true;
    if (VISION_MISMATCH_RE.test(text)) visionMismatchDetected = true;
  }

  return {
    repeatedIdenticalFailures,
    highTurnRuns,
    maxEventCount,
    maxModelCalls,
    contextOverflowDetected,
    visionMismatchDetected
  };
}

const RSI_DIMENSION_LABELS = Object.freeze({
  HARNESS_GUARD: 'Harness 护栏/容错',
  PROMPT_WORKFLOW: 'Prompt / Workflow',
  TOOL_CONTRACT: '工具契约',
  VERIFIER_EVAL: '验证门禁 / 回归用例',
  MEMORY_SKILL: 'Skill / Memory 沉淀',
  OFFLOOP_CANDIDATE: 'Offloop 候选方向'
});

const RSI_PRIORITY_RANK = Object.freeze({ HIGH: 0, MEDIUM: 1, LOW: 2 });
const SKILL_ID_VALID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
const GENERIC_SKILL_MATCH_TOKENS = new Set([
  'dda', 'rsi', 'runtime', 'src', 'mjs', 'test', 'skill', 'memory',
  'prompt', 'workflow', 'tool', 'guard', 'harness', 'error', 'failed',
  '改进', '建议', '单测', '回归', '系统', '任务', '工具', '验证', '护栏', '契约', '补齐', '强化'
]);

const slugifyRsiSkillId = (rawId) => {
  const cleaned = String(rawId ?? 'rsi-lesson')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[-_]+|[-_]+$/gu, '')
    .replace(/-{2,}/gu, '-')
    .slice(0, 64);
  if (SKILL_ID_VALID_RE.test(cleaned)) return cleaned;
  return `rsi-${cleaned || 'lesson'}`.replace(/[^a-z0-9_-]+/gu, '-').slice(0, 64);
};

const extractRsiMatchKeywords = (text) => {
  const lower = String(text ?? '').toLowerCase();
  const tokens = new Set();
  for (const token of lower.match(/[a-z][a-z0-9_.-]{2,}/gu) ?? []) {
    if (!GENERIC_SKILL_MATCH_TOKENS.has(token)) tokens.add(token);
  }
  for (const chunk of lower.match(/[\p{Script=Han}]{2,}/gu) ?? []) {
    if (chunk.length <= 4 && !GENERIC_SKILL_MATCH_TOKENS.has(chunk)) tokens.add(chunk);
    for (let i = 0; i <= chunk.length - 2; i += 1) {
      const bi = chunk.slice(i, i + 2);
      if (!GENERIC_SKILL_MATCH_TOKENS.has(bi)) tokens.add(bi);
    }
  }
  return tokens;
};

export function matchExistingSkillsForRsi(item = {}, existingSkills = []) {
  const skills = Array.isArray(existingSkills) ? existingSkills : [];
  if (!item || skills.length === 0) return undefined;
  const targetSkillId = slugifyRsiSkillId(item.id || item.signatureKey || '');
  const candidateTokens = extractRsiMatchKeywords([
    item.signatureKey,
    item.title,
    item.sourceSignalCode,
    ...(Array.isArray(item.matchTerms) ? item.matchTerms : [])
  ].filter(Boolean).join(' '));

  let best;
  let bestScore = 0;
  for (const skill of skills) {
    if (!skill || typeof skill !== 'object') continue;
    const skillId = typeof skill.id === 'string' ? skill.id.trim().toLowerCase() : '';
    const skillName = typeof skill.name === 'string' && skill.name.trim() ? skill.name.trim() : skillId;
    if (!skillId) continue;
    if (skillId === targetSkillId || (typeof item.id === 'string' && skillId === item.id.trim().toLowerCase())) {
      return {
        id: skillId,
        name: skillName,
        enabled: skill.enabled !== false,
        source: typeof skill.source === 'string' && skill.source ? skill.source : 'user'
      };
    }
    const skillTokens = extractRsiMatchKeywords([
      skillId,
      skillName,
      skill.description,
      ...(Array.isArray(skill.matches) ? skill.matches : [])
    ].filter(Boolean).join(' '));
    let overlap = 0;
    for (const token of candidateTokens) {
      if (skillTokens.has(token)) overlap += 1;
    }
    if (overlap >= 2 && overlap > bestScore) {
      bestScore = overlap;
      best = {
        id: skillId,
        name: skillName,
        enabled: skill.enabled !== false,
        source: typeof skill.source === 'string' && skill.source ? skill.source : 'user'
      };
    }
  }
  return best;
}

const buildRsiSkillMatchTerms = (item) => {
  const candidates = [
    ...(Array.isArray(item.matchTerms) ? item.matchTerms : []),
    item.sourceSignalCode,
    item.signatureKey,
    item.dimensionLabel,
    item.title
  ];
  const out = [];
  const seen = new Set();
  for (const raw of candidates) {
    const clean = String(raw ?? '')
      .replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 80);
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 8) break;
  }
  if (out.length === 0) out.push('rsi-guard');
  return out;
};

export function buildRsiLandingDraft(item = {}, context = {}, redactor = createDiagnosticRedactor()) {
  const cleanTitle = redactDiagnosticText(String(item.title ?? 'RSI 系统性改进'), redactor).slice(0, 120);
  const cleanSuggestion = redactDiagnosticText(String(item.suggestion ?? ''), redactor).slice(0, 1200);
  const cleanSurface = redactDiagnosticText(String(item.targetSurface ?? 'runtime Harness / 工作流策略'), redactor).slice(0, 240);
  const cleanProbe = redactDiagnosticText(String(item.verificationProbe ?? '补充针对该故障签名的回归单测并确认门禁拦截有效。'), redactor).slice(0, 400);
  const dimLabel = RSI_DIMENSION_LABELS[item.dimension] ?? item.dimensionLabel ?? item.dimension ?? 'RSI';
  const signatureKey = redactDiagnosticText(String(item.signatureKey ?? item.id ?? 'rsi:generic'), redactor).slice(0, 120);
  const skillId = slugifyRsiSkillId(item.id || signatureKey);
  const sourceSignal = item.sourceSignalCode ? redactDiagnosticText(String(item.sourceSignalCode), redactor) : '';
  const affectedCount = Number.isInteger(context.affectedThreadCount) && context.affectedThreadCount > 0
    ? context.affectedThreadCount
    : 1;

  const evolutionTaskPrompt = redactDiagnosticText([
    `请执行以下 DDA RSI（递归自我改进）系统性演进改造，并补充定向回归测试验证：`,
    '',
    `- 演进维度：${dimLabel}（优先级：${item.priority || 'MEDIUM'}）`,
    `- 问题签名：\`${signatureKey}\`${affectedCount > 1 ? `（跨 ${affectedCount} 个任务复发）` : ''}`,
    `- 演进标题：${cleanTitle}`,
    `- 目标改造面：${cleanSurface}`,
    `- 具体系统性改法：${cleanSuggestion}`,
    `- 最小验证探针：${cleanProbe}`,
    '',
    '要求：区分单点 Bug 修复与防复发机制演进，先只读核对当前源码避免重复建设已有护栏，改动保持最小闭环并运行对应定向测试。'
  ].join('\n'), redactor);

  const skillInstructions = redactDiagnosticText([
    `1. 触发症状与识别条件：${sourceSignal ? `当出现 \`${sourceSignal}\` 或 ` : ''}符合签名 \`${signatureKey}\`（${cleanTitle}）的故障/低效信号时启用本核验清单。`,
    `2. 根因约束与目标面：重点核查「${cleanSurface}」，避免把外部瞬态波动、旧版本落盘缺口或策略拦截误判为可代码修复缺陷。`,
    `3. 标准核验与修复动作：${cleanSuggestion}；完成后执行最小验证探针：${cleanProbe}`,
    `4. 反模式规避：严禁绕过审批/租约/硬闸或无变化重复重试同一失败动作；若涉及运行时代码修改须经人工评审与测试后合入。`
  ].join('\n'), redactor).slice(0, 4000);

  const memoryBase = `${dimLabel}防复发约束（${cleanTitle}）：${cleanSuggestion}`;
  const memoryStatement = redactDiagnosticText(memoryBase.replace(/\s+/gu, ' ').trim(), redactor).slice(0, 220);

  const offloopKind = item.dimension === 'OFFLOOP_CANDIDATE' ? 'CANDIDATE_DIRECTION' : 'EXPERIENCE';

  return redactDiagnosticValue({
    evolutionTaskPrompt,
    skillDraft: {
      skillId,
      name: `[RSI] ${cleanTitle}`.slice(0, 120),
      description: `${dimLabel}防复发演进草稿：${cleanSuggestion.slice(0, 320)}`.slice(0, 500),
      matches: buildRsiSkillMatchTerms(item),
      roles: ['planner', 'executor', 'critic'],
      instructions: skillInstructions,
      enabled: false
    },
    memoryProposal: {
      statement: memoryStatement,
      scope: 'workspace',
      confidence: 0.75,
      sensitivity: 'INTERNAL'
    },
    offloopCandidate: {
      kind: offloopKind,
      slug: item.id || skillId,
      signatureKey,
      summary: cleanSuggestion,
      verificationProbe: cleanProbe
    }
  }, redactor);
}

const LONG_ID_RE = /\b(?:thread|run|sess|diag|subagent)-[a-z0-9-]{8,}\b/giu;
const HAND_TYPE_MAX_CHARS = 49;
const HAND_TYPE_RSI_MAX_CHARS = 50;

const compactHandTypeLine = (text, maxChars = HAND_TYPE_MAX_CHARS) => {
  const clean = String(text ?? '')
    .replace(LONG_ID_RE, '')
    .replace(/\s+/gu, ' ')
    .replace(/\s*([，。；：、（）])\s*/gu, '$1')
    .trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const withoutTrailingParen = clean.replace(/\s*[（(][^）)]*[）)]\s*$/u, '').trim();
  if (withoutTrailingParen && withoutTrailingParen.length <= maxChars) return withoutTrailingParen;
  const prefix = clean.slice(0, maxChars);
  const clauseIdx = Math.max(
    prefix.lastIndexOf('；'),
    prefix.lastIndexOf(';'),
    prefix.lastIndexOf('，'),
    prefix.lastIndexOf(','),
    prefix.lastIndexOf('。')
  );
  if (clauseIdx >= Math.floor(maxChars * 0.55)) {
    const clause = clean.slice(0, clauseIdx).trim();
    if (clause) return clause;
  }
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
};

/**
 * Derive deterministic, rule-based RSI (Recursive Self-Improvement) suggestions
 * from local forensic signals so both the desktop preview card and offline/LLM
 * handoff reports distinguish one-off bug fixes from systemic Harness evolution.
 * Strictly read-only: recommendations require human review before adoption.
 */
export function deriveRsiSuggestions({
  runs = [],
  preliminarySignals = [],
  executionRecords = [],
  hostLogs,
  failureEvents = [],
  existingSkills = [],
  workspaceCwd,
  platform = process.platform,
  releaseChannel
} = {}, redactor = createDiagnosticRedactor()) {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const signals = Array.isArray(preliminarySignals) ? preliminarySignals : [];
  const signalCodes = new Set(signals.map((item) => item?.code).filter(Boolean));
  const failedRun = [...safeRuns].reverse().find((run) => run?.taskFailed) ?? safeRuns[safeRuns.length - 1];
  const tf = failedRun?.taskFailed;
  const hardActions = safeRuns.flatMap((run) => [
    ...(run?.actionFailures ?? []).filter((item) => !item?.expectedMiss),
    ...(run?.otherToolFailures ?? []).filter((item) => !item?.expectedMiss)
  ]);
  const classifiedFailures = Array.isArray(failureEvents) && failureEvents.length > 0
    ? failureEvents
    : hardActions.map((item) => ({ ...item, ...classifyFailureTaxonomy(item) }));
  const latestHardAction = hardActions[hardActions.length - 1];
  const hasShellCommandFailure = signalCodes.has(FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE)
    || classifiedFailures.some((item) => item.taxonomy === FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE);
  const hasWebNetworkFailure = signalCodes.has(FAILURE_TAXONOMY.WEB_NETWORK_FAILURE)
    || classifiedFailures.some((item) => item.taxonomy === FAILURE_TAXONOMY.WEB_NETWORK_FAILURE);
  const hasPolicyDenial = signalCodes.has(FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED)
    || classifiedFailures.some((item) => item.taxonomy === FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED);
  const shellHardActions = classifiedFailures.filter((item) => item.taxonomy === FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE);
  const webHardActions = classifiedFailures.filter((item) => item.taxonomy === FAILURE_TAXONOMY.WEB_NETWORK_FAILURE);
  const timedOutShellCommand = shellHardActions.some((item) => item?.timedOut === true)
    || safeRuns.some((run) => (run?.processLogs ?? []).some((proc) => proc?.timedOut === true));
  const hasContinuationSnapshot = signalCodes.has('CONTINUATION_FAILURE_SNAPSHOT')
    || safeRuns.some((run) => Boolean(run?.continuation?.failureCode));
  const patchDiag = analyzePatchAndSchemaFailures(classifiedFailures, safeRuns, { workspaceCwd });
  const shellEnvDiag = analyzeShellEnvironmentFailures(classifiedFailures, safeRuns, { platform, releaseChannel });
  const loopDiag = analyzePathAnomaliesAndLoops(safeRuns, classifiedFailures);
  const gitDeliveryCodes = GIT_DELIVERY_SIGNAL_CODES.filter((code) => signalCodes.has(code));

  const suggestions = [];
  const push = (item) => {
    if (!item?.id || suggestions.some((existing) => existing.id === item.id)) return;
    const signatureKey = item.signatureKey || `${String(item.dimension || 'rsi').toLowerCase()}:${item.id}`;
    const evidenceCount = Number.isInteger(item.evidenceCount) && item.evidenceCount > 0 ? item.evidenceCount : 1;
    const confidence = item.confidence || (item.priority === 'HIGH' ? 'HIGH' : item.priority === 'LOW' ? 'LOW' : 'MEDIUM');
    const alreadyCoveredBySkill = matchExistingSkillsForRsi({ ...item, signatureKey }, existingSkills);
    const coveredSuffix = alreadyCoveredBySkill?.enabled
      ? `（注：已有启用技能「${alreadyCoveredBySkill.name}」覆盖同类约束，建议优先复核现有规则而非重复新建）`
      : '';
    const enrichedSuggestion = `${item.suggestion}${coveredSuffix}`;
    const landingDraft = buildRsiLandingDraft({
      ...item,
      signatureKey,
      suggestion: enrichedSuggestion
    }, { affectedThreadCount: 1 }, redactor);
    suggestions.push(redactDiagnosticValue({
      id: item.id,
      signatureKey,
      dimension: item.dimension,
      dimensionLabel: RSI_DIMENSION_LABELS[item.dimension] ?? item.dimension,
      priority: item.priority,
      evidenceCount,
      confidence,
      title: item.title,
      suggestion: enrichedSuggestion,
      ...(item.shortNote ? { shortNote: compactHandTypeLine(item.shortNote, HAND_TYPE_RSI_MAX_CHARS) } : {}),
      targetSurface: item.targetSurface,
      verificationProbe: item.verificationProbe,
      ...(item.sourceSignalCode ? { sourceSignalCode: item.sourceSignalCode } : {}),
      ...(alreadyCoveredBySkill ? { alreadyCoveredBySkill } : {}),
      landingDraft
    }, redactor));
  };

  if (signalCodes.has('SCOPE_VIOLATION') || signalCodes.has('LEASE_REVOKED')) {
    push({
      id: 'rsi-scope-lease-guard',
      dimension: 'HARNESS_GUARD',
      priority: 'HIGH',
      title: '收紧作用域归一化与租约恢复护栏',
      suggestion: '区分真实越界拦截与路径大小写/工作树映射/进程退出造成的误报或孤儿租约，将本次边界条件固化为 PolicyLease 与 RuntimeSafetyMonitor 的防回归单测。',
      shortNote: '权限租约层：统一路径与工作树作用域归一化，区分越界与进程退出误报并补边界单测。',
      targetSurface: 'runtime 权限与作用域校验 / 租约生命周期',
      verificationProbe: '补充针对同类路径格式或工作树映射的只读/写入租约边界单测并验证 fail-closed 语义不变。',
      sourceSignalCode: signalCodes.has('SCOPE_VIOLATION') ? 'SCOPE_VIOLATION' : 'LEASE_REVOKED'
    });
    push({
      id: 'rsi-scope-workflow-boundary',
      dimension: 'PROMPT_WORKFLOW',
      priority: 'MEDIUM',
      title: '在工作流中前置声明工作区与受控工具边界',
      suggestion: '在对应角色工作流或工具说明中明确受保护路径、工作区根边界及受控查询工具，减少模型试探越界路径导致的无效重试。',
      shortNote: '工作流提示：前置声明受控查询工具与工作区边界，避免模型试探越界路径反复重试。',
      targetSurface: 'runtime/src/role-workflows.mjs / 工具说明契约',
      verificationProbe: '回放同类提示词，确认模型首轮选择受控只读工具且不再触发越界拦截。',
      sourceSignalCode: signalCodes.has('SCOPE_VIOLATION') ? 'SCOPE_VIOLATION' : 'LEASE_REVOKED'
    });
  }

  if (signalCodes.has('VERIFICATION_FAILED')) {
    const verificationFailureCodes = [...new Set(
      safeRuns.flatMap((run) => (run?.verifications ?? [])
        .filter((v) => !['PASS', 'PASSED', 'SUCCEEDED'].includes(String(v?.status ?? '').toUpperCase()))
        .flatMap((v) => (Array.isArray(v?.failureCodes) ? v.failureCodes : [])))
        .filter((c) => typeof c === 'string' && c.trim())
    )];
    const codeLabel = Array.isArray(tf?.failureCodes) && tf.failureCodes.length > 0
      ? tf.failureCodes.slice(0, 2).join('/')
      : (verificationFailureCodes.length > 0 ? verificationFailureCodes.slice(0, 2).join('/') : (tf?.code || 'VERIFICATION_FAILED'));
    push({
      id: 'rsi-verifier-regression-probe',
      dimension: 'VERIFIER_EVAL',
      priority: 'HIGH',
      title: '将本次验收失败沉淀为快速前置探针与回归用例',
      suggestion: `针对失败码 ${codeLabel} 提炼最小可复用验证探针（先跑定向单测/静态检查，再跑全量构建），并补入回归测试集以缩短「修复→复测」闭环。`,
      shortNote: `验收门禁：把${codeLabel}沉淀为前置定向探针与回归单测，先快检再全量构建。`,
      targetSurface: 'runtime 验证门禁 / 目标项目回归测试集',
      verificationProbe: '构造触发同类失败码的最小用例，确认门禁能在首轮精准报出结构化原因并拦截误报通过。',
      sourceSignalCode: 'VERIFICATION_FAILED'
    });
    push({
      id: 'rsi-verifier-memory-skill',
      dimension: 'MEMORY_SKILL',
      priority: 'MEDIUM',
      title: '沉淀项目构建/验收排错 Skill（需人工审核）',
      suggestion: '若本次失败源自项目特定的构建命令、依赖顺序或校验约束，将其提炼为项目级 Skill 或记忆候选，经人工审核启用后减少后续任务重复踩坑。',
      shortNote: '经验沉淀：提炼项目构建命令与验收约束为人工审核 Skill，减少后续任务重复踩坑。',
      targetSurface: '项目级 Skill / Memory 审核流',
      verificationProbe: '在同项目新会话验证启用后能直接命中正确构建与验收命令。',
      sourceSignalCode: 'VERIFICATION_FAILED'
    });
  }

  if (signalCodes.has('TOOL_OR_COMMAND_HARD_FAILURE')) {
    const nonOutputFailure = classifiedFailures
      .filter((item) => item?.taxonomy !== FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR)
      .at(-1);
    const primaryFailure = shellHardActions.at(-1) ?? nonOutputFailure ?? latestHardAction;
    const toolLabel = primaryFailure?.sanitizedArgs?.command || primaryFailure?.command || primaryFailure?.tool || '工具/命令';
    if (hasWebNetworkFailure) {
      const webDiag = analyzeWebNetworkFailures(classifiedFailures);
      const webToolLabel = webHardActions[webHardActions.length - 1]?.tool || 'web.fetch';
      if ((webDiag?.missingUnderlyingCauseCount ?? 0) > 0) {
        push({
          id: 'rsi-tool-contract-ergonomics',
          dimension: 'TOOL_CONTRACT',
          priority: 'HIGH',
          title: `加固「${webToolLabel}」结构化错误留痕与可行动反馈`,
          suggestion: `确保 ${webToolLabel} 失败时在轨迹与返回中完整透出 errorCode / httpStatus / timedOut / decisionReason 与下一步降级动作，区分策略拦截、超时与目标站不可达，避免模型盲目重复调用。`,
          shortNote: `工具契约：${webToolLabel}完整透出错误码/状态码/拒因，防盲目重试并补单测。`,
          targetSurface: 'runtime/src/tool-registry.mjs / runtime/src/web-lookup.mjs',
          verificationProbe: '构造 HTTP 403/超时/未过审 URL 单测，断言轨迹与返回均保留结构化错误码且无敏感泄漏。',
          sourceSignalCode: FAILURE_TAXONOMY.WEB_NETWORK_FAILURE
        });
      }
      if (webDiag?.allChallengeFailures) {
        push({
          id: 'rsi-web-challenge-domain-cooldown',
          dimension: 'HARNESS_GUARD',
          priority: 'HIGH',
          title: '扩展反爬校验（WEB_SOURCE_CHALLENGE）同域跨 URL 冷却与搜索摘要收束',
          suggestion: '当前源码已具备同 URL 负缓存与连续失败熔断，但未跨同域名其他路径共享反爬冷却；建议对返回 WEB_SOURCE_CHALLENGE 的站点按「同规范化域名+同错误类」共享冷却计数，并在多域名连续命中反爬时提示优先改用已有 web.search 摘要作答。',
          shortNote: '联网护栏：扩展403反爬同域跨URL冷却，多站拦截引导web.search摘要收束并补单测。',
          targetSurface: 'runtime/src/controlled-tools.mjs / runtime/src/web-lookup.mjs',
          verificationProbe: '构造同域不同路径与双域名 403 challenge 单测，断言触发同域冷却与聚合降级提示且不误杀其他域名。',
          sourceSignalCode: 'WEB_SOURCE_CHALLENGE'
        });
        push({
          id: 'rsi-web-outcome-regression-guard',
          dimension: 'VERIFIER_EVAL',
          priority: 'MEDIUM',
          title: '固化反爬/超时/不可达三类联网失败事件字段与换源恢复回归单测',
          suggestion: '在 runtime 测试集中固化 WEB_SOURCE_CHALLENGE / WEB_REQUEST_TIMEOUT / WEB_SOURCE_UNAVAILABLE 三类情形下 ActionFailed 与 ToolInvocationCompleted 结构化字段一致性及同 URL 负缓存命中断言，防止后续演进回退。',
          shortNote: '回归门禁：固化403反爬/超时/不可达事件字段与负缓存单测，防可观测性回退。',
          targetSurface: 'runtime/test/task-diagnostics.test.mjs / runtime/test/web-lookup-fallback.test.mjs',
          verificationProbe: '单测断言三类错误码、HTTP 状态与负缓存命中行为稳定且零敏感泄漏。',
          sourceSignalCode: FAILURE_TAXONOMY.WEB_NETWORK_FAILURE
        });
      } else if ((webDiag?.repeatedTargets?.length ?? 0) > 0 && (webDiag?.circuitBrokenCount ?? 0) === 0) {
        push({
          id: 'rsi-web-lookup-resilience',
          dimension: 'HARNESS_GUARD',
          priority: 'MEDIUM',
          title: '为联网取数增加同目标熔断与任务失败预算',
          suggestion: '按同规范化 URL（或同域名+同错误类）连续失败 ≥2 次触发局部熔断并引导改走 web.search 或降级说明，同时设置单任务联网失败总预算；禁止按工具名一刀切熔断误杀多源检索，重试策略由运行时受控执行而非暴露自由 retry 参数。',
          shortNote: '联网护栏：同URL连续失败≥2次熔断降级+总失败预算，避免误杀多源检索。',
          targetSurface: 'runtime/src/web-lookup.mjs / runtime/src/plugins/task-runner.mjs',
          verificationProbe: '注入同 URL 必然失败桩，断言第 3 次被熔断降级，同时不同 URL 的正常多源检索不受误杀。',
          sourceSignalCode: FAILURE_TAXONOMY.WEB_NETWORK_FAILURE
        });
      } else if (webHardActions.length >= 2 && webDiag?.multiHostFailureSuspected) {
        push({
          id: 'rsi-web-multihost-timeout-probe',
          dimension: 'HARNESS_GUARD',
          priority: 'MEDIUM',
          title: '优化多站共性超时分级阈值与代理连通性指引',
          suggestion: '多个不同域名均发生请求超时/失败且无同 URL 重复死循环，建议区分连接超时与读取超时阈值（支持慢站适度放宽）、在多域名共性超时反馈中提示核查本机代理/DNS 连通性并优先引导降级走 web.search。',
          shortNote: '联网护栏：优化连接/读取超时阈值，多站超时提示核查代理并引导降级web.search。',
          targetSurface: 'runtime/src/web-lookup.mjs / runtime/src/restricted-network-adapter.mjs',
          verificationProbe: '模拟多域名连接超时单测，验证返回代理/超时提示且自动降级 web.search 成功。',
          sourceSignalCode: 'WEB_MULTI_HOST_FAILURE_PATTERN'
        });
      } else if (webHardActions.length >= 2) {
        push({
          id: 'rsi-web-lookup-resilience',
          dimension: 'HARNESS_GUARD',
          priority: 'MEDIUM',
          title: '扩展联网取数同域+错误类冷却与任务失败预算',
          suggestion: '当前源码已实现同 URL 连续失败 ≥2 次熔断与任务级失败预算，建议进一步按「同域名+同错误类」共享冷却计数并引导改走 web.search 或降级说明；禁止按工具名一刀切熔断误杀多源检索，重试策略由运行时受控执行而非暴露自由 retry 参数。',
          shortNote: '联网护栏：扩展同域+错误类冷却与任务预算，避免误杀多源检索。',
          targetSurface: 'runtime/src/controlled-tools.mjs / runtime/src/web-lookup.mjs',
          verificationProbe: '注入同域不同 URL 失败桩，断言触发同域冷却且不同域名正常检索不受误杀。',
          sourceSignalCode: FAILURE_TAXONOMY.WEB_NETWORK_FAILURE
        });
      } else if (suggestions.length === 0) {
        push({
          id: 'rsi-web-outcome-regression-guard',
          dimension: 'VERIFIER_EVAL',
          priority: 'MEDIUM',
          title: '固化反爬/超时/不可达三类联网失败事件字段与换源恢复回归单测',
          suggestion: '在 runtime 测试集中固化 WEB_SOURCE_CHALLENGE / WEB_REQUEST_TIMEOUT / WEB_SOURCE_UNAVAILABLE 三类情形下 ActionFailed 与 ToolInvocationCompleted 结构化字段一致性及同 URL 负缓存命中断言，防止后续演进回退。',
          shortNote: '回归门禁：固化403反爬/超时/不可达事件字段与负缓存单测，防可观测性回退。',
          targetSurface: 'runtime/test/task-diagnostics.test.mjs / runtime/test/web-lookup-fallback.test.mjs',
          verificationProbe: '单测断言三类错误码、HTTP 状态与负缓存命中行为稳定且零敏感泄漏。',
          sourceSignalCode: FAILURE_TAXONOMY.WEB_NETWORK_FAILURE
        });
      }
    } else if (hasPolicyDenial && !hasShellCommandFailure) {
      push({
        id: 'rsi-policy-visibility-contract',
        dimension: 'TOOL_CONTRACT',
        priority: 'HIGH',
        title: `明确「${toolLabel}」受控拦截原因与放行指引`,
        suggestion: '在策略/审批拦截返回中清晰区分为受控拦截（如未过审 URL / 缺租约 / 模式限制），附带明确放行或降级路径，避免模型误将策略拦截当成瞬态故障反复重试。',
        shortNote: `受控拦截：${toolLabel}明确返回策略拒因与降级指引，避免误判瞬态故障重试。`,
        targetSurface: 'runtime/src/decision/engine.mjs / runtime/src/tool-registry.mjs',
        verificationProbe: '构造未过审目标/受限模式单测，验证返回明确策略拒因且不再重复触发同类拦截。',
        sourceSignalCode: FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED
      });
    } else if (shellEnvDiag?.windowsPythonEncodingFailureCount > 0) {
      push({
        id: 'rsi-windows-python-utf8-env',
        signatureKey: 'harness:windows-python-utf8-env',
        dimension: 'HARNESS_GUARD',
        priority: 'HIGH',
        evidenceCount: shellEnvDiag.windowsPythonEncodingFailureCount,
        title: 'Windows 子进程默认注入 PYTHONIOENCODING=utf-8 / PYTHONUTF8=1',
        suggestion: '检测到 Windows 控制台 GBK(cp936) 输出 Python Unicode 字符触发 UnicodeEncodeError；应在活跃 Windows 执行器 runtime/src/restricted-windows-executor.mjs 的 safeEnvironment 中为未显式覆盖的 Python 子进程默认注入 PYTHONIOENCODING=utf-8 与 PYTHONUTF8=1（参照 ocr-tools.mjs），而非仅修改 Linux-only 的 platform/executor.mjs。',
        shortNote: '执行护栏：win32子进程默认注入PYTHONUTF8=1防GBK编码崩溃。',
        targetSurface: 'runtime/src/restricted-windows-executor.mjs (safeEnvironment) / runtime/src/controlled-tools.mjs',
        verificationProbe: '在 zh-CN win32 运行 shell.execute(python -c "print(\'\\u2022\')")，断言 exitCode=0 且无 UnicodeEncodeError。',
        sourceSignalCode: FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE,
        matchTerms: ['UnicodeEncodeError', 'PYTHONUTF8', 'PYTHONIOENCODING', 'gbk']
      });
    } else {
      push({
        id: 'rsi-tool-contract-ergonomics',
        dimension: 'TOOL_CONTRACT',
        priority: 'HIGH',
        title: `加固「${toolLabel}」参数容错与结构化错误反馈`,
        suggestion: '为失败工具/命令补充更清晰的参数 schema 约束、环境缺失与命令误用区分以及可行动的错误摘要，帮助模型首轮自纠而非陷入重复硬失败。',
        shortNote: `工具契约：强化${toolLabel}参数校验与结构化报错，区分缺环境与误调用并补单测。`,
        targetSurface: 'runtime 工具契约与错误诊断层',
        verificationProbe: '使用本次失败参数/退出码构造单测，验证工具返回结构化错误码与修复提示且不泄漏敏感信息。',
        sourceSignalCode: hasShellCommandFailure ? FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE : 'TOOL_OR_COMMAND_HARD_FAILURE'
      });
    }
    if (hasShellCommandFailure && (timedOutShellCommand || shellHardActions.length >= 2)) {
      push({
        id: 'rsi-command-budget-memory',
        dimension: 'MEMORY_SKILL',
        priority: 'MEDIUM',
        title: timedOutShellCommand ? '沉淀长耗时命令超时预算经验' : '沉淀高频命令前置探测经验',
        suggestion: timedOutShellCommand
          ? '将实测超时命令的合理 timeoutMs 预算与产物复核步骤沉淀为可审核经验/Skill，避免后续任务因默认超时反复中断。'
          : '该任务出现多次 Shell 命令硬失败，建议将环境依赖探测与正确命令序列整理为项目 Skill/经验（经人工审核后生效）。',
        shortNote: timedOutShellCommand
          ? '经验沉淀：记录长耗时命令超时预算与产物复核步骤，避免默认超时反复中断。'
          : '经验沉淀：固化高频命令的前置依赖探测与正确序列为 Skill，降低硬失败。',
        targetSurface: 'experience-extractor / 项目 Skill 与记忆',
        verificationProbe: '复跑同类命令确认先探测依赖或携带合理超时预算，硬失败次数下降。',
        sourceSignalCode: FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE
      });
    }
  }

  if (signalCodes.has('MODEL_OR_TRANSPORT_FAILURE')) {
    const httpLabel = tf?.httpStatus ? `HTTP ${tf.httpStatus}` : (tf?.code || '模型传输异常');
    push({
      id: 'rsi-transport-resilience',
      dimension: 'HARNESS_GUARD',
      priority: 'HIGH',
      title: '强化模型限流/断流退避与断点续跑韧性',
      suggestion: `虽属外部/模型服务波动（${httpLabel}），但 DDA Harness 可从系统层面强化退避重试、跨会话冷却、备选路由提示与轻量断点续跑，降低长任务中断成本。`,
      shortNote: `传输容错：强化${httpLabel}退避冷却、备选路由提示与断点续跑，补模拟断流单测。`,
      targetSurface: 'runtime 模型传输重试 / 路由降级 / 续跑快照',
      verificationProbe: '使用模拟 429/断流测试验证退避冷却、错误透出与断点续跑恢复符合预期。',
      sourceSignalCode: 'MODEL_OR_TRANSPORT_FAILURE'
    });
    push({
      id: 'rsi-transport-offloop-signal',
      dimension: 'OFFLOOP_CANDIDATE',
      priority: 'MEDIUM',
      title: '沉淀路由健康度样本供离线评估',
      suggestion: '将本次模型/通道故障签名纳入离线复盘与路由策略评估样本（offloop EXPERIENCE / 候选评估输入，人工审核后生效），避免持续向高限流风险通道派发重任务。',
      shortNote: '离线评估：将限流故障签名沉淀为 offloop 路由健康样本，经人工审核降权高风险通道。',
      targetSurface: 'offloop 教训库 / 路由健康评估',
      verificationProbe: '在离线回放中核对限流通道降权与错误分类准确，不触发自动改写线上策略。',
      sourceSignalCode: 'MODEL_OR_TRANSPORT_FAILURE'
    });
  }

  if (signalCodes.has('SUBAGENT_FAILURE')) {
    push({
      id: 'rsi-subagent-orchestration',
      dimension: 'PROMPT_WORKFLOW',
      priority: 'HIGH',
      title: '收敛子Agent 委派粒度与失败降级编排',
      suggestion: '缩小单次子Agent 目标与工具轮次预算，固化结构化返回契约与超时降级兜底，防止子Agent 失败级联放大为主任务失败。',
      shortNote: '子Agent编排：收紧委派粒度与轮次预算，固化结构化返回与超时降级兜底并补单测。',
      targetSurface: 'runtime/src/subagent-runtime.mjs / 角色工作流编排',
      verificationProbe: '构造子Agent 超时或失败桩测试，验证主控能安全降级并返回可审计摘要。',
      sourceSignalCode: 'SUBAGENT_FAILURE'
    });
  }

  if (hasContinuationSnapshot) {
    push({
      id: 'rsi-continuation-checkpoint',
      dimension: 'HARNESS_GUARD',
      priority: 'MEDIUM',
      title: '增强中断续跑检查点保真与幂等恢复',
      suggestion: '复核中断轮次保存的 taskContextFacts 与阶段状态，补齐关键中间产物摘要与幂等检查，减少续跑时重复探索或重复执行副作用步骤。',
      shortNote: '续跑恢复：补齐中断检查点事实与中间产物幂等校验，防续跑重复探索与副作用并补单测。',
      targetSurface: 'runtime 续跑快照与恢复控制器',
      verificationProbe: '在目标失败轮次注入中断测试，验证续跑能复用已确认事实且不重复高风险动作。',
      sourceSignalCode: 'CONTINUATION_FAILURE_SNAPSHOT'
    });
  }

  if (signalCodes.has('APPROVAL_REJECTED')) {
    push({
      id: 'rsi-approval-minimal-scope',
      dimension: 'PROMPT_WORKFLOW',
      priority: 'MEDIUM',
      title: '高风险动作拆分为最小可审阅变更步',
      suggestion: '在触发审批前先通过只读探针收敛影响面，并向用户呈现更明确的变更范围与回滚路径，降低审批被拒或等待超时的概率。',
      shortNote: '审批规划：高风险写操作前先只读收敛影响面，拆分最小变更并明示回滚路径。',
      targetSurface: '审批说明文案 / 执行规划提示策略',
      verificationProbe: '核查同类需审批任务在发起写入前是否先完成只读定位并最小化操作集合。',
      sourceSignalCode: 'APPROVAL_REJECTED'
    });
  }

  if (signalCodes.has('HOST_LOG_ERRORS') || signalCodes.has('RUN_STILL_LIVE_OR_CRASHED') || signalCodes.has('TASK_RUN_FAILED')) {
    push({
      id: 'rsi-host-observability-guard',
      dimension: 'VERIFIER_EVAL',
      priority: signalCodes.has('RUN_STILL_LIVE_OR_CRASHED') ? 'HIGH' : 'MEDIUM',
      title: '补齐宿主异常可观测性与终态落盘防线',
      suggestion: '针对 desktop/runtime 宿主层报错或未落盘终态场景，补充结构化错误码映射与崩溃自愈检测单测，避免前端静默卡死或丢失排障线索。',
      shortNote: '宿主观测：补齐错误码映射与未落盘终态自愈检测，防静默卡死并补中断退出单测。',
      targetSurface: 'desktop 宿主桥接 / runtime 终态持久化与轨迹',
      verificationProbe: '模拟宿主异常返回或进程中途退出，确认终态/恢复标记与错误码完整可观测。',
      sourceSignalCode: signalCodes.has('RUN_STILL_LIVE_OR_CRASHED')
        ? 'RUN_STILL_LIVE_OR_CRASHED'
        : signalCodes.has('HOST_LOG_ERRORS')
          ? 'HOST_LOG_ERRORS'
          : 'TASK_RUN_FAILED'
    });
  }

  if (gitDeliveryCodes.length > 0) {
    push({
      id: 'rsi-delivery-git-evidence-gate',
      signatureKey: 'delivery:git-evidence-gate',
      dimension: 'VERIFIER_EVAL',
      priority: 'HIGH',
      evidenceCount: gitDeliveryCodes.length,
      title: '收紧交付门禁：强制核验 Git 提交与远端推送回执',
      suggestion: `检测到交付契约失败码（${gitDeliveryCodes.join('/')}），建议在任务收尾前强制核验真实的 git commit / git push 或受控同步回执与远端引用，阻断无回执静默收尾。`,
      shortNote: '交付门禁：收尾前强校验git提交与远端推送回执，阻断未验证静默完成。',
      targetSurface: 'runtime/src/deliverable-verifier.mjs / runtime/src/delivery-contracts.mjs',
      verificationProbe: '构造缺推送回执的提交类任务单测，断言门禁返回 GIT_PUSH_UNVERIFIED 而非静默通过。',
      sourceSignalCode: gitDeliveryCodes[0],
      matchTerms: ['git push', '交付契约', 'GIT_PUSH_UNVERIFIED']
    });
    if (gitDeliveryCodes.includes('GIT_PUSH_AUTH_REQUIRED') || gitDeliveryCodes.includes('GIT_PUSH_FAILED')) {
      push({
        id: 'rsi-git-auth-channel-guidance',
        signatureKey: 'delivery:git-auth-guidance',
        dimension: 'TOOL_CONTRACT',
        priority: 'MEDIUM',
        evidenceCount: gitDeliveryCodes.length,
        title: '补齐 Git 推送鉴权失败指引与受控同步通道提示',
        suggestion: '推送鉴权或远端拒绝失败时，直接在工具反馈中返回清晰的凭据配置或受控同步通道指引，禁止模型盲目重复执行 git push。',
        shortNote: '推送契约：鉴权失败直接返回凭据或受控同步指引，避免盲目重试push。',
        targetSurface: 'runtime/src/controlled-tools.mjs / runtime/src/git-commit-scope.mjs',
        verificationProbe: '模拟缺凭据 push 失败单测，断言透出结构化指引且不陷入重复推送循环。',
        sourceSignalCode: gitDeliveryCodes.includes('GIT_PUSH_AUTH_REQUIRED') ? 'GIT_PUSH_AUTH_REQUIRED' : 'GIT_PUSH_FAILED',
        matchTerms: ['git auth', 'GIT_PUSH_AUTH_REQUIRED', 'GIT_PUSH_FAILED']
      });
    }
  }

  if (patchDiag.patchFailureCount > 0) {
    push({
      id: 'rsi-patch-context-grounding',
      signatureKey: 'patch:context-grounding',
      dimension: 'HARNESS_GUARD',
      priority: patchDiag.patchFailureCount >= 2 ? 'HIGH' : 'MEDIUM',
      evidenceCount: patchDiag.patchFailureCount,
      title: '补丁失配返回最近邻行号锚点并强制分段精读',
      suggestion: `检测到 ${patchDiag.patchFailureCount} 次 file.patch 上下文失配，建议在补丁失配时返回最近邻行号上下文与匹配计数诊断，并引导重试前先调用 workspace.read(startLine, endLine) 校准行段。`,
      shortNote: '补丁护栏：file.patch失配返回邻近行号上下文，重试前强制分段精读并补单测。',
      targetSurface: 'runtime/src/text-patch.mjs / runtime/src/controlled-tools.mjs',
      verificationProbe: '构造行偏移/CRLF/重复文本失配单测，断言返回 nearestMatches 与行号锚点。',
      sourceSignalCode: 'PATCH_MISMATCH_LOOP',
      matchTerms: ['file.patch', 'PATCH_CONTEXT_MISMATCH', '补丁失配']
    });
  }

  if (patchDiag.schemaContractFailureCount > 0) {
    const toolsText = patchDiag.affectedTools.map((entry) => entry.tool).slice(0, 3).join('/') || '工具';
    const domainToolsSurface = [...new Set(
      patchDiag.affectedTools
        .map((entry) => String(entry?.tool ?? ''))
        .filter((t) => t.includes('.'))
        .map((t) => `runtime/src/${t.split('.')[0]}-tools.mjs`)
    )].slice(0, 2).join(' / ') || 'runtime/src/*-tools.mjs';
    push({
      id: 'rsi-tool-schema-contract-alignment',
      signatureKey: 'tool:schema-contract-alignment',
      dimension: 'TOOL_CONTRACT',
      priority: 'HIGH',
      evidenceCount: patchDiag.schemaContractFailureCount,
      title: '对齐工具 promptSchema 嵌套契约与 Builder 字段别名',
      suggestion: `检测到 ${patchDiag.schemaContractFailureCount} 次合法 JSON 参数越界/契约拒绝（涉及 ${toolsText}）。注意 runtime/src/plugins/task-runner.mjs 的 buildToolInputSchemaGuidance 已在回传模型的 TOOL_INVALID_INPUT message 中内联 allowed=[...] 与 minimalExample；演进重点应是补齐精简 promptSchema 的嵌套字段约束、跨工具字段一致性，并对齐 inputSchema/normalizeInput 与 Builder 已支持的字段别名（如 title/name/label、nodes/items）。`,
      shortNote: '工具契约：对齐promptSchema与Builder字段别名，降首轮传参越界。',
      targetSurface: `${domainToolsSurface} / runtime/src/plugins/task-runner.mjs`,
      verificationProbe: '构造被拒绝的嵌套别名与跨工具字段入参单测，断言 schema 与 Builder 一致且零首次越界报错。',
      sourceSignalCode: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR,
      matchTerms: ['promptSchema', 'TOOL_INVALID_INPUT', 'schema', '字段别名']
    });
  }

  if (patchDiag.jsonParseFailureCount > 0 || (patchDiag.schemaArgFailureCount > 0 && patchDiag.schemaContractFailureCount === 0)) {
    const toolsText = patchDiag.affectedTools.map((entry) => entry.tool).slice(0, 3).join('/') || '工具';
    push({
      id: 'rsi-tool-schema-json-repair',
      signatureKey: 'tool:schema-json-repair',
      dimension: 'TOOL_CONTRACT',
      priority: 'HIGH',
      evidenceCount: patchDiag.jsonParseFailureCount > 0 ? patchDiag.jsonParseFailureCount : patchDiag.schemaArgFailureCount,
      title: '强化工具参数 JSON 容错修复与最小合法示例反馈',
      suggestion: `检测到 ${patchDiag.jsonParseFailureCount > 0 ? patchDiag.jsonParseFailureCount : patchDiag.schemaArgFailureCount} 次参数/契约校验失败（涉及 ${toolsText}），建议强化围栏/尾逗号 JSON 容错解析，并在 schema 失败返回中附带精简合法参数示例以促成首轮自纠。`,
      shortNote: '工具契约：强化工具参数JSON容错与最小合法示例反馈，促首轮自纠并补单测。',
      targetSurface: 'runtime/src/tool-registry.mjs / 模型参数解析层',
      verificationProbe: '注入非法 JSON 与缺必填字段入参单测，断言返回结构化修复示例且零误执行。',
      sourceSignalCode: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR,
      matchTerms: ['INVALID_JSON', 'TOOL_INVALID_INPUT', '参数校验']
    });
  }

  if (patchDiag.outputContractFailureCount > 0) {
    const toolsText = patchDiag.outputAffectedTools.map((entry) => entry.tool).slice(0, 3).join('/') || 'shell.execute';
    push({
      id: 'rsi-tool-output-budget-convergence',
      signatureKey: 'tool:output-budget-convergence',
      dimension: 'TOOL_CONTRACT',
      priority: 'MEDIUM',
      evidenceCount: patchDiag.outputContractFailureCount,
      title: '收敛大输出命令查询范围并拆分输出超限与入参错误统计',
      suggestion: `检测到 ${patchDiag.outputContractFailureCount} 次输出超限或返回契约失败（涉及 ${toolsText}；命令已执行但输出超出预算），请使用 Select-Object -First / -Depth 或 workspace.list/find/grep 收敛查询范围，避免误归为参数 JSON/schema 错误。`,
      shortNote: '工具契约：收敛大输出命令查询范围，拆分输出超限与入参schema错误统计并补单测。',
      targetSurface: 'runtime/src/task-diagnostics.mjs / runtime/src/plugins/task-runner.mjs',
      verificationProbe: '构造 shell.execute 的 TOOL_OUTPUT_AFTER_EFFECT 事件单测，断言归入 TOOL_OUTPUT_CONTRACT_ERROR 且不触发 JSON 容错修复建议。',
      sourceSignalCode: FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR,
      matchTerms: ['TOOL_OUTPUT_AFTER_EFFECT', 'TOOL_OUTPUT_TOO_LARGE', '输出超限']
    });
  }

  if (loopDiag.repeatedIdenticalFailures.length > 0) {
    const topLoop = loopDiag.repeatedIdenticalFailures[0];
    push({
      id: 'rsi-identical-failure-circuit-breaker',
      signatureKey: 'harness:identical-failure-breaker',
      dimension: 'HARNESS_GUARD',
      priority: 'HIGH',
      evidenceCount: topLoop.count,
      title: '同工具同参数连续硬失败局部熔断与换路提示',
      suggestion: `同一调用签名（${topLoop.tool}${topLoop.target ? ` -> ${topLoop.target}` : ''}，${topLoop.errorCode}）重复失败 ${topLoop.count} 次；建议对同目标同参数 hash 连续硬失败 ≥2 次注入早停阻断与换路径提示，防止无效烧轮次。`,
      shortNote: '执行护栏：同工具同参数连续失败≥2次触发局部熔断与换路提示，防死循环重试。',
      targetSurface: 'runtime/src/plugins/task-runner.mjs / runtime/src/tool-registry.mjs',
      verificationProbe: '注入同参数连续 3 次硬失败桩，断言第 3 次触发局部早停提示且不影响其他目标调用。',
      sourceSignalCode: 'REPEATED_IDENTICAL_FAILURE_LOOP',
      matchTerms: ['重复失败', '局部熔断', '死循环']
    });
  }

  if (loopDiag.contextOverflowDetected || loopDiag.visionMismatchDetected) {
    push({
      id: 'rsi-context-vision-routing-guard',
      signatureKey: 'routing:context-vision-guard',
      dimension: 'HARNESS_GUARD',
      priority: 'HIGH',
      evidenceCount: (loopDiag.contextOverflowDetected ? 1 : 0) + (loopDiag.visionMismatchDetected ? 1 : 0),
      title: '强化长上下文前置压缩与多模态视觉模型自动路由',
      suggestion: '检测到上下文超限或视觉/多模态能力失配，建议在发送请求前按有效窗口提前触发上下文摘要压缩，并在含图片输入且当前模型不支持视觉时自动切至已配置 visionModel 或清晰降级提示。',
      shortNote: '路由护栏：长上下文前置压缩、含图输入自动切视觉模型，补多模态回退单测。',
      targetSurface: 'runtime/src/context-compaction.mjs / runtime/src/vision-model.mjs',
      verificationProbe: '补充超限窗口压缩触发与非视觉模型含图回退单测，验证无静默 400 崩溃。',
      sourceSignalCode: 'CONTEXT_OR_VISION_CAPABILITY_MISMATCH',
      matchTerms: ['context_length', 'visionModel', '视觉模型', '上下文压缩']
    });
  }

  if (loopDiag.highTurnRuns.length > 0 && suggestions.length > 0 && suggestions.length < 5) {
    push({
      id: 'rsi-exploration-budget-convergence',
      signatureKey: 'workflow:exploration-convergence',
      dimension: 'PROMPT_WORKFLOW',
      priority: 'MEDIUM',
      evidenceCount: loopDiag.highTurnRuns.length,
      title: '收敛高轮次只读探索预算并优先批量取证',
      suggestion: `检测到 ${loopDiag.highTurnRuns.length} 次高轮次运行（最高事件 ${loopDiag.maxEventCount}，调用 ${loopDiag.maxModelCalls} 次），建议在工作流提示中引导优先使用 workspace.read_many / workspace.symbols 批量取证，减少碎片化循环读取。`,
      shortNote: '探索预算：优先批量读取与符号检索，收敛高轮次碎片化读取循环。',
      targetSurface: 'runtime/src/role-workflows.mjs / runtime/src/context-assembler.mjs',
      verificationProbe: '回放同类分析任务，验证工具轮次下降且核心证据覆盖率不降。',
      sourceSignalCode: 'HIGH_TURN_PATH_ANOMALY',
      matchTerms: ['高轮次', 'read_many', '探索预算']
    });
  }

  if (suggestions.length === 0) {
    const highTurnCount = safeRuns.some((run) => (run?.eventCount ?? 0) >= 40 || (run?.modelUsage?.calls ?? 0) >= 8);
    push({
      id: 'rsi-path-anomaly-review',
      signatureKey: 'offloop:path-anomaly-review',
      dimension: 'OFFLOOP_CANDIDATE',
      priority: 'LOW',
      title: highTurnCount ? '复盘高轮次路径异常（path-anomaly）' : '按路径异常视角复盘执行效率',
      suggestion: highTurnCount
        ? '任务虽无显式失败码但事件/调用轮次偏高，建议排查冗余探索、重复读取或上下文膨胀，沉淀为 offloop EXPERIENCE（教训库）线索供人工审阅。'
        : '未检测到显式失败码；若体验或结果未达预期，可结合截图/现象用深度定位核查隐性路径异常，并评估是否沉淀为 offloop EXPERIENCE 样本。',
      shortNote: highTurnCount
        ? '路径优化：复盘高轮次冗余读取与上下文膨胀，收敛探索预算并沉淀 offloop 教训。'
        : '离线复盘：无显式失败码，可补截图做深度定位排查隐性路径异常并沉淀 offloop 样本。',
      targetSurface: 'offloop 教训库（EXPERIENCE）/ 上下文与工作流策略',
      verificationProbe: '对比优化前后的工具调用轮次、上下文命中率与首轮定位准确率。'
    });
    push({
      id: 'rsi-baseline-skill-distill',
      signatureKey: 'skill:baseline-distill',
      dimension: 'MEMORY_SKILL',
      priority: 'LOW',
      title: '识别可复用的成功路径与回归基线',
      suggestion: '如本次任务执行路径稳定有效，可将其中的关键探测顺序、验证命令或提示词约束沉淀为项目 Skill 或回归基线（经人工审核后启用）。',
      shortNote: '基线沉淀：将稳定有效的探测顺序与验证命令整理为项目 Skill 与回归基线。',
      targetSurface: '项目级 Skill / 评测回归基线',
      verificationProbe: '在相似任务上复测确认稳定复现且无额外权限扩张。'
    });
  }

  if (executionRecords.length > 0 && suggestions.length < 5 && !suggestions.some((item) => item.dimension === 'OFFLOOP_CANDIDATE')) {
    push({
      id: 'rsi-offloop-pr-candidate',
      signatureKey: 'offloop:pr-candidate',
      dimension: 'OFFLOOP_CANDIDATE',
      priority: 'LOW',
      title: '评估是否归档为 offloop 演化候选（人工 PR 闸）',
      suggestion: '若该失败模式在多任务中重复出现，建议将脱敏轨迹特征整理为 offloop EXPERIENCE / CANDIDATE 候选，经人工评审与测试后通过 PR 合入，绝不绕过安全闸自动改写线上策略。',
      shortNote: '离线演进：若该故障重复出现，归档脱敏特征为 offloop 候选经人工 PR 评审合入。',
      targetSurface: 'offloop/（Harness² 离线演化闭环，人工 PR 闸）',
      verificationProbe: '离线对照基线回放确认消除同类故障且零 poison-loop / 零硬闸退化。'
    });
  }

  return suggestions
    .sort((left, right) => {
      const leftCovered = left.alreadyCoveredBySkill?.enabled === true ? 1 : 0;
      const rightCovered = right.alreadyCoveredBySkill?.enabled === true ? 1 : 0;
      if (leftCovered !== rightCovered) return leftCovered - rightCovered;
      const prioDiff = (RSI_PRIORITY_RANK[left.priority] ?? 9) - (RSI_PRIORITY_RANK[right.priority] ?? 9);
      if (prioDiff !== 0) return prioDiff;
      return (right.evidenceCount ?? 1) - (left.evidenceCount ?? 1);
    })
    .slice(0, 5);
}

const loadInstalledSkillsForRsi = async (workspaceCwd) => {
  const skills = [];
  try {
    const { listUserSkills } = await import('./skill-store.mjs');
    const userSkills = await listUserSkills(resolveStoreFile('skills'), { includeDisabled: true });
    if (Array.isArray(userSkills)) skills.push(...userSkills);
  } catch {
    // Missing or unreadable user skills directory must never break offline diagnostics.
  }
  if (typeof workspaceCwd === 'string' && workspaceCwd.trim()) {
    try {
      const { discoverWorkspaceSkills } = await import('./project-context.mjs');
      const wsResult = await discoverWorkspaceSkills(workspaceCwd.trim());
      if (Array.isArray(wsResult?.skills)) skills.push(...wsResult.skills);
    } catch {
      // Missing or inaccessible workspace skills must never break offline diagnostics.
    }
  }
  return skills;
};

/**
 * Collect a complete, secret-redacted local forensic diagnostic bundle for a
 * selected DDA task (thread) or run.
 */
export async function collectTaskDiagnosticBundle(options = {}) {
  const stores = resolveDefaultStores(options);
  const redactor = createDiagnosticRedactor();
  const maxEventsPerRun = Number.isInteger(options.maxEventsPerRun) ? Math.min(Math.max(20, options.maxEventsPerRun), 300) : 100;
  const maxLogLines = Number.isInteger(options.maxLogLines) ? Math.min(Math.max(10, options.maxLogLines), 200) : 80;

  const base = await diagnoseThreadHistory({
    harnessPath: stores.harnessPath,
    threadPath: stores.threadPath,
    trajectoryPath: stores.trajectoryPath,
    explicitThreadStore: stores.explicitThreadStore,
    threadId: options.threadId,
    runId: options.runId,
    titleQuery: options.titleQuery
  });

  const readers = [];
  let eventsByRun = new Map();
  try {
    if (stores.harnessPath?.endsWith('.db') && existsSync(stores.harnessPath)) {
      const db = openHarnessDatabase(stores.harnessPath, { readOnly: true, verifyIntegrity: false });
      db.exec('BEGIN');
      readers.push(db);
      const archivePath = archiveDatabasePath(stores.harnessPath);
      if (archivePath && existsSync(archivePath)) {
        const archiveDb = openHarnessDatabase(archivePath, { readOnly: true, verifyIntegrity: false });
        archiveDb.exec('BEGIN');
        readers.push(archiveDb);
      }
      eventsByRun = readAllEventsForRuns(readers, base.runs.map((r) => r.runId));
    }
  } finally {
    for (const reader of readers) {
      try { reader.exec('ROLLBACK'); } finally { reader.close(); }
    }
  }

  const contentStoragePath = stores.harnessPath ?? stores.trajectoryPath ?? stores.threadPath;
  const enrichedRuns = [];
  let earliestMs = null;
  let latestMs = null;
  let observedBuildId;
  let observedAppVersion;

  for (const baseRun of base.runs) {
    const events = eventsByRun.get(baseRun.runId) ?? [];
    if (Number.isFinite(baseRun.firstEventAtMs)) {
      earliestMs = earliestMs === null ? baseRun.firstEventAtMs : Math.min(earliestMs, baseRun.firstEventAtMs);
    }
    if (Number.isFinite(baseRun.lastEventAtMs)) {
      latestMs = latestMs === null ? baseRun.lastEventAtMs : Math.max(latestMs, baseRun.lastEventAtMs);
    }

    let promptDigest;
    let outputDigest;
    let reasoningDigest;
    let runAppVersion;
    let runBuildId;
    let taskFailed;
    let lastTerminalTransition;
    let modelRoute;
    let imagesMeta;
    const modelUsage = { calls: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    const verifications = [];
    const approvals = [];
    const leaseFailures = [];
    const subagentFailures = [];
    const timelineHighlights = [];

    for (const event of events) {
      if (typeof event.appVersion === 'string' && event.appVersion) {
        if (!runAppVersion) runAppVersion = event.appVersion;
        if (!observedAppVersion) observedAppVersion = event.appVersion;
      }
      const p = unwrapPayload(event);
      if (typeof p.runtimeBuildId === 'string' && p.runtimeBuildId) {
        if (!runBuildId) runBuildId = p.runtimeBuildId;
        if (!observedBuildId) observedBuildId = p.runtimeBuildId;
      }
      if (event.kind === 'TaskRunCreated') {
        if (typeof p.promptDigest === 'string') promptDigest = p.promptDigest;
        if (Array.isArray(p.imageRefs) && p.imageRefs.length > 0) {
          imagesMeta = {
            count: p.imageRefs.length,
            names: p.imageRefs.map((ref) => String(ref?.name ?? 'image')).slice(0, 8)
          };
        }
      } else if (event.kind === 'ModelRouteResolved') {
        modelRoute = redactDiagnosticValue({
          provider: p.provider ?? p.selected?.provider,
          model: p.model ?? p.selected?.model,
          protocol: p.protocol ?? p.selected?.protocol,
          ...(p.reasonCode ? { reasonCode: p.reasonCode } : {})
        }, redactor);
      } else if (event.kind === 'ModelUsageRecorded') {
        modelUsage.calls += 1;
        if (Number.isFinite(p.inputTokens)) modelUsage.inputTokens += p.inputTokens;
        if (Number.isFinite(p.outputTokens)) modelUsage.outputTokens += p.outputTokens;
        if (Number.isFinite(p.cachedInputTokens)) modelUsage.cachedInputTokens += p.cachedInputTokens;
        if (!modelRoute?.model && typeof p.model === 'string' && p.model) {
          modelRoute = { ...(modelRoute ?? {}), model: p.model };
        }
      } else if (event.kind === 'TaskRunFailed') {
        if (typeof p.outputDigest === 'string') outputDigest = p.outputDigest;
        if (typeof p.reasoningDigest === 'string') reasoningDigest = p.reasoningDigest;
        taskFailed = redactDiagnosticValue({
          code: p.code,
          message: p.message,
          phase: p.phase,
          stepId: p.stepId,
          stepErrorCode: p.stepErrorCode,
          reportStatus: p.reportStatus,
          summary: p.summary,
          nextAction: p.nextAction,
          failureCodes: p.failureCodes,
          checks: p.checks,
          stepFacts: p.stepFacts,
          transportPhase: p.transportPhase,
          transportCause: p.transportCause,
          transportAttempts: p.transportAttempts,
          httpStatus: p.httpStatus,
          retryAfterLong: p.retryAfterLong,
          retryAfterMs: p.retryAfterMs,
          toolCallEmitted: p.toolCallEmitted,
          buildTest: p.buildTest,
          runtimeBuildId: p.runtimeBuildId
        }, redactor);
      } else if (event.kind === 'RunStateChanged') {
        const toState = typeof p.to === 'string' ? p.to.toUpperCase() : '';
        if (toState === 'FAILED' || toState === 'CANCELLED' || toState === 'QUARANTINED') {
          lastTerminalTransition = {
            to: toState,
            from: typeof p.from === 'string' ? p.from.toUpperCase() : undefined,
            reason: typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : undefined,
            sequence: event.sequence
          };
        }
      } else if (event.kind === 'TaskRunCompleted' || event.kind === 'TaskRunPaused') {
        if (typeof p.outputDigest === 'string') outputDigest = p.outputDigest;
        if (typeof p.reasoningDigest === 'string') reasoningDigest = p.reasoningDigest;
      } else if (event.kind === 'VerificationCompleted' || event.kind === 'SemanticVerificationCompleted') {
        verifications.push(redactDiagnosticValue({
          sequence: event.sequence,
          emittedAtMs: event.emittedAtMs,
          kind: event.kind,
          status: p.status ?? p.reportStatus,
          summary: p.summary,
          failureCodes: p.failureCodes,
          nextAction: p.nextAction,
          checks: p.checks
        }, redactor));
      } else if (event.kind === 'ApprovalRequested' || event.kind === 'ApprovalResolved') {
        approvals.push(redactDiagnosticValue({
          sequence: event.sequence,
          emittedAtMs: event.emittedAtMs,
          kind: event.kind,
          capability: p.capability,
          approved: p.approved,
          decision: p.decision,
          reason: p.reason,
          command: p.command
        }, redactor));
      } else if (event.kind === 'LeaseFailed' || event.kind === 'LeaseExecutionFailed') {
        leaseFailures.push(redactDiagnosticValue({
          sequence: event.sequence,
          emittedAtMs: event.emittedAtMs,
          kind: event.kind,
          capability: p.capability,
          errorCode: p.errorCode,
          reason: p.reason,
          leaseId: p.leaseId
        }, redactor));
      } else if (event.kind === 'SubagentCompleted' && (p.ok === false || (typeof p.state === 'string' && !['SUCCEEDED', 'COMPLETED'].includes(p.state.toUpperCase())))) {
        subagentFailures.push(redactDiagnosticValue({
          sequence: event.sequence,
          emittedAtMs: event.emittedAtMs,
          agentId: p.agentId ?? p.subagentId,
          name: p.name,
          mode: p.mode,
          state: p.state,
          errorCode: p.errorCode,
          summary: typeof p.summary === 'string' ? boundHead(p.summary, 300) : undefined
        }, redactor));
      }

      const isFailedTool = event.kind === 'ToolInvocationCompleted'
        && (p.ok === false || String(p.status ?? '').toUpperCase() === 'FAILED');
      if (HIGHLIGHT_EVENT_KINDS.has(event.kind) || isFailedTool) {
        const detail = summarizeHighlightPayload(event.kind, p, redactor);
        timelineHighlights.push({
          sequence: event.sequence,
          emittedAtMs: event.emittedAtMs,
          kind: event.kind,
          ...(detail ? { detail } : {})
        });
      }
    }

    if (!taskFailed && lastTerminalTransition && (lastTerminalTransition.to === 'FAILED' || lastTerminalTransition.to === 'QUARANTINED')) {
      taskFailed = redactDiagnosticValue({
        code: lastTerminalTransition.reason || 'RUN_TERMINATED_WITHOUT_FAILURE_EVENT',
        ...(lastTerminalTransition.from ? { phase: lastTerminalTransition.from } : {}),
        reconciledTerminal: true
      }, redactor);
    }

    const [goalText, responseText, thinkingText, continuation, savedProcessLogs] = await Promise.all([
      promptDigest ? readRunGoal(contentStoragePath, baseRun.runId, promptDigest) : Promise.resolve(undefined),
      outputDigest ? readRunResponse(contentStoragePath, baseRun.runId, outputDigest) : Promise.resolve(undefined),
      reasoningDigest ? readRunThinking(contentStoragePath, baseRun.runId, reasoningDigest) : Promise.resolve(undefined),
      readRunContinuationState(contentStoragePath, baseRun.runId),
      readProcessOutputLogs(contentStoragePath, baseRun.runId)
    ]);

    const processLogs = Object.entries(savedProcessLogs).map(([digest, entry]) => {
      const redactedStderr = redactDiagnosticText(entry?.stderr ?? '', redactor);
      const redactedStdout = redactDiagnosticText(entry?.stdout ?? '', redactor);
      return {
        outputDigest: digest,
        ...(entry?.command ? { command: entry.command } : {}),
        ...(Array.isArray(entry?.args) ? { args: redactRuntimeArgv(entry.args).map((a) => redactDiagnosticText(a, redactor)) } : {}),
        ...(entry?.cwd ? { cwd: entry.cwd } : {}),
        exitCode: entry?.exitCode ?? null,
        timedOut: entry?.timedOut === true,
        aborted: entry?.aborted === true,
        ...(entry?.failureSummary ? { failureSummary: redactDiagnosticText(entry.failureSummary, redactor) } : {}),
        ...(entry?.testCounts ? { testCounts: entry.testCounts } : {}),
        ...(Array.isArray(entry?.testFailures) ? { testFailures: redactDiagnosticValue(entry.testFailures, redactor) } : {}),
        totalStderrChars: redactedStderr.length,
        totalStdoutChars: redactedStdout.length,
        ...(redactedStderr ? { stderrTail: boundTail(redactedStderr, 1500) } : {}),
        ...(redactedStdout ? { stdoutTail: boundTail(redactedStdout, 800) } : {})
      };
    });

    const redactedContinuation = continuation
      ? redactDiagnosticValue({
          failureCode: continuation.failureCode,
          failureDetail: continuation.failureDetail,
          failurePhase: continuation.failurePhase,
          failedRound: continuation.failedRound,
          toolRounds: continuation.toolRounds,
          toolCallCount: continuation.toolCallCount,
          model: continuation.model,
          provider: continuation.provider,
          executionProfileId: continuation.executionProfileId,
          filesystemAccess: continuation.filesystemAccess,
          handoffSummary: continuation.handoffSummary,
          taskContextFacts: Array.isArray(continuation.taskContextFacts) ? continuation.taskContextFacts.slice(-12) : []
        }, redactor)
      : undefined;

    const boundedHighlights = timelineHighlights.length > maxEventsPerRun
      ? [...timelineHighlights.slice(0, 12), ...timelineHighlights.slice(-(maxEventsPerRun - 12))]
      : timelineHighlights;

    const durationMs = Number.isFinite(baseRun.firstEventAtMs) && Number.isFinite(baseRun.lastEventAtMs)
      ? Math.max(0, baseRun.lastEventAtMs - baseRun.firstEventAtMs)
      : null;
    const runFailureEvents = buildRunFailureEvents(baseRun.runId, baseRun, events, redactor);

    enrichedRuns.push({
      runId: baseRun.runId,
      ...(baseRun.sourceRunId ? { sourceRunId: baseRun.sourceRunId } : {}),
      ...(baseRun.supersededBy ? { supersededBy: baseRun.supersededBy } : {}),
      ...(runAppVersion ? { appVersion: runAppVersion } : {}),
      ...(runBuildId ? { runtimeBuildId: runBuildId } : {}),
      state: baseRun.state,
      isLive: baseRun.isLive,
      eventCount: baseRun.eventCount,
      latestSequence: baseRun.latestSequence,
      firstEventAtMs: baseRun.firstEventAtMs,
      lastEventAtMs: baseRun.lastEventAtMs,
      durationMs,
      ...(modelRoute ? { modelRoute } : {}),
      ...(modelUsage.calls > 0 ? { modelUsage } : {}),
      ...(goalText ? { goalPreview: boundHead(redactDiagnosticText(goalText, redactor), 800) } : {}),
      ...(imagesMeta ? { imagesMeta } : {}),
      ...(taskFailed ? { taskFailed } : {}),
      ...(redactedContinuation ? { continuation: redactedContinuation } : {}),
      actionFailedCount: baseRun.actionFailedCount,
      hardFailureCount: baseRun.hardFailureCount,
      actionFailures: redactDiagnosticValue(baseRun.actionFailures ?? [], redactor),
      ...(baseRun.otherToolFailures?.length ? { otherToolFailures: redactDiagnosticValue(baseRun.otherToolFailures, redactor) } : {}),
      ...(runFailureEvents.length ? { failureEvents: runFailureEvents } : {}),
      ...(baseRun.buildTestObservations?.length ? { buildTestObservations: redactDiagnosticValue(baseRun.buildTestObservations, redactor) } : {}),
      ...(verifications.length ? { verifications } : {}),
      ...(approvals.length ? { approvals } : {}),
      ...(leaseFailures.length ? { leaseFailures } : {}),
      ...(subagentFailures.length ? { subagentFailures } : {}),
      ...(processLogs.length ? { processLogs } : {}),
      timelineHighlights: boundedHighlights,
      responseAvailable: typeof responseText === 'string' || baseRun.responseAvailable === true,
      ...(typeof responseText === 'string'
        ? { responsePreview: boundTail(redactDiagnosticText(responseText, redactor), 1200) }
        : typeof baseRun.responsePreview === 'string'
          ? { responsePreview: boundTail(redactDiagnosticText(baseRun.responsePreview, redactor), 1200) }
          : {}),
      ...(typeof thinkingText === 'string'
        ? { thinkingTailPreview: boundTail(redactDiagnosticText(thinkingText, redactor), 600) }
        : {})
    });
  }

  const runIdSet = new Set(enrichedRuns.map((r) => r.runId));
  const [executionRecords, decisionTraces, hostLogs] = await Promise.all([
    readCorrelatedExecutionRecords(stores.executionStatePath, runIdSet, redactor),
    readCorrelatedDecisionTraces(stores.decisionTracePath, runIdSet, redactor),
    readTaskDiagnosticHostLogs({
      logDir: stores.logDir,
      runIds: [...runIdSet],
      threadId: base.threadId,
      startMs: earliestMs ?? undefined,
      endMs: latestMs ?? undefined,
      maxLines: maxLogLines
    })
  ]);

  const allFailureEvents = enrichedRuns.flatMap((r) => r.failureEvents ?? []);
  const omittedFailureCount = Math.max(0, allFailureEvents.length - MAX_FAILURE_TRACE_SLICE);
  const failureEvents = omittedFailureCount > 0
    ? [...allFailureEvents.slice(0, 5), ...allFailureEvents.slice(-(MAX_FAILURE_TRACE_SLICE - 5))]
    : allFailureEvents;

  const byTaxonomy = {};
  let policyBlockCount = 0;
  for (const evt of allFailureEvents) {
    byTaxonomy[evt.taxonomy] = (byTaxonomy[evt.taxonomy] ?? 0) + 1;
    if (evt.isPolicyBlock) policyBlockCount += 1;
  }
  const degradedFallbacks = enrichedRuns.flatMap((r) =>
    (r.actionFailures ?? [])
      .filter((item) => item.degradedFallback === true)
      .map((item) => redactDiagnosticValue({
        runId: r.runId,
        actionFailedSequence: item.actionFailedSequence,
        ...(Number.isInteger(item.toolCompletedSequence) ? { toolCompletedSequence: item.toolCompletedSequence } : {}),
        tool: item.tool,
        ...(item.failedEngine ? { failedEngine: item.failedEngine } : {}),
        ...(item.recoveredEngine ? { recoveredEngine: item.recoveredEngine } : {}),
        ...(item.failedHost ? { failedHost: item.failedHost } : {}),
        ...(item.fallbackErrorCode || item.errorCode ? { errorCode: item.fallbackErrorCode || item.errorCode } : {}),
        ...(item.timedOut === true ? { timedOut: true } : {})
      }, redactor))
  ).slice(0, 6);
  const degradedFallbackCount = enrichedRuns.reduce(
    (sum, r) => sum + (r.actionFailures ?? []).filter((item) => item.degradedFallback === true).length,
    0
  );
  const expectedMissCount = enrichedRuns.reduce(
    (sum, r) => sum
      + (r.actionFailures ?? []).filter((item) => item.expectedMiss && !item.degradedFallback).length
      + (r.otherToolFailures ?? []).filter((item) => item.expectedMiss).length,
    0
  );
  const unmatchedToolFailureCount = enrichedRuns.reduce(
    (sum, r) => sum + (r.otherToolFailures ?? []).filter((item) => !item.expectedMiss).length,
    0
  );
  const failureStats = {
    actionFailedCount: base.totalActionFailed,
    unmatchedToolFailureCount,
    expectedMissCount,
    ...(degradedFallbackCount > 0 ? { degradedFallbackCount } : {}),
    ...(degradedFallbacks.length > 0 ? { degradedFallbacks } : {}),
    policyBlockCount,
    hardFailureCount: base.totalHardFailures,
    ...(Object.keys(byTaxonomy).length > 0 ? { byTaxonomy } : {}),
    reconciliationNote: 'hardFailureCount = 非 EXPECTED_MISS/非自动降级成功 的 ActionFailed + 未与 ActionFailed 配对的失败工具事件'
  };

  const preliminarySignals = derivePreliminarySignals(enrichedRuns, executionRecords, hostLogs, allFailureEvents);
  const effectivePlatform = options.platform ?? process.platform;
  const effectiveReleaseChannel = options.releaseChannel ?? resolveReleaseChannel();
  const workspaceCwdForSources = options.workspaceRoot || base.thread?.cwd;
  const evidenceAssessment = assessDiagnosticEvidence({
    runs: enrichedRuns,
    failureEvents: allFailureEvents,
    preliminarySignals,
    hostLogs,
    workspaceCwd: workspaceCwdForSources,
    platform: effectivePlatform,
    releaseChannel: effectiveReleaseChannel
  });
  const firstFailureAnchor = buildFirstFailureAnchor(enrichedRuns, allFailureEvents);
  const toolSourceIndex = buildRelevantToolSourceIndex(
    enrichedRuns,
    allFailureEvents,
    preliminarySignals,
    { platform: effectivePlatform, releaseChannel: effectiveReleaseChannel }
  ) ?? {};
  const dynamicDiscovery = discoverDynamicSourceTargets({
    runs: enrichedRuns,
    failureEvents: allFailureEvents,
    hostLogs,
    workspaceCwd: workspaceCwdForSources
  });
  const schemaDiscovery = discoverSchemaFailureTargets({
    failureEvents: allFailureEvents,
    toolSourceIndex,
    workspaceCwd: workspaceCwdForSources
  });
  const mergedDynamicTargets = { ...dynamicDiscovery.targetsByFile };
  for (const [filePath, schemaTarget] of Object.entries(schemaDiscovery)) {
    const existing = mergedDynamicTargets[filePath] ?? { lineHints: [], symbolHints: [] };
    mergedDynamicTargets[filePath] = {
      ...existing,
      customSlices: [...(existing.customSlices ?? []), ...(schemaTarget.customSlices ?? [])]
    };
  }
  const indexedFileSet = new Set(Object.values(toolSourceIndex).flat().filter((item) => typeof item === 'string'));
  const extraDiscoveredFiles = dynamicDiscovery.files.filter((filePath) => !indexedFileSet.has(filePath));
  if (extraDiscoveredFiles.length > 0) {
    toolSourceIndex['discovered.stack_or_target'] = extraDiscoveredFiles;
  }
  const resolvedToolSourceIndex = Object.keys(toolSourceIndex).length > 0 ? toolSourceIndex : undefined;
  const toolSourceHints = buildRelevantToolSourceHints(resolvedToolSourceIndex);
  const activeTaxonomies = new Set(allFailureEvents.map((evt) => evt?.taxonomy).filter(Boolean));
  const activeTools = new Set(allFailureEvents.map((evt) => evt?.tool).filter(Boolean));
  const { modifiedSinceRunFiles, toolSourceSnippets, toolSourceOutlines } = collectWorkspaceSourceContext({
    toolSourceIndex: resolvedToolSourceIndex,
    workspaceCwd: workspaceCwdForSources,
    latestRunEventMs: latestMs,
    dynamicTargets: mergedDynamicTargets,
    activeTaxonomies,
    activeTools,
    redactor
  });
  const existingSkills = Array.isArray(options.existingSkills)
    ? options.existingSkills
    : (options.skipSkillLookup === true ? [] : await loadInstalledSkillsForRsi(options.workspaceRoot || base.thread?.cwd));
  const rsiSuggestions = deriveRsiSuggestions({
    runs: enrichedRuns,
    preliminarySignals,
    executionRecords,
    hostLogs,
    failureEvents: allFailureEvents,
    existingSkills,
    workspaceCwd: workspaceCwdForSources,
    platform: effectivePlatform,
    releaseChannel: effectiveReleaseChannel
  }, redactor);
  const rsiShortNote = summarizeOfflineRsiShortNote(rsiSuggestions);
  const redactedThread = base.thread
    ? {
        ...base.thread,
        title: redactDiagnosticText(String(base.thread.title ?? ''), redactor),
        workspaceLabel: workspaceLabelFromCwd(base.thread.cwd)
      }
    : undefined;

  const hostAppVersion = resolveHostAppVersion();
  const effectiveAppVersion = observedAppVersion || hostAppVersion || '0.1.0';
  const versionMismatch = Boolean(observedAppVersion && hostAppVersion && observedAppVersion !== hostAppVersion);
  const sourceDriftDetected = Boolean(versionMismatch || modifiedSinceRunFiles.length > 0);
  const sourceDriftWarning = sourceDriftDetected
    ? `检测到版本或源码漂移：${versionMismatch ? `目标任务运行版本 v${observedAppVersion} 与当前宿主版本 v${hostAppVersion} 不一致` : ''}${versionMismatch && modifiedSinceRunFiles.length > 0 ? '，且' : ''}${modifiedSinceRunFiles.length > 0 ? `相关源码在目标 Run 结束后已有修改（${modifiedSinceRunFiles.slice(0, 6).join(', ')}）` : ''}。核对当前源码或 toolSourceSnippets 时，必须明确区分「当前源码仍存在的缺陷/残余漏口」与「历史旧版运行缺陷（当前源码已修复）」，严禁把当前源码已实现的修复当成缺失功能重复提议。`
    : undefined;

  const bundle = {
    ok: true,
    schemaVersion: 'dda.task_diagnostics.v1',
    snapshotAtMs: base.snapshotAtMs,
    ...(base.threadId ? { threadId: base.threadId } : {}),
    ...(redactedThread ? { thread: redactedThread } : {}),
    environment: {
      platform: effectivePlatform,
      nodeVersion: process.version,
      releaseChannel: effectiveReleaseChannel,
      appVersion: effectiveAppVersion,
      ...(observedAppVersion ? { targetAppVersion: observedAppVersion } : {}),
      ...(hostAppVersion ? { hostAppVersion } : {}),
      ...(versionMismatch ? { versionMismatch: true } : {}),
      ...(modifiedSinceRunFiles.length > 0 ? { modifiedSinceRunFiles } : {}),
      ...(sourceDriftDetected ? { sourceDriftDetected: true, sourceDriftWarning } : {}),
      ...(observedBuildId ? { runtimeBuildId: observedBuildId } : {})
    },
    runCount: enrichedRuns.length,
    totalActionFailed: base.totalActionFailed,
    totalHardFailures: base.totalHardFailures,
    failureStats,
    evidenceAssessment,
    ...(firstFailureAnchor ? { firstFailureAnchor } : {}),
    ...(failureEvents.length > 0 ? { failureEvents } : {}),
    ...(omittedFailureCount > 0 ? { omittedFailureCount } : {}),
    ...(resolvedToolSourceIndex ? { toolSourceIndex: resolvedToolSourceIndex } : {}),
    ...(toolSourceHints ? { toolSourceHints } : {}),
    ...(toolSourceSnippets ? { toolSourceSnippets } : {}),
    ...(toolSourceOutlines ? { toolSourceOutlines } : {}),
    warnings: redactDiagnosticValue(base.warnings ?? [], redactor),
    preliminarySignals,
    rsiSuggestions,
    rsiShortNote,
    runs: enrichedRuns,
    ...(executionRecords.length ? { executionRecords } : {}),
    ...(decisionTraces.length ? { decisionTraces } : {}),
    hostLogs,
    redactionApplied: true
  };

  if (options.includeOfflineReport !== false) {
    bundle.offlineHandoffMarkdown = renderOfflineHandoffReport(bundle);
  }
  return sanitizeDiagnosticJson(bundle);
}

const formatIso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : 'unknown');

export function summarizeOfflineRsiShortNote(rsiSuggestions = []) {
  const list = Array.isArray(rsiSuggestions) ? rsiSuggestions : [];
  const top = list.find((item) => item && (item.shortNote || item.title || item.suggestion));
  if (!top) {
    return compactHandTypeLine('无需 RSI 改造：未发现可沉淀的系统性缺陷或路径异常。', HAND_TYPE_RSI_MAX_CHARS);
  }
  if (typeof top.shortNote === 'string' && top.shortNote.trim()) {
    return compactHandTypeLine(top.shortNote, HAND_TYPE_RSI_MAX_CHARS);
  }
  const dim = top.dimensionLabel || top.dimension || 'RSI';
  const body = top.title && top.suggestion
    ? `${dim}：${top.title}，${top.suggestion}`
    : `${dim}：${top.title || top.suggestion}`;
  return compactHandTypeLine(body, HAND_TYPE_RSI_MAX_CHARS);
}

const formatCompactTaxonomyCause = (taxonomy, events, bundle) => {
  const count = events.length;
  const firstEvt = events[0];
  if (taxonomy === FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR) {
    const toolPrefixes = [...new Set(events.map((e) => {
      const t = String(e?.tool ?? '').trim();
      return t.includes('.') ? t.split('.')[0] : t;
    }).filter(Boolean))];
    const ns = toolPrefixes[0] || 'schema';
    const isJson = events.some((e) => JSON_PARSE_ERROR_RE.test(String(e?.errorCode ?? '')));
    return `${ns}${isJson ? 'JSON解析' : '参数越界'}×${count}`;
  }
  if (taxonomy === FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE) {
    const isGbk = bundle?.evidenceAssessment?.shellEnvironmentDiagnostics?.windowsPythonEncodingFailureCount > 0
      || events.some((e) => WINDOWS_PYTHON_ENCODING_RE.test(`${e?.errorMessage ?? ''} ${e?.failureSummary ?? ''}`));
    if (isGbk) return `pythonGBK崩溃×${count}`;
    const cmd = firstEvt?.sanitizedArgs?.command || firstEvt?.command || 'shell';
    const exitPart = firstEvt?.exitCode !== undefined && firstEvt?.exitCode !== null ? `(exit=${firstEvt.exitCode})` : '';
    return `${cmd}${exitPart}×${count}`;
  }
  if (taxonomy === FAILURE_TAXONOMY.WEB_NETWORK_FAILURE) {
    return `联网失败×${count}`;
  }
  if (taxonomy === FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR) {
    return `输出超限×${count}`;
  }
  if (taxonomy === FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED) {
    return `策略拦截×${count}`;
  }
  if (taxonomy === FAILURE_TAXONOMY.LEASE_OR_SANDBOX_BLOCKED) {
    return `租约/沙箱拦截×${count}`;
  }
  return `${firstEvt?.errorCode || taxonomy}×${count}`;
};

const rankFailureTaxonomyGroups = (bundle) => {
  const allFailures = Array.isArray(bundle?.failureEvents) && bundle.failureEvents.length > 0
    ? bundle.failureEvents
    : (Array.isArray(bundle?.runs) ? bundle.runs : []).flatMap((r) =>
        Array.isArray(r?.failureEvents) && r.failureEvents.length > 0
          ? r.failureEvents
          : [
              ...(r?.actionFailures ?? []).filter((item) => !item?.expectedMiss),
              ...(r?.otherToolFailures ?? []).filter((item) => !item?.expectedMiss)
            ].map((item) => ({ ...item, ...classifyFailureTaxonomy(item) }))
      );
  const groups = new Map();
  for (const evt of allFailures) {
    const tax = evt?.taxonomy || classifyFailureTaxonomy(evt).taxonomy;
    const entry = groups.get(tax) ?? { taxonomy: tax, count: 0, firstSeq: Number.isInteger(evt?.sequence) ? evt.sequence : Number.MAX_SAFE_INTEGER, events: [] };
    entry.count += 1;
    if (Number.isInteger(evt?.sequence) && evt.sequence < entry.firstSeq) entry.firstSeq = evt.sequence;
    entry.events.push(evt);
    groups.set(tax, entry);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.firstSeq - b.firstSeq);
};

const detectOmittedPrimaryTaxonomyInShortRoot = (rootLine, bundle) => {
  const cleanRoot = String(rootLine ?? '').trim();
  if (!cleanRoot) return null;
  const byTax = bundle?.failureStats?.byTaxonomy;
  const rankedFromEvents = rankFailureTaxonomyGroups(bundle);
  let ranked = [];
  if (byTax && typeof byTax === 'object' && Object.keys(byTax).length >= 2) {
    ranked = Object.entries(byTax)
      .map(([taxonomy, count]) => ({
        taxonomy,
        count: Number(count) || 0,
        events: rankedFromEvents.find((g) => g.taxonomy === taxonomy)?.events ?? []
      }))
      .sort((a, b) => b.count - a.count);
  } else if (rankedFromEvents.length >= 2) {
    ranked = rankedFromEvents;
  }
  if (ranked.length < 2) return null;
  const [top, second] = ranked;
  if (!(top.count >= 2 && top.count > second.count)) return null;
  const lower = cleanRoot.toLowerCase();
  if (top.taxonomy === FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR) {
    const toolNamespaces = top.events
      .map((e) => String(e?.tool ?? '').trim())
      .flatMap((t) => t.includes('.') ? [t.toLowerCase(), t.split('.')[0].toLowerCase(), t.split('.')[1].toLowerCase()] : (t ? [t.toLowerCase()] : []))
      .filter((t) => t.length >= 3);
    const hasCue = /(?:schema|参数|字段|契约|越界|invalid_input|invalid_json)/iu.test(cleanRoot)
      || toolNamespaces.some((ns) => lower.includes(ns));
    return hasCue ? null : { taxonomy: top.taxonomy, count: top.count, label: formatCompactTaxonomyCause(top.taxonomy, top.events.length ? top.events : [{}], bundle) };
  }
  if (top.taxonomy === FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE) {
    const hasCue = /(?:shell|python|node|npm|cargo|command|命令|exit=|gbk|编码|超时)/iu.test(cleanRoot);
    return hasCue ? null : { taxonomy: top.taxonomy, count: top.count, label: formatCompactTaxonomyCause(top.taxonomy, top.events.length ? top.events : [{}], bundle) };
  }
  if (top.taxonomy === FAILURE_TAXONOMY.WEB_NETWORK_FAILURE) {
    const hasCue = /(?:web|联网|网络|403|404|超时|反爬|fetch|search)/iu.test(cleanRoot);
    return hasCue ? null : { taxonomy: top.taxonomy, count: top.count, label: formatCompactTaxonomyCause(top.taxonomy, top.events.length ? top.events : [{}], bundle) };
  }
  return null;
};

const summarizeOfflineFinalVerdict = (bundle) => {
  const runs = Array.isArray(bundle?.runs) ? bundle.runs : [];
  const signals = Array.isArray(bundle?.preliminarySignals) ? bundle.preliminarySignals : [];
  const signalCodes = new Set(signals.map((s) => s.code));
  const failedRun = [...runs].reverse().find((r) => r.taskFailed) ?? runs[runs.length - 1];
  const tf = failedRun?.taskFailed;
  const latestHardAction = [...runs]
    .reverse()
    .flatMap((r) => [
      ...(r.actionFailures ?? []).filter((item) => !item.expectedMiss),
      ...(r.otherToolFailures ?? []).filter((item) => !item.expectedMiss)
    ])[0];
  const evidence = bundle?.evidenceAssessment;

  if (evidence?.level === 'INSUFFICIENT') {
    return {
      nature: '证据不足（待补采原始失败事件，暂不可判定为可代码修复）',
      shortNote: compactHandTypeLine('证据不足：缺原始错误码与报错文本，请下钻补采后再定性。', HAND_TYPE_MAX_CHARS)
    };
  }

  const isTransportFailure = signalCodes.has('MODEL_OR_TRANSPORT_FAILURE')
    || Boolean(tf && (tf.httpStatus || tf.transportPhase || tf.transportCause));
  const hasDdaInternalFailure = signalCodes.has('SCOPE_VIOLATION')
    || signalCodes.has('LEASE_REVOKED')
    || signalCodes.has('VERIFICATION_FAILED')
    || signalCodes.has('SUBAGENT_FAILURE');

  if (isTransportFailure && !hasDdaInternalFailure) {
    const codePart = tf?.code ? `${tf.code}` : 'MODEL_TRANSPORT';
    const httpPart = tf?.httpStatus && !codePart.includes(String(tf.httpStatus)) ? `(${tf.httpStatus})` : '';
    const shortNote = compactHandTypeLine(
      `无需改代码：上游/网络异常${codePart}${httpPart}，稍后重试或切模型。`,
      HAND_TYPE_MAX_CHARS
    );
    return {
      nature: '不可代码修复（外部/网络/上游模型服务问题）',
      shortNote
    };
  }

  if ((signalCodes.has('APPROVAL_REJECTED') || signalCodes.has(FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED))
    && !hasDdaInternalFailure && !signalCodes.has('TASK_RUN_FAILED')
    && !signalCodes.has(FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE)
    && !signalCodes.has(FAILURE_TAXONOMY.WEB_NETWORK_FAILURE)
    && !signalCodes.has(FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION)) {
    return {
      nature: '不可代码修复（人工审批拒绝或受控策略拦截）',
      shortNote: compactHandTypeLine('无需改代码：触发审批拒绝或策略拦截，确认授权后重试。', HAND_TYPE_MAX_CHARS)
    };
  }

  if (signalCodes.has('SCOPE_VIOLATION') || signalCodes.has('LEASE_REVOKED')) {
    const detail = tf?.message || '作用域越界或租约被撤销';
    const phase = tf?.phase ? `(${tf.phase})` : '';
    return {
      nature: '可代码修复（DDA Runtime 权限/作用域或租约异常）',
      shortNote: compactHandTypeLine(`${tf?.code || 'SCOPE_VIOLATION'}${phase}：${detail}`, HAND_TYPE_MAX_CHARS)
    };
  }

  if (signalCodes.has('VERIFICATION_FAILED')) {
    const failedVerifications = runs.flatMap((r) => (r?.verifications ?? [])
      .filter((v) => !['PASS', 'PASSED', 'SUCCEEDED'].includes(String(v?.status ?? '').toUpperCase())));
    const vCodes = [...new Set(failedVerifications
      .flatMap((v) => (Array.isArray(v?.failureCodes) ? v.failureCodes : []))
      .filter((c) => typeof c === 'string' && c.trim()))];
    const codes = Array.isArray(tf?.failureCodes) && tf.failureCodes.length > 0
      ? tf.failureCodes.slice(0, 2).join('/')
      : (vCodes.length > 0 ? vCodes.slice(0, 2).join('/') : (tf?.code || 'VERIFICATION_FAILED'));
    const fallbackSummary = tf?.summary || failedVerifications[failedVerifications.length - 1]?.summary || '';
    const cmdPart = latestHardAction?.command ? `(${latestHardAction.command} exit=${latestHardAction.exitCode ?? 'n/a'})` : '';
    return {
      nature: '可代码修复（DDA 验收门禁或构建校验失败）',
      shortNote: compactHandTypeLine(`验收失败${codes}${cmdPart}${fallbackSummary ? `：${fallbackSummary}` : ''}`, HAND_TYPE_MAX_CHARS)
    };
  }

  if (signalCodes.has('SUBAGENT_FAILURE') || signalCodes.has('TASK_RUN_FAILED') || signalCodes.has('HOST_LOG_ERRORS')) {
    const code = tf?.code || (signalCodes.has('SUBAGENT_FAILURE') ? 'SUBAGENT_FAILURE' : 'HOST_LOG_ERROR');
    const phase = tf?.phase ? `@${tf.phase}` : '';
    const msg = tf?.message || tf?.summary || signals[0]?.summary || '运行异常终止';
    return {
      nature: '可代码修复（DDA Runtime / 宿主运行异常）',
      shortNote: compactHandTypeLine(`${code}${phase}：${msg}`, HAND_TYPE_MAX_CHARS)
    };
  }

  const allRunsCompletedCleanly = runs.length > 0
    && runs.every((r) => ['SUCCEEDED', 'COMPLETED'].includes(String(r?.state ?? '').toUpperCase()) && !r?.taskFailed);
  if (allRunsCompletedCleanly && !hasDdaInternalFailure && evidence?.webNetworkDiagnostics?.allChallengeFailures === true) {
    return {
      nature: '不可代码修复（外部站点 HTTP 403 反爬验证页，运行时已换源/降级自愈成功）',
      shortNote: compactHandTypeLine('无需改代码：外部站点返回403反爬验证页，已自动换源完成任务。', HAND_TYPE_MAX_CHARS)
    };
  }

  const rankedGroups = rankFailureTaxonomyGroups(bundle);
  if (rankedGroups.length >= 2 || (signalCodes.has('TOOL_OR_COMMAND_HARD_FAILURE') && (latestHardAction || rankedGroups.length > 0))) {
    if (rankedGroups.length >= 2) {
      const parts = rankedGroups.slice(0, 2).map((g) => formatCompactTaxonomyCause(g.taxonomy, g.events, bundle));
      const allHealed = allRunsCompletedCleanly && !hasDdaInternalFailure;
      const hasSchemaOrShell = rankedGroups.some((g) =>
        g.taxonomy === FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR
        || (g.taxonomy === FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE && bundle?.evidenceAssessment?.shellEnvironmentDiagnostics?.windowsPythonEncodingFailureCount > 0)
      );
      return {
        nature: hasSchemaOrShell
          ? (allHealed
              ? '可代码修复（任务已自纠完成；工具契约或子进程环境默认值可在 DDA 侧加固）'
              : '可代码修复（多因叠加：工具契约与子进程环境默认值可在 DDA 侧加固）')
          : '待核实是否可代码修复（多类命令/工具失败，可能是环境依赖、外部站点或 DDA 工具容错问题）',
        shortNote: compactHandTypeLine(`${parts.join('+')}${allHealed ? '，均已自纠' : ''}`, HAND_TYPE_MAX_CHARS)
      };
    }
    const onlyGroup = rankedGroups[0];
    if (onlyGroup?.taxonomy === FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR && allRunsCompletedCleanly) {
      return {
        nature: '可代码修复（任务已自纠完成；工具契约/promptSchema 可在 DDA 侧加固）',
        shortNote: compactHandTypeLine(`${formatCompactTaxonomyCause(onlyGroup.taxonomy, onlyGroup.events, bundle)}，已自纠`, HAND_TYPE_MAX_CHARS)
      };
    }
    if (onlyGroup?.taxonomy === FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE
      && bundle?.evidenceAssessment?.shellEnvironmentDiagnostics?.windowsPythonEncodingFailureCount > 0) {
      return {
        nature: allRunsCompletedCleanly
          ? '可代码修复（任务已自纠完成；win32 子进程默认 UTF-8 可在 DDA 侧加固）'
          : '可代码修复（win32 子进程 GBK 编码崩溃，DDA 侧可注入默认 UTF-8）',
        shortNote: compactHandTypeLine(`${formatCompactTaxonomyCause(onlyGroup.taxonomy, onlyGroup.events, bundle)}${allRunsCompletedCleanly ? '，已自纠' : ''}`, HAND_TYPE_MAX_CHARS)
      };
    }
    const cmd = latestHardAction?.command || latestHardAction?.tool || onlyGroup?.events?.[0]?.tool || 'command';
    const exitPart = latestHardAction?.exitCode !== undefined && latestHardAction?.exitCode !== null
      ? ` exit=${latestHardAction.exitCode}`
      : '';
    const httpPart = Number.isInteger(latestHardAction?.httpStatus) ? ` HTTP ${latestHardAction.httpStatus}` : '';
    const errPart = latestHardAction?.errorCode ? ` ${latestHardAction.errorCode}` : '';
    const sumPart = latestHardAction?.failureSummary || latestHardAction?.message
      ? `：${latestHardAction.failureSummary || latestHardAction.message}`
      : '';
    return {
      nature: '待核实是否可代码修复（命令/工具执行失败，可能是环境依赖、外部站点或 DDA 工具容错问题）',
      shortNote: compactHandTypeLine(`${cmd}${exitPart}${httpPart}${errPart}${sumPart}`, HAND_TYPE_MAX_CHARS)
    };
  }

  if (signalCodes.has('RUN_STILL_LIVE_OR_CRASHED')) {
    return {
      nature: '可代码修复或进程异常中断（任务未落盘终态事件）',
      shortNote: compactHandTypeLine(`停在${failedRun?.state || 'RUNNING'}未写终态，疑似崩溃或卡死。`, HAND_TYPE_MAX_CHARS)
    };
  }

  return {
    nature: '未发现明确失败（不可判定为代码缺陷）',
    shortNote: compactHandTypeLine('无需改代码：未见显式失败码，请补截图或用深度定位。', HAND_TYPE_MAX_CHARS)
  };
};

const formatFailureEventLine = (item) => {
  const cmdPart = item.sanitizedArgs?.command
    ? ` \`${item.sanitizedArgs.command}${Array.isArray(item.sanitizedArgs.args) && item.sanitizedArgs.args.length ? ` ${item.sanitizedArgs.args.slice(0, 6).join(' ')}` : ''}\``
    : item.command
      ? ` \`${item.command}${Array.isArray(item.args) && item.args.length ? ` ${item.args.slice(0, 6).join(' ')}` : ''}\``
      : '';
  const urlPart = item.sanitizedArgs?.url || item.url ? ` url=\`${item.sanitizedArgs?.url || item.url}\`` : '';
  const queryPart = !urlPart && (item.sanitizedArgs?.query || item.query) ? ` query=\`${item.sanitizedArgs?.query || item.query}\`` : '';
  const taxPart = item.taxonomy ? `[${item.taxonomy}] ` : '';
  const seqPart = Number.isInteger(item.sequence) ? `seq=${item.sequence} ` : '';
  const exitPart = item.exitCode !== undefined && item.exitCode !== null ? `exit=${item.exitCode} ` : '';
  const httpPart = Number.isInteger(item.httpStatus) ? `http=${item.httpStatus} ` : '';
  const causePart = item.causeCode ? `cause=\`${item.causeCode}\` ` : '';
  const timeoutPart = item.timedOut === true ? `timedOut=true${Number.isInteger(item.timeoutMs) ? `(${item.timeoutMs}ms)` : ''} ` : '';
  const circuitPart = item.circuitBroken === true ? 'circuitBroken=true ' : '';
  const codePart = `code=\`${item.errorCode || item.decisionReason || item.outcomeClass || 'UNKNOWN'}\``;
  const msgPart = item.errorMessage || item.failureSummary || item.message
    ? `：${item.errorMessage || item.failureSummary || item.message}`
    : '';
  return `  - ${taxPart}${seqPart}\`${item.tool || 'unknown'}\`${cmdPart}${urlPart}${queryPart} -> ${exitPart}${httpPart}${causePart}${timeoutPart}${circuitPart}${codePart}${msgPart}`;
};

export function renderOfflineHandoffReport(bundle) {
  if (!bundle || typeof bundle !== 'object') return '';
  const lines = [];
  const thread = bundle.thread;
  const runs = Array.isArray(bundle.runs) ? bundle.runs : [];
  const latestRun = runs[runs.length - 1];
  const env = bundle.environment ?? {};
  const failureStats = bundle.failureStats;
  const evidence = bundle.evidenceAssessment;

  lines.push('# DDA 任务原始脱敏诊断摘要（离线采集）');
  lines.push('');
  lines.push('## 1. 任务与环境信息');
  lines.push(`- **任务标题**：${thread?.title || '未命名任务'}`);
  if (bundle.threadId) lines.push(`- **Thread ID**：\`${bundle.threadId}\``);
  lines.push(`- **工作区**：${thread?.workspaceLabel || '未绑定项目'}`);
  lines.push(`- **Run 数量**：${runs.length}（${runs.map((r) => `\`${r.runId}\`[${r.state}]`).join(' -> ') || '无'}）`);
  if (latestRun?.modelRoute?.model) {
    lines.push(`- **模型路由**：${latestRun.modelRoute.provider || 'unknown'} / \`${latestRun.modelRoute.model}\`${latestRun.modelRoute.protocol ? ` (${latestRun.modelRoute.protocol})` : ''}`);
  }
  const versionLabel = env.versionMismatch
    ? `目标任务 v${env.targetAppVersion || env.appVersion || 'unknown'}（当前宿主 v${env.hostAppVersion}）`
    : (env.appVersion ? `v${env.appVersion}` : 'unknown');
  lines.push(`- **环境**：${env.platform || 'unknown'} · Node ${env.nodeVersion || 'unknown'} · 版本 ${versionLabel} · 通道 \`${env.releaseChannel || 'unknown'}\`${env.runtimeBuildId ? ` · Build \`${env.runtimeBuildId}\`` : ''}`);
  if (failureStats) {
    const taxStr = failureStats.byTaxonomy
      ? Object.entries(failureStats.byTaxonomy).map(([k, v]) => `${k}=${v}`).join(', ')
      : '无';
    lines.push(`- **失败口径统计**：hardFailureCount=${failureStats.hardFailureCount}（ActionFailed=${failureStats.actionFailedCount}，未配对工具失败=${failureStats.unmatchedToolFailureCount}，预期未命中=${failureStats.expectedMissCount}${failureStats.degradedFallbackCount ? `，自动降级成功=${failureStats.degradedFallbackCount}` : ''}，策略拦截=${failureStats.policyBlockCount}；分类：${taxStr}）`);
  }
  if (evidence) {
    lines.push(`- **证据充分度**：\`${evidence.level}\`（有明确报错明细 ${evidence.eventsWithErrorDetail}/${evidence.totalFailureEvents}）`);
  }
  if (bundle.firstFailureAnchor) {
    const anchor = bundle.firstFailureAnchor;
    const seqPart = Number.isInteger(anchor.sequence) ? `seq=${anchor.sequence} ` : '';
    const codePart = anchor.errorCode ? `code=\`${anchor.errorCode}\` ` : '';
    lines.push(`- **首因锚点（Patient Zero）**：\`${anchor.runId}\` ${seqPart}\`${anchor.tool || anchor.kind}\` ${codePart}— ${anchor.summary}`);
  }

  lines.push('');
  lines.push('## 2. 诊断告警与证据门禁');
  const warningLines = [];
  if (Array.isArray(bundle.warnings)) {
    for (const warning of bundle.warnings) warningLines.push(`- ${warning}`);
  }
  if (env.sourceDriftWarning) {
    warningLines.push(`- **[版本/源码漂移提示]** ${env.sourceDriftWarning}`);
  }
  if (evidence?.level === 'INSUFFICIENT') {
    warningLines.push('- **[证据不足门禁]** 未拿到硬失败事件的原始错误码或报错文本，暂禁止判定为「可代码修复」；请先调用 `diagnostics.get_event_detail` 补采。');
  }
  if (Array.isArray(evidence?.missingEvidence)) {
    for (const item of evidence.missingEvidence.slice(0, 4)) {
      warningLines.push(`- 缺失证据：${item}`);
    }
  }
  if (warningLines.length > 0) {
    lines.push(...warningLines);
  } else {
    lines.push('- 无异常诊断告警。');
  }

  lines.push('');
  lines.push('## 3. 自动初筛信号');
  if (Array.isArray(bundle.preliminarySignals) && bundle.preliminarySignals.length > 0) {
    for (const sig of bundle.preliminarySignals) {
      lines.push(`- **[${sig.severity}] \`${sig.code}\`**${sig.runId ? ` (\`${sig.runId}\`)` : ''}：${sig.summary}`);
    }
  } else {
    lines.push('- 未检测到显式失败信号（任务可能正常结束，或失败发生在持久化轨迹之外的桌面/前端层）。');
  }

  lines.push('');
  lines.push('## 4. 各次运行关键事实');
  for (const run of runs) {
    lines.push(`### Run \`${run.runId}\`（状态：\`${run.state}\`${run.supersededBy ? `，已被 \`${run.supersededBy}\` 续跑接替` : ''}）`);
    lines.push(`- 时间：${formatIso(run.firstEventAtMs)} ~ ${formatIso(run.lastEventAtMs)}（事件数 ${run.eventCount}，最新 seq=${run.latestSequence}）`);
    if (run.goalPreview) {
      lines.push(`- 任务目标摘录：${run.goalPreview.replace(/\s+/gu, ' ').slice(0, 220)}`);
    }
    if (run.taskFailed) {
      const tf = run.taskFailed;
      lines.push(`- **终态报错**：\`${tf.code || 'UNKNOWN'}\`${tf.phase ? ` @ phase=\`${tf.phase}\`` : ''}${tf.httpStatus ? ` (HTTP ${tf.httpStatus})` : ''}${tf.transportCause ? ` transport=${tf.transportCause}` : ''}`);
      if (tf.message) lines.push(`  - message: ${tf.message}`);
      if (tf.summary) lines.push(`  - summary: ${tf.summary}`);
      if (Array.isArray(tf.failureCodes) && tf.failureCodes.length > 0) {
        lines.push(`  - failureCodes: ${tf.failureCodes.map((c) => `\`${c}\``).join(', ')}`);
      }
      if (tf.nextAction) lines.push(`  - nextAction: \`${tf.nextAction}\``);
    }
    if (run.continuation?.failureCode) {
      lines.push(`- **续跑快照**：\`${run.continuation.failureCode}\` @ phase=\`${run.continuation.failurePhase || 'unknown'}\`, round=${run.continuation.failedRound}${run.continuation.failureDetail ? ` — ${run.continuation.failureDetail}` : ''}`);
    }
    const runFailures = Array.isArray(run.failureEvents) && run.failureEvents.length > 0
      ? run.failureEvents
      : [
          ...(run.actionFailures ?? []).filter((item) => !item.expectedMiss),
          ...(run.otherToolFailures ?? []).filter((item) => !item.expectedMiss)
        ];
    if (runFailures.length > 0) {
      lines.push(`- **工具/命令失败明细（${runFailures.length} 次）**：`);
      for (const item of runFailures.slice(0, 10)) {
        lines.push(formatFailureEventLine(item));
      }
    }
    if (Array.isArray(run.processLogs) && run.processLogs.length > 0) {
      for (const proc of run.processLogs.slice(0, 3)) {
        const snippet = proc.stderrTail || proc.stdoutTail;
        if (!snippet) continue;
        lines.push(`- **进程日志摘录**（\`${proc.command || 'cmd'}\` exit=${proc.exitCode ?? 'n/a'} digest=\`${proc.outputDigest.slice(0, 20)}\`）：`);
        lines.push('```text');
        lines.push(boundTail(snippet, 600));
        lines.push('```');
      }
    }
  }

  const hostEntries = bundle.hostLogs?.entries ?? [];
  const topFailureEvents = Array.isArray(bundle.failureEvents) ? bundle.failureEvents : [];
  lines.push('');
  lines.push(`## 5. 关联宿主日志与脱敏最小复现线索`);
  if (hostEntries.length > 0) {
    lines.push(`- 关联宿主日志（desktop / runtime，已脱敏，共 ${hostEntries.length} 条）：`);
    lines.push('```text');
    for (const entry of hostEntries.slice(-25)) {
      lines.push(`[${entry.file}] [${formatIso(entry.timestampMs)}] [${entry.level}] (${entry.correlation}) ${entry.text}`);
    }
    lines.push('```');
  } else {
    lines.push('- 关联宿主日志：未命中对应时间窗/Run ID 的 ERROR/WARN 记录。');
  }
  if (topFailureEvents.length > 0) {
    lines.push('- 脱敏最小复现样本（前 3 条失败事件）：');
    lines.push('```json');
    lines.push(JSON.stringify(
      topFailureEvents.slice(0, 3).map((evt) => ({
        runId: evt.runId,
        sequence: evt.sequence,
        tool: evt.tool,
        taxonomy: evt.taxonomy,
        ...(evt.sanitizedArgs ? { sanitizedArgs: evt.sanitizedArgs } : {}),
        ...(evt.errorCode ? { errorCode: evt.errorCode } : {}),
        ...(evt.causeCode ? { causeCode: evt.causeCode } : {}),
        ...(evt.timedOut === true ? { timedOut: true } : {}),
        ...(Number.isInteger(evt.timeoutMs) ? { timeoutMs: evt.timeoutMs } : {}),
        ...(Number.isInteger(evt.httpDurationMs) && evt.httpDurationMs >= 0 ? { httpDurationMs: evt.httpDurationMs } : {}),
        ...(Number.isInteger(evt.redirectHops) && evt.redirectHops >= 1 ? { redirectHops: evt.redirectHops } : {}),
        ...(evt.circuitBroken === true ? { circuitBroken: true } : {}),
        ...(evt.decisionReason ? { decisionReason: evt.decisionReason } : {}),
        ...(Number.isInteger(evt.httpStatus) ? { httpStatus: evt.httpStatus } : {}),
        ...(evt.exitCode !== undefined && evt.exitCode !== null ? { exitCode: evt.exitCode } : {}),
        ...(evt.errorMessage ? { errorMessage: evt.errorMessage } : {})
      })),
      null,
      2
    ));
    lines.push('```');
  }

  const rsiSuggestions = Array.isArray(bundle.rsiSuggestions) && bundle.rsiSuggestions.length > 0
    ? bundle.rsiSuggestions
    : deriveRsiSuggestions({
        runs,
        preliminarySignals: bundle.preliminarySignals,
        executionRecords: bundle.executionRecords,
        hostLogs: bundle.hostLogs,
        failureEvents: topFailureEvents
      });
  lines.push('');
  lines.push('## 6. RSI 改进建议（递归自我改进，离线初筛）');
  if (rsiSuggestions.length > 0) {
    lines.push('> 说明：以下建议面向 DDA Agent Harness 防复发与系统性演进（区别于本次单点 Bug 修复）；严格只读输出，任何策略/Skill/代码改动均需人工审阅与验证后落地。');
    for (const item of rsiSuggestions) {
      lines.push(`- **[${item.priority}] [${item.dimensionLabel || item.dimension}] ${item.title}**：${item.suggestion}`);
      if (item.targetSurface) lines.push(`  - 目标改造面：${item.targetSurface}`);
      if (item.verificationProbe) lines.push(`  - 最小验证探针：${item.verificationProbe}`);
    }
  } else {
    lines.push('- 暂无高置信度系统性 RSI 演进建议。');
  }

  const verdict = summarizeOfflineFinalVerdict(bundle);
  const rsiShortNote = typeof bundle.rsiShortNote === 'string' && bundle.rsiShortNote.trim()
    ? compactHandTypeLine(bundle.rsiShortNote, HAND_TYPE_RSI_MAX_CHARS)
    : summarizeOfflineRsiShortNote(rsiSuggestions);
  lines.push('');
  lines.push('## 最终结论（手打速记版）');
  lines.push(`- **问题性质**：${verdict.nature}`);
  lines.push(`- **手打定位结论**：${verdict.shortNote}`);
  lines.push(`- **手打 RSI 改进**：${rsiShortNote}`);

  return lines.join('\n');
}

const INTERNAL_META_FOOTNOTE_PATTERNS = [
  /^[（(]字数核对[：:][^\r\n]*[）)]\s*$/gmu,
  /^[（(]本次诊断的子\s*Agent\s*初筛另给出[^\r\n]*[）)]\s*$/gmu
];

const VERIFIER_IGNORED_IDENTIFIERS = new Set([
  'true', 'false', 'null', 'undefined', 'string', 'number', 'boolean', 'object', 'array',
  'errorCode', 'httpStatus', 'causeCode', 'durationMs', 'httpDurationMs', 'redirectHops',
  'timedOut', 'timeoutMs', 'circuitBroken', 'aborted', 'exitCode', 'threadId', 'runId',
  'sequence', 'seq', 'eventId', 'toolCallId', 'sanitizedArgs', 'failureStats',
  'evidenceAssessment', 'toolSourceIndex', 'toolSourceHints', 'toolSourceSnippets',
  'toolSourceOutlines', 'firstFailureAnchor', 'hardFailureCount', 'actionFailedCount',
  'unmatchedToolFailureCount', 'expectedMissCount', 'policyBlockCount', 'degradedFallbackCount',
  'modifiedSinceRunFiles', 'sourceDriftDetected', 'versionMismatch', 'handoffMarkdown',
  'offlineHandoffMarkdown', 'rsiSuggestions', 'rsiShortNote', 'nextAction', 'decisionReason',
  'neighborSummary', 'stderrTail', 'stdoutTail', 'outputDigest', 'promptDigest', 'reasoningDigest',
  'workspaceRoot', 'workspaceLabel', 'modelId', 'modelTier', 'depth', 'symptom', 'status', 'code',
  'message', 'summary', 'taxonomy', 'phase', 'reason', 'retry', 'json', 'markdown'
]);

const CITATION_FILE_RE = /`((?:runtime|desktop|packages|entry|gateway|linux-cli|offloop|contracts|src)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+)(?::(\d+)(?:-(\d+))?)?`/gu;
const CODE_FILE_EXT_RE = /\.(?:mjs|cjs|js|ts|tsx|ets|rs|py)$/iu;
const MISSING_OR_NEW_LINE_RE = /(?:不存在|缺失|未找到|已删|删除|移除|已移除|已退役|退役|残留|历史|旧版|保留|新增|新建|拟增|建议增加|可增加|\bENOENT\b|not\s+found|missing|does\s+not\s+exist|\bdeleted\b|\bremoved\b|\bretired\b)/iu;
const BACKTICK_IDENT_RE = /`([A-Za-z_$][A-Za-z0-9_$]{3,60})(\(\))?`/gu;
const SYMBOL_CUE_RE = /(?:函数|方法|类|符号|回调|钩子|function|method|handler|class|symbol|中|内|里的|处)/iu;

const classifyFixabilityPolarity = (line) => {
  const clean = String(line ?? '').trim();
  if (!clean) return 'UNKNOWN';
  if (/证据不足|待补采/u.test(clean)) return 'INSUFFICIENT';
  if (/不可代码修复|无需改代码|历史旧版/u.test(clean)) return 'NON_FIXABLE';
  if (/可代码修复/u.test(clean)) return 'FIXABLE';
  return 'UNKNOWN';
};

/**
 * Deterministic code-fact grounding verifier checking cited files, line ranges,
 * function/symbol names, duplicate already-implemented capabilities, and Section 3
 * vs Final Conclusion verdict consistency against the actual local workspace.
 */
export function verifyDiagnosisReportGrounding(markdown, { workspaceCwd, bundle = {} } = {}) {
  const text = typeof markdown === 'string' ? markdown : '';
  const result = {
    checked: false,
    unverifiedFiles: [],
    outOfRangeCitations: [],
    unverifiedSymbols: [],
    duplicateCapabilities: [],
    platformMismatches: [],
    sectionVerdictMismatch: false,
    issues: [],
    needsRepair: false
  };
  if (!text.trim()) return result;

  // Check Section 3 vs Final Conclusion fixability polarity consistency even without a workspace.
  const sec3FixLine = /^-\s*\*\*可修复性判定\*\*[：:]\s*([^\r\n]+)/mu.exec(text)?.[1] ?? '';
  const finalFixLine = /^-\s*\*\*问题性质\*\*[：:]\s*([^\r\n]+)/mu.exec(text)?.[1] ?? '';
  const sec3Pol = classifyFixabilityPolarity(sec3FixLine);
  const finalPol = classifyFixabilityPolarity(finalFixLine);
  if (sec3Pol !== 'UNKNOWN' && finalPol !== 'UNKNOWN' && sec3Pol !== finalPol) {
    result.sectionVerdictMismatch = true;
    result.issues.push(`第 3 节「可修复性判定」(${sec3Pol}) 与末尾「问题性质」(${finalPol}) 口径冲突`);
  }

  const root = typeof workspaceCwd === 'string' ? workspaceCwd.trim() : '';
  let workspaceValid = false;
  if (root) {
    try {
      workspaceValid = existsSync(root) && statSync(root).isDirectory();
    } catch {
      workspaceValid = false;
    }
  }
  result.checked = workspaceValid;

  if (workspaceValid) {
    const fileCache = new Map();
    const loadFileInfo = (relPath) => {
      if (fileCache.has(relPath)) return fileCache.get(relPath);
      const fullPath = join(root, relPath);
      let info = null;
      try {
        if (existsSync(fullPath)) {
          const st = statSync(fullPath);
          if (st.isFile() && st.size <= 1_048_576) {
            const content = readFileSync(fullPath, 'utf8');
            info = { content, totalLines: content.split(/\r?\n/u).length };
          } else if (st.isFile()) {
            info = { content: null, totalLines: null };
          }
        }
      } catch {
        info = null;
      }
      fileCache.set(relPath, info);
      return info;
    };

    const seenMissingFiles = new Set();
    const seenOutOfRange = new Set();
    const seenMissingSymbols = new Set();

    const lines = text.split(/\r?\n/u);
    for (const rawLine of lines) {
      const isMissingOrNew = MISSING_OR_NEW_LINE_RE.test(rawLine);
      CITATION_FILE_RE.lastIndex = 0;
      const lineFiles = [];
      let fileMatch;
      while ((fileMatch = CITATION_FILE_RE.exec(rawLine)) !== null) {
        const relPath = fileMatch[1];
        if (/[*<>]|\.\.\./u.test(relPath)) continue;
        const startLine = fileMatch[2] ? Number(fileMatch[2]) : undefined;
        const endLine = fileMatch[3] ? Number(fileMatch[3]) : undefined;
        const info = loadFileInfo(relPath);
        if (!info) {
          if (!isMissingOrNew && !seenMissingFiles.has(relPath)) {
            seenMissingFiles.add(relPath);
            result.unverifiedFiles.push(relPath);
            result.issues.push(`引用了工作区中不存在的文件：\`${relPath}\``);
          }
          continue;
        }
        lineFiles.push({ relPath, info });
        if (info.totalLines !== null && startLine !== undefined) {
          const invalid = startLine < 1 || startLine > info.totalLines || (endLine !== undefined && (endLine < startLine || endLine > info.totalLines));
          const rangeKey = `${relPath}:${startLine}${endLine ? `-${endLine}` : ''}`;
          if (invalid && !seenOutOfRange.has(rangeKey)) {
            seenOutOfRange.add(rangeKey);
            const citedLine = endLine !== undefined && endLine > info.totalLines ? endLine : startLine;
            result.outOfRangeCitations.push({ file: relPath, citedLine, totalLines: info.totalLines });
            result.issues.push(`文件 \`${relPath}\` 引用行号越界（引用 ${rangeKey}，实际共 ${info.totalLines} 行）`);
          }
        }
      }

      // Check unambiguous single-file line-range references like "第 500-520 行" / "lines 500-520".
      const uniqueCodeFiles = [...new Map(lineFiles.filter((f) => CODE_FILE_EXT_RE.test(f.relPath)).map((f) => [f.relPath, f])).values()];
      if (uniqueCodeFiles.length === 1 && uniqueCodeFiles[0].info.totalLines !== null) {
        const { relPath, info } = uniqueCodeFiles[0];
        const explicitRange = /(?:lines?\s+|第\s*)(\d{1,6})(?:\s*[-–—~到至]\s*(\d{1,6}))?\s*行?/iu.exec(rawLine);
        if (explicitRange && !/\.(?:mjs|cjs|js|ts|tsx|ets|rs|py):\d+/u.test(rawLine.slice(Math.max(0, explicitRange.index - 20), explicitRange.index + 8))) {
          const s = Number(explicitRange[1]);
          const e = explicitRange[2] ? Number(explicitRange[2]) : s;
          if (s >= 1 && (s > info.totalLines || e > info.totalLines)) {
            const key = `${relPath}:${s}-${e}`;
            if (!seenOutOfRange.has(key)) {
              seenOutOfRange.add(key);
              result.outOfRangeCitations.push({ file: relPath, citedLine: e > info.totalLines ? e : s, totalLines: info.totalLines });
              result.issues.push(`文件 \`${relPath}\` 引用行号越界（引用 ${s}-${e} 行，实际共 ${info.totalLines} 行）`);
            }
          }
        }
      }

      // Verify backticked function/symbol claims on lines referencing exactly one existing code file.
      if (!isMissingOrNew && uniqueCodeFiles.length === 1 && uniqueCodeFiles[0].info.content) {
        const { relPath, info } = uniqueCodeFiles[0];
        const hasSymbolCue = SYMBOL_CUE_RE.test(rawLine);
        BACKTICK_IDENT_RE.lastIndex = 0;
        let idMatch;
        while ((idMatch = BACKTICK_IDENT_RE.exec(rawLine)) !== null) {
          const ident = idMatch[1];
          const hasParens = Boolean(idMatch[2]);
          if (!hasParens && !hasSymbolCue) continue;
          if (VERIFIER_IGNORED_IDENTIFIERS.has(ident)) continue;
          if (/^[A-Z0-9_]+$/u.test(ident)) continue;
          const fullToken = rawLine.slice(Math.max(0, idMatch.index - 1), idMatch.index + idMatch[0].length + 1);
          if (fullToken.includes('/') || fullToken.includes('.')) continue;
          if (info.content.includes(ident)) continue;
          const symKey = `${relPath}::${ident}`;
          if (seenMissingSymbols.has(symKey)) continue;
          seenMissingSymbols.add(symKey);
          let availableSymbols = [];
          try {
            const parsed = extractCodeStructure(info.content, relPath, { maxSymbols: 40 });
            availableSymbols = parsed.symbols.slice(0, 8).map((s) => s.name);
          } catch {
            availableSymbols = [];
          }
          result.unverifiedSymbols.push({ file: relPath, symbol: ident, availableSymbols });
          result.issues.push(`文件 \`${relPath}\` 中未找到引用符号 \`${ident}\`${availableSymbols.length ? `（可用符号示例：${availableSymbols.join(', ')}）` : ''}`);
        }
      }
    }

    // Duplicate already-implemented capability checks against actual local runtime files.
    const sec6Start = text.search(/^##\s*6\./mu);
    const finalStart = text.search(/^##\s*最终结论/mu);
    const proposalText = [
      sec6Start >= 0 ? text.slice(sec6Start, finalStart > sec6Start ? finalStart : undefined) : '',
      finalStart >= 0 ? (/- \*\*手打\s*RSI\s*改进\*\*[^\r\n]*/u.exec(text.slice(finalStart))?.[0] ?? '') : ''
    ].join('\n');

    if (proposalText.trim()) {
      const controlledToolsInfo = loadFileInfo('runtime/src/controlled-tools.mjs');
      if (controlledToolsInfo?.content?.includes('cacheableLookupResult')) {
        const proposesSingleUrlNegCache = /(?:新增|增加|补充|加入|写入|记|补)(?:.{0,12})?(?:单\s*URL|URL\s*级)?负缓存/u.test(proposalText)
          && !/同域|跨\s*URL|同主机|domain|host/iu.test(proposalText);
        if (proposesSingleUrlNegCache) {
          result.duplicateCapabilities.push('controlled-tools.mjs 已实现单 URL 负缓存（cacheableLookupResult），不应重复提议');
          result.issues.push('RSI 建议重复提议了已存在的单 URL 负缓存能力（`cacheableLookupResult`）');
        }
      }
      if (controlledToolsInfo?.content?.includes('perUrlFailureThreshold')) {
        const proposesSingleUrlBreaker = /(?:新增|增加|补充|缺失|缺乏|无)(?:.{0,12})?(?:web\.fetch|单\s*URL|同\s*URL)(?:.{0,10})?熔断/iu.test(proposalText)
          && !/同域|跨\s*URL|同主机|domain|host/iu.test(proposalText);
        if (proposesSingleUrlBreaker) {
          result.duplicateCapabilities.push('controlled-tools.mjs 已实现 web.fetch 同 URL 熔断（perUrlFailureThreshold），不应重复提议');
          result.issues.push('RSI 建议重复提议了已存在的同 URL 熔断能力（`perUrlFailureThreshold`）');
        }
      }
      const wiringInfo = loadFileInfo('runtime/src/host/task-workspace-wiring.mjs');
      const evidence = bundle?.evidenceAssessment;
      if (wiringInfo?.content?.includes('buildActionOutcomeFields')
        && ((evidence?.historicalDigestOnlyCount ?? 0) > 0 || (evidence?.historicalLegacyOutcomeCount ?? 0) > 0)) {
        const proposesMissingErrorCode = /(?:新增|补齐|透出|缺失|丢失)(?:.{0,12})?(?:errorCode|httpStatus|错误码)(?:.{0,10})?(?:落盘|字段)?/iu.test(proposalText)
          && !/(?:历史旧版|旧构建|已实现|已具备)/u.test(proposalText);
        if (proposesMissingErrorCode) {
          result.duplicateCapabilities.push('task-workspace-wiring.mjs 的 buildActionOutcomeFields 已落盘 errorCode/httpStatus，旧轨迹缺字段属历史版本');
          result.issues.push('报告将旧版历史轨迹缺字段误提议为当前源码缺失 `errorCode/httpStatus` 落盘');
        }
      }
      // Guard B: Duplicate inline allowedKeys proposal for TOOL_INVALID_INPUT when task-runner.mjs already enriches model-facing message.
      const taskRunnerInfo = loadFileInfo('runtime/src/plugins/task-runner.mjs');
      if (taskRunnerInfo?.content?.includes('buildToolInputSchemaGuidance')) {
        const proposesInlineAllowed = /(?:validateValue|tool-registry\.mjs|TOOL_INVALID_INPUT)[^\n。；]{0,120}(?:内联|拼接|自带|附带|补)[^\n。；]{0,30}(?:allowed|合法字段|allowedKeys)/iu.test(proposalText)
          && !/(?:buildToolInputSchemaGuidance|task-runner\.mjs|promptSchema|字段别名)/iu.test(proposalText);
        if (proposesInlineAllowed) {
          result.duplicateCapabilities.push('plugins/task-runner.mjs 的 buildToolInputSchemaGuidance 已在回传模型的 TOOL_INVALID_INPUT message 中内联 allowed=[...] 与 minimalExample；RSI 应聚焦 promptSchema 嵌套字段可见性或工具 schema/Builder 别名对齐');
          result.issues.push('RSI 建议重复提议在 `tool-registry.mjs` 的 `validateValue` 中内联 `allowed:`（`runtime/src/plugins/task-runner.mjs` 的 `buildToolInputSchemaGuidance` 已在回传模型的 `output.message` 中内联 `allowed=[...]` 与 `minimalExample`）');
        }
      }
    }

    // Guard A: Wrong-platform executor attribution (win32 / WINDOWS_FULL_LOCAL uses RestrictedWindowsExecutor, not Linux-only platform/executor.mjs).
    const hasExplicitEnvPlatform = Boolean(bundle?.environment?.platform || bundle?.environment?.releaseChannel);
    const isWinTarget = hasExplicitEnvPlatform && isWindowsPlatformContext(bundle?.environment);
    const winExecInfo = loadFileInfo('runtime/src/restricted-windows-executor.mjs');
    if (isWinTarget && winExecInfo?.content) {
      const citesLinuxExecutorAsActive = /`?runtime\/src\/platform\/executor\.mjs`?|\bexecutionEnv\b/iu.test(text);
      const citesWinExecutor = /restricted-windows-executor\.mjs|\bsafeEnvironment\b|\bRestrictedWindowsExecutor\b/iu.test(text);
      if (citesLinuxExecutorAsActive && !citesWinExecutor) {
        const msg = '目标任务运行于 win32 / WINDOWS_FULL_LOCAL，实际走 `runtime/src/restricted-windows-executor.mjs` (`safeEnvironment`)，`runtime/src/platform/executor.mjs` (`LinuxPosixExecutor` / `executionEnv`) 仅用于 LINUX_CLI';
        result.platformMismatches.push(msg);
        result.issues.push(msg);
      }
    }
  }

  result.needsRepair = result.unverifiedFiles.length > 0
    || result.outOfRangeCitations.length > 0
    || result.unverifiedSymbols.length > 0
    || result.duplicateCapabilities.length > 0
    || result.platformMismatches.length > 0
    || result.sectionVerdictMismatch;
  return result;
}

/**
 * Deterministic 0..100 quality rubric for DDA task diagnosis reports.
 */
export function scoreDiagnosisReportRubric(markdown, bundle = {}, grounding = {}) {
  const text = typeof markdown === 'string' ? markdown.trim() : '';
  const deductions = [];
  const deduct = (code, points, reason) => {
    deductions.push({ code, points, reason });
  };
  let score = 100;
  if (!text) {
    return { score: 0, grade: 'NEEDS_IMPROVEMENT', deductions: [{ code: 'EMPTY_REPORT', points: 100, reason: '报告为空' }] };
  }

  const numberedHeadings = [...text.matchAll(/^#{2,3}\s+(\d+)\.\s+/gmu)].map((m) => Number(m[1]));
  const hasAllCoreSections = [1, 2, 3, 4, 5, 6].every((n) => numberedHeadings.includes(n));
  const hasFinalSection = /^##\s*最终结论/mu.test(text);
  if (!hasAllCoreSections || !hasFinalSection) {
    const pts = !hasFinalSection && !hasAllCoreSections ? 15 : 8;
    score -= pts;
    deduct('MISSING_SECTIONS', pts, '缺少 1..6 连续章节或最终结论（手打速记版）');
  }

  if (grounding?.sectionVerdictMismatch) {
    score -= 12;
    deduct('VERDICT_MISMATCH', 12, '第 3 节可修复性判定与末尾问题性质矛盾');
  }

  const evidence = bundle?.evidenceAssessment;
  if (evidence?.level === 'INSUFFICIENT') {
    const claimsFixable = /(?:\*\*问题性质\*\*[：:]\s*\*?\*?可代码修复|\*\*可修复性判定\*\*[：:]\s*\*?\*?可代码修复)/u.test(text);
    if (claimsFixable) {
      score -= 20;
      deduct('EVIDENCE_GATE_VIOLATION', 20, '证据不足（INSUFFICIENT）时仍判定为可代码修复');
    }
  }

  const unverifiedCount = (grounding?.unverifiedFiles?.length ?? 0)
    + (grounding?.unverifiedSymbols?.length ?? 0)
    + (grounding?.outOfRangeCitations?.length ?? 0);
  if (unverifiedCount > 0) {
    const pts = Math.min(20, unverifiedCount * 6);
    score -= pts;
    deduct('UNVERIFIED_CODE_CITATIONS', pts, `存在 ${unverifiedCount} 处未核实的文件/符号/行号引用`);
  }

  if ((grounding?.duplicateCapabilities?.length ?? 0) > 0) {
    score -= 10;
    deduct('DUPLICATE_CAPABILITY_PROPOSAL', 10, '重复提议了当前源码中已存在的能力');
  }

  if ((grounding?.platformMismatches?.length ?? 0) > 0) {
    score -= 12;
    deduct('WRONG_PLATFORM_EXECUTOR', 12, 'Windows 任务误归因于 Linux-only 的 platform/executor.mjs');
  }

  const hardFailures = bundle?.failureStats?.hardFailureCount ?? bundle?.totalHardFailures ?? 0;
  if (hardFailures > 0) {
    const citesSeqOrCode = /\bseq\s*=\s*\d+|\b[A-Z][A-Z0-9_]{3,}\b/u.test(text);
    if (!citesSeqOrCode) {
      score -= 8;
      deduct('MISSING_FAILURE_ANCHOR', 8, '有硬失败记录但报告未引用具体事件序号或错误码');
    }
  }

  if (!/(?:替代假设|已排除)/u.test(text)) {
    score -= 8;
    deduct('MISSING_ALT_HYPOTHESIS', 8, '缺少已排除的干扰或替代假设分析');
  }

  if (bundle?.environment?.sourceDriftDetected === true
    && !/(?:漂移|旧版|历史|已修复|仍存在)/u.test(text)) {
    score -= 7;
    deduct('SOURCE_DRIFT_UNADDRESSED', 7, '存在源码/版本漂移但报告未区分历史缺陷与当前源码');
  }

  const hasReproOrProbe = /(?:最小复现|sanitizedArgs|最小验证探针|目标改造面)/u.test(text);
  if (!hasReproOrProbe) {
    score -= 8;
    deduct('MISSING_REPRO_OR_PROBE', 8, '缺少脱敏最小复现线索或 RSI 最小验证探针');
  }

  const rootLine = /^-\s*\*\*手打定位结论\*\*(?:（[^）]*）)?[：:]\s*(.+)$/mu.exec(text)?.[1]?.trim() ?? '';
  const rsiLine = /^-\s*\*\*手打\s*RSI\s*改进\*\*(?:（[^）]*）)?[：:]\s*(.+)$/mu.exec(text)?.[1]?.trim() ?? '';
  if (!rootLine || !rsiLine || rootLine.length >= 50 || rsiLine.length > 50) {
    score -= 5;
    deduct('HAND_TYPE_SUMMARY_INVALID', 5, '手打定位结论（<50字）或手打 RSI 改进（≤50字）缺失或超长');
  } else if (detectOmittedPrimaryTaxonomyInShortRoot(rootLine, bundle)) {
    score -= 8;
    deduct('PRIMARY_CAUSE_OMITTED_IN_SUMMARY', 8, '手打定位结论遗漏了占比最高的主因分类');
  }

  const clamped = Math.max(0, Math.min(100, score));
  const grade = clamped >= 90 ? 'EXCELLENT' : clamped >= 80 ? 'GOOD' : clamped >= 65 ? 'FAIR' : 'NEEDS_IMPROVEMENT';
  return { score: clamped, grade, deductions };
}

/**
 * Lightweight post-generation validator & normalizer for diagnosis reports:
 * 1. Enforces the Evidence Gate when evidenceLevel === 'INSUFFICIENT'.
 * 2. Checks section heading continuity (detects skipped numbers like 4 -> 6).
 * 3. Strips leaked internal subagent commentary / character-count self-checks.
 * 4. Checks unverified consecutive-failure wording against failureEvents.
 * 5. Ensures confirmed failure reports carry a redacted minimal repro snippet.
 * 6. Reconciles Section 3 vs Final Conclusion fixability contradictions.
 */
export function validateAndNormalizeDiagnosisReport(markdown, bundle = {}, options = {}) {
  let text = typeof markdown === 'string' ? markdown.trim() : '';
  const warnings = [];
  let gateApplied = false;
  if (!text) return { markdown: '', warnings, gateApplied };

  // 1. Strip internal debug footnotes unsuitable for external developer handoff.
  for (const pattern of INTERNAL_META_FOOTNOTE_PATTERNS) {
    if (pattern.test(text)) {
      warnings.push('STRIPPED_INTERNAL_META_FOOTNOTE');
      text = text.replace(pattern, '').replace(/\n{3,}/gu, '\n\n').trim();
    }
  }

  // 2. Check heading numbering continuity (e.g. ## 1. .. ## 6. without jumping 4 -> 6).
  const numberedHeadings = [...text.matchAll(/^#{2,3}\s+(\d+)\.\s+/gmu)].map((m) => Number(m[1]));
  if (numberedHeadings.length >= 2) {
    const missing = [];
    for (let i = 1; i < numberedHeadings.length; i += 1) {
      const prev = numberedHeadings[i - 1];
      const curr = numberedHeadings[i];
      if (curr > prev + 1) {
        for (let n = prev + 1; n < curr; n += 1) missing.push(n);
      }
    }
    if (missing.length > 0) {
      warnings.push(`SECTION_NUMBER_GAP:${missing.join(',')}`);
    }
  }

  // 3. Verify temporal claims ("连续 N 次硬失败") against actual failureEvents.
  const evidence = bundle?.evidenceAssessment;
  const failureEvents = Array.isArray(bundle?.failureEvents) ? bundle.failureEvents : [];
  if (/连续\s*\d+\s*次(?:硬)?失败/u.test(text)) {
    const hasInterspersedOk = failureEvents.some((evt) =>
      typeof evt?.neighborSummary?.prev === 'string' && evt.neighborSummary.prev.endsWith(':OK')
      && typeof evt?.neighborSummary?.next === 'string' && evt.neighborSummary.next.endsWith(':OK')
    );
    if (evidence?.level === 'INSUFFICIENT' || hasInterspersedOk) {
      warnings.push('UNVERIFIED_CONSECUTIVE_CLAIM');
      text = text.replace(/连续(\s*\d+\s*次(?:硬)?失败)/gu, '累计$1');
    }
  }

  // 4. Enforce Evidence Gate: never allow ungrounded "可代码修复" when evidence is INSUFFICIENT.
  if (evidence?.level === 'INSUFFICIENT') {
    const claimsFixable = /(?:\*\*问题性质\*\*[：:]\s*\*?\*?可代码修复|\*\*可修复性判定\*\*[：:]\s*\*?\*?可代码修复|判定为可代码修复)/u.test(text);
    if (claimsFixable) {
      gateApplied = true;
      warnings.push('EVIDENCE_GATE_DOWNGRADED_FIXABLE_VERDICT');
      text = text.replace(
        /(-\s*\*\*问题性质\*\*[：:])[^\r\n]+/u,
        '$1证据不足（待补采原始失败事件，暂不可判定为可代码修复）'
      );
      text = text.replace(
        /(-\s*\*\*可修复性判定\*\*[：:])[^\r\n]+/u,
        '$1证据不足（待补采原始失败事件，暂不可判定为可代码修复）'
      );
      const gateNotice = '> **[证据门禁提示]** 当前失败事件缺失原始错误码/报错原文（`evidenceLevel=INSUFFICIENT`），已自动降级为「证据不足（待补采）」，请先通过 `diagnostics.get_event_detail` 补采失败事件后再确认是否可代码修复。';
      if (!text.includes('证据门禁提示')) {
        text = `${gateNotice}\n\n${text}`;
      }
    }
  }

  // 4b. Replace misleading retroactive drill-down advice when all missing details are unrecoverable digest-only historical rows.
  if ((evidence?.historicalDigestOnlyCount ?? 0) > 0 && (evidence?.recommendedDrillDownCalls?.length ?? 0) === 0) {
    const unrecoverableLineRe = /^\*{0,2}待补采证据[^\r\n]*$/gmu;
    if (unrecoverableLineRe.test(text)) {
      warnings.push('STRIPPED_UNRECOVERABLE_DRILLDOWN_SUGGESTION');
      text = text.replace(
        unrecoverableLineRe,
        '> **历史轨迹说明**：上述缺失错误码的历史失败事件在旧版运行时仅落盘了摘要（`digestOnlyUnrecoverable=true`），底层 SQLite 无原文可补采；新版运行时的 `ToolRegistry` 与 `buildActionOutcomeFields` 已落盘结构化错误字段。'
      );
    }
  }

  // 4c. Flag contradictions when the body verifies current source already implements error-field persistence / per-URL circuit breaking,
  // yet the final hand-typeable summary still claims current code lacks errorCode or circuit breaking.
  const finalHeadingMatch = /(\r?\n|^)##\s*最终结论[^\r\n]*/u.exec(text);
  if (finalHeadingMatch && typeof finalHeadingMatch.index === 'number') {
    const bodyBeforeFinal = text.slice(0, finalHeadingMatch.index);
    const finalSection = text.slice(finalHeadingMatch.index);
    const verifiedAlreadyPresent = /(?:当前源码|字段透出逻辑当前)(?:均)?已(?:具备|齐备|实现)/u.test(bodyBeforeFinal);
    if (verifiedAlreadyPresent && /(?:缺\s*errorCode|无熔断)/u.test(finalSection)) {
      warnings.push('FINAL_SUMMARY_CONTRADICTS_SOURCE_VERIFICATION');
    }
  }

  // 4c. Guard against contradictory hand-typeable root-cause lines claiming
  // "无熔断降级" / "缺熔断" when no URL failed repeatedly and every web failure
  // degraded cleanly to search and finished with SUCCEEDED runs.
  const webDiag = evidence?.webNetworkDiagnostics;
  const allRunsSucceeded = Array.isArray(bundle?.runs)
    && bundle.runs.length > 0
    && bundle.runs.every((r) => String(r?.state ?? '').toUpperCase() === 'SUCCEEDED');
  if (webDiag && !(webDiag.repeatedTargets?.length > 0) && webDiag.degradedToSearchAndSucceeded === true && allRunsSucceeded) {
    const rootLineRe = /^(- \*\*手打定位结论\*\*(?:（[^）]*）)?[：:]\s*)(.+)$/mu;
    const rootLineMatch = rootLineRe.exec(text);
    if (rootLineMatch && /(?:无|缺|未触发)熔断(?:降级)?|无降级/u.test(rootLineMatch[2])) {
      const normalizedValue = compactHandTypeLine(
        rootLineMatch[2].replace(
          /(?:[，,;；]\s*)?(?:多站失败)?(?:无|缺|未触发)熔断(?:降级)?|(?:[，,;；]\s*)?无降级/gu,
          '，多站超时已降级检索完成'
        ),
        HAND_TYPE_MAX_CHARS
      );
      if (normalizedValue) {
        warnings.push('NORMALIZED_FALSE_NO_FALLBACK_CLAIM');
        text = text.replace(rootLineRe, `$1${normalizedValue}`);
      }
    }
  }

  // 4d. Reconcile correlator-flagged RSI contradiction in section 7 against the final hand-typeable RSI line.
  const corrHeadingMatch = /(?:^|\r?\n)##\s*7\.\s*[^\r\n]*/u.exec(text);
  const finalHeadingForRsi = /(\r?\n|^)##\s*最终结论[^\r\n]*/u.exec(text);
  if (corrHeadingMatch && finalHeadingForRsi && corrHeadingMatch.index < finalHeadingForRsi.index) {
    const corrSection = text.slice(corrHeadingMatch.index, finalHeadingForRsi.index);
    if (/手打\s*RSI[^\r\n]*(?:矛盾|已实现|已具备|重复)/u.test(corrSection)) {
      const explicitCalib = /^[ \t]*(?:[-*•]\s*)?\*{0,2}建议手打\s*RSI\s*校准\*{0,2}[：:]\s*([^\r\n]+)$/mu.exec(corrSection);
      const rewriteMatch = /建议改写为[「“"]([^」”"\r\n]+)[」”"]/u.exec(corrSection);
      const rawCalib = explicitCalib?.[1] ?? rewriteMatch?.[1];
      const calibratedRsi = rawCalib
        ? compactHandTypeLine(rawCalib.replace(/^`+|`+$/gu, '').trim(), HAND_TYPE_RSI_MAX_CHARS)
        : '';
      if (calibratedRsi) {
        const finalPart = text.slice(finalHeadingForRsi.index);
        const rsiLineRe = /^(- \*\*手打\s*RSI\s*改进\*\*(?:（[^）]*）)?[：:]\s*)(.+)$/mu;
        if (rsiLineRe.test(finalPart)) {
          const updatedFinal = finalPart.replace(rsiLineRe, `$1${calibratedRsi}`);
          const updatedCorr = corrSection
            .replace(/有矛盾[^。\r\n]*建议改写为[「“"][^」”"\r\n]+[」”"]/u, `已按源码契约校准末尾手打 RSI 改进为「${calibratedRsi}」`)
            .replace(/^[ \t]*(?:[-*•]\s*)?\*{0,2}建议手打\s*RSI\s*校准\*{0,2}[：:][^\r\n]*(?:\r?\n)?/gmu, '');
          text = text.slice(0, corrHeadingMatch.index) + updatedCorr + updatedFinal;
          warnings.push('RECONCILED_CORRELATOR_RSI_CONTRADICTION');
        }
      }
    }
  }

  // 4e. Normalize duplicate single-URL negative-cache or errorCode-exposure RSI summaries
  // when all web failures are fully observed WEB_SOURCE_CHALLENGE responses.
  if (webDiag?.allChallengeFailures === true && (webDiag.missingUnderlyingCauseCount ?? 0) === 0
    && typeof bundle?.rsiShortNote === 'string' && bundle.rsiShortNote.trim()) {
    const finalMatchForDup = /(\r?\n|^)##\s*最终结论[^\r\n]*/u.exec(text);
    if (finalMatchForDup && typeof finalMatchForDup.index === 'number') {
      const finalPart = text.slice(finalMatchForDup.index);
      const rsiLineRe = /^(- \*\*手打\s*RSI\s*改进\*\*(?:（[^）]*）)?[：:]\s*)(.+)$/mu;
      const rsiLineMatch = rsiLineRe.exec(finalPart);
      const rsiVal = rsiLineMatch?.[2] ?? '';
      const duplicatesNegCache = /(?:记|写入|增加|补)?(?:URL级)?负缓存/u.test(rsiVal)
        && !/同域|跨\s*URL|同主机|domain|host/iu.test(rsiVal);
      const duplicatesErrorCode = /(?:补齐|透出).*(?:错误码|errorCode)/iu.test(rsiVal);
      if (rsiLineMatch && (duplicatesNegCache || duplicatesErrorCode)) {
        const calibrated = compactHandTypeLine(bundle.rsiShortNote, HAND_TYPE_RSI_MAX_CHARS);
        if (calibrated) {
          text = text.slice(0, finalMatchForDup.index) + finalPart.replace(rsiLineRe, `$1${calibrated}`);
          warnings.push('CALIBRATED_DUPLICATE_CAPABILITY_RSI_SUMMARY');
        }
      }
    }
  }

  // 4f. Reconcile Section 3 fixability vs Final Conclusion nature mismatches deterministically.
  const sec3FixRe = /^(- \*\*可修复性判定\*\*[：:]\s*)([^\r\n]+)$/mu;
  const finalNatureRe = /^(- \*\*问题性质\*\*[：:]\s*)([^\r\n]+)$/mu;
  const sec3FixMatch = sec3FixRe.exec(text);
  const finalNatureMatch = finalNatureRe.exec(text);
  if (sec3FixMatch && finalNatureMatch) {
    const sec3Pol = classifyFixabilityPolarity(sec3FixMatch[2]);
    const finalPol = classifyFixabilityPolarity(finalNatureMatch[2]);
    if (sec3Pol !== 'UNKNOWN' && finalPol !== 'UNKNOWN' && sec3Pol !== finalPol) {
      if (finalPol === 'NON_FIXABLE' || finalPol === 'INSUFFICIENT') {
        text = text.replace(sec3FixRe, `$1${finalNatureMatch[2].trim()}`);
      } else {
        text = text.replace(finalNatureRe, `$1${sec3FixMatch[2].trim()}`);
      }
      warnings.push('RECONCILED_SECTION3_FINAL_VERDICT_MISMATCH');
    }
  }

  // 4g. Guard C: Multi-taxonomy primary cause omission in 手打定位结论.
  const rootSummaryRe = /^(- \*\*手打定位结论\*\*(?:（[^）]*）)?[：:]\s*)(.+)$/mu;
  const rootSummaryMatch = rootSummaryRe.exec(text);
  if (rootSummaryMatch) {
    const omitted = detectOmittedPrimaryTaxonomyInShortRoot(rootSummaryMatch[2], bundle);
    if (omitted) {
      const merged = compactHandTypeLine(`${omitted.label}+${rootSummaryMatch[2].trim()}`, HAND_TYPE_MAX_CHARS);
      if (merged) {
        warnings.push('PRIMARY_TAXONOMY_OMITTED_IN_SHORT_ROOT_CAUSE');
        text = text.replace(rootSummaryRe, `$1${merged}`);
      }
    }
  }

  // Record remaining grounding warnings when provided by caller.
  const grounding = options?.grounding;
  if (grounding && typeof grounding === 'object') {
    if (grounding.unverifiedFiles?.length > 0) warnings.push('GROUNDING_UNVERIFIED_FILE');
    if (grounding.outOfRangeCitations?.length > 0) warnings.push('GROUNDING_LINE_OUT_OF_RANGE');
    if (grounding.unverifiedSymbols?.length > 0) warnings.push('GROUNDING_UNVERIFIED_SYMBOL');
    if (grounding.duplicateCapabilities?.length > 0) warnings.push('GROUNDING_DUPLICATE_CAPABILITY');
    if (grounding.platformMismatches?.length > 0) warnings.push('GROUNDING_PLATFORM_MISMATCH');
  }

  // 5. Attach a compact redacted minimal repro block when evidence is CONFIRMED and none is present.
  if (evidence?.level === 'CONFIRMED' && failureEvents.length > 0
    && !/(?:脱敏最小复现|sanitizedArgs|最小复现样本)/u.test(text)) {
    const reproBlock = [
      '### 脱敏最小复现样本（自动附带）',
      '```json',
      JSON.stringify(
        failureEvents.slice(0, 3).map((evt) => ({
          runId: evt.runId,
          sequence: evt.sequence,
          tool: evt.tool,
          taxonomy: evt.taxonomy,
          ...(evt.sanitizedArgs ? { sanitizedArgs: evt.sanitizedArgs } : {}),
          ...(evt.errorCode ? { errorCode: evt.errorCode } : {}),
          ...(evt.causeCode ? { causeCode: evt.causeCode } : {}),
          ...(evt.timedOut === true ? { timedOut: true } : {}),
          ...(Number.isInteger(evt.timeoutMs) ? { timeoutMs: evt.timeoutMs } : {}),
          ...(Number.isInteger(evt.httpDurationMs) && evt.httpDurationMs >= 0 ? { httpDurationMs: evt.httpDurationMs } : {}),
          ...(Number.isInteger(evt.redirectHops) && evt.redirectHops >= 1 ? { redirectHops: evt.redirectHops } : {}),
          ...(evt.circuitBroken === true ? { circuitBroken: true } : {}),
          ...(evt.decisionReason ? { decisionReason: evt.decisionReason } : {}),
          ...(Number.isInteger(evt.httpStatus) ? { httpStatus: evt.httpStatus } : {}),
          ...(evt.exitCode !== undefined && evt.exitCode !== null ? { exitCode: evt.exitCode } : {}),
          ...(evt.errorMessage ? { errorMessage: evt.errorMessage } : {})
        })),
        null,
        2
      ),
      '```'
    ].join('\n');
    const finalMatch = /(\r?\n|^)(##\s*最终结论[^\r\n]*)/u.exec(text);
    if (finalMatch && typeof finalMatch.index === 'number') {
      const before = text.slice(0, finalMatch.index).trimEnd();
      const after = text.slice(finalMatch.index).trimStart();
      text = `${before}\n\n${reproBlock}\n\n${after}`;
    } else {
      text = `${text}\n\n${reproBlock}`;
    }
  }

  return {
    markdown: redactDiagnosticText(text),
    warnings,
    gateApplied
  };
}

const normalizeWorkspaceCompareKey = (rawPath) => String(rawPath ?? '')
  .trim()
  .replaceAll('\\', '/')
  .replace(/\/+$/u, '')
  .toLowerCase();

export function renderCrossTaskRsiMarkdown(summary) {
  if (!summary || typeof summary !== 'object') return '';
  const lines = [];
  lines.push('# DDA 跨任务 RSI 递归自我改进聚合报告（已脱敏）');
  lines.push('');
  lines.push(`- **扫描范围**：${summary.workspaceLabel || '全部本地项目'} · 扫描任务 ${summary.scannedThreadCount ?? 0} 个 · 深度分析 ${summary.analyzedThreadCount ?? 0} 个`);
  lines.push(`- **故障分布**：含错误任务 ${summary.errorThreadCount ?? 0} 个（其中自愈瞬态 ${summary.selfHealedThreadCount ?? 0} 个）· 高轮次路径异常任务 ${summary.highTurnThreadCount ?? 0} 个 · 硬失败总计 ${summary.totalHardFailures ?? 0} 次`);
  lines.push('');
  lines.push('## 1. 高频复发错误码（Top）');
  if (Array.isArray(summary.topErrorCodes) && summary.topErrorCodes.length > 0) {
    for (const item of summary.topErrorCodes) {
      const sampleText = Array.isArray(item.sampleThreads) && item.sampleThreads.length > 0
        ? `（样本：${item.sampleThreads.slice(0, 2).map((s) => s.title || s.threadId).join('、')}）`
        : '';
      lines.push(`- \`${item.code}\`：影响 ${item.threadCount} 个任务 · 累计 ${item.occurrenceCount} 次${sampleText}`);
    }
  } else {
    lines.push('- 近期任务未见重复错误码。');
  }
  lines.push('');
  lines.push('## 2. 按收益排序的 RSI 改进清单（严格只读 · 人工审阅闸）');
  if (Array.isArray(summary.rsiBacklog) && summary.rsiBacklog.length > 0) {
    for (const item of summary.rsiBacklog) {
      const covered = item.alreadyCoveredBySkill?.enabled ? `｜已有启用技能覆盖：${item.alreadyCoveredBySkill.name}` : '';
      lines.push(`- **[${item.priority}] [${item.dimensionLabel || item.dimension}] ${item.title}**（影响 ${item.affectedThreadCount} 任务 · 收益分 ${item.impactScore}${covered}）`);
      lines.push(`  - 系统性改法：${item.suggestion}`);
      if (item.targetSurface) lines.push(`  - 目标改造面：${item.targetSurface}`);
      if (item.verificationProbe) lines.push(`  - 最小验证探针：${item.verificationProbe}`);
    }
  } else {
    lines.push('- 暂无高置信度跨任务 RSI 演进项。');
  }
  lines.push('');
  lines.push('## 最终结论（手打速记版）');
  lines.push(`- **手打 RSI 改进**：${summary.topRsiShortNote || '无需 RSI 改造：近期任务未见重复系统性故障。'}`);
  return lines.join('\n');
}

/**
 * Aggregate recurring failures, path anomalies, and systemic RSI backlog items
 * across multiple local DDA threads. Strictly read-only and secret-redacted.
 */
export async function aggregateCrossTaskRsi(options = {}) {
  const stores = resolveDefaultStores(options);
  const redactor = createDiagnosticRedactor();
  const limit = Number.isInteger(options.limit) ? Math.min(Math.max(5, options.limit), 100) : 30;
  const maxInspectThreads = Number.isInteger(options.maxInspectThreads)
    ? Math.min(Math.max(1, options.maxInspectThreads), 40)
    : 20;
  const sinceMs = Number.isFinite(options.sinceMs) && options.sinceMs > 0 ? options.sinceMs : 0;
  const workspaceKey = options.workspaceRoot ? normalizeWorkspaceCompareKey(options.workspaceRoot) : '';
  const workspaceLabel = options.workspaceRoot ? workspaceLabelFromCwd(options.workspaceRoot) : '全部本地项目';

  const emptySummary = () => {
    const base = {
      ok: true,
      schemaVersion: 'dda.rsi_cohort_summary.v1',
      scannedAtMs: Date.now(),
      workspaceLabel,
      scannedThreadCount: 0,
      analyzedThreadCount: 0,
      errorThreadCount: 0,
      selfHealedThreadCount: 0,
      highTurnThreadCount: 0,
      totalHardFailures: 0,
      topErrorCodes: [],
      topFailureTools: [],
      rsiBacklog: [],
      topRsiShortNote: compactHandTypeLine('无需 RSI 改造：近期任务未见重复系统性故障。', HAND_TYPE_RSI_MAX_CHARS),
      redactionApplied: true
    };
    base.summaryMarkdown = renderCrossTaskRsiMarkdown(base);
    return sanitizeDiagnosticJson(base);
  };

  let threads = [];
  let errorIndex = {};
  try {
    const [history, scanned] = await Promise.all([
      readThreadHistory({
        harnessPath: stores.harnessPath,
        threadPath: stores.threadPath,
        trajectoryPath: stores.trajectoryPath,
        explicitThreadStore: stores.explicitThreadStore,
        listOnly: true,
        summariesOnly: true,
        limit
      }),
      scanThreadDiagnosticErrors({
        harnessPath: stores.harnessPath,
        threadPath: stores.threadPath,
        trajectoryPath: stores.trajectoryPath,
        explicitThreadStore: stores.explicitThreadStore
      })
    ]);
    threads = Array.isArray(history?.threads) ? history.threads : [];
    errorIndex = scanned?.threads && typeof scanned.threads === 'object' ? scanned.threads : {};
  } catch {
    return emptySummary();
  }

  const filteredThreads = threads
    .filter((thread) => {
      if (!thread?.id) return false;
      if (sinceMs > 0 && Number(thread.updatedAtMs ?? thread.createdAtMs ?? 0) < sinceMs) return false;
      if (workspaceKey) {
        const cwdKey = normalizeWorkspaceCompareKey(thread.cwd);
        if (!cwdKey || cwdKey !== workspaceKey) return false;
      }
      return true;
    })
    .sort((a, b) => Number(b.updatedAtMs ?? 0) - Number(a.updatedAtMs ?? 0))
    .slice(0, limit);

  if (filteredThreads.length === 0) return emptySummary();

  let errorThreadCount = 0;
  let selfHealedThreadCount = 0;
  const candidateThreads = [];
  for (const thread of filteredThreads) {
    const err = errorIndex[thread.id];
    const hasErr = Boolean(
      err?.hasErrors
      || String(thread.state ?? '').toUpperCase() === 'FAILED'
      || thread.recoveryBlock
    );
    if (hasErr) {
      errorThreadCount += 1;
      if (err?.selfHealedTransientOnly === true) selfHealedThreadCount += 1;
    }
    const isHighTurn = Number(thread.turnCount ?? 0) >= 6;
    if (hasErr || isHighTurn) {
      candidateThreads.push({ thread, hasErr, err });
    }
  }

  const toInspect = candidateThreads
    .sort((a, b) => (b.hasErr ? 1 : 0) - (a.hasErr ? 1 : 0) || Number(b.thread.updatedAtMs ?? 0) - Number(a.thread.updatedAtMs ?? 0))
    .slice(0, maxInspectThreads);

  const existingSkills = Array.isArray(options.existingSkills)
    ? options.existingSkills
    : await loadInstalledSkillsForRsi(options.workspaceRoot);

  const errorCodeBuckets = new Map();
  const failureToolBuckets = new Map();
  const rsiBuckets = new Map();
  let analyzedThreadCount = 0;
  let highTurnThreadCount = 0;
  let totalHardFailures = 0;

  for (const { thread, err } of toInspect) {
    const sampleThread = {
      threadId: thread.id,
      title: redactDiagnosticText(String(thread.title ?? '未命名任务'), redactor).slice(0, 60)
    };
    const errorCodesFromIndex = Array.isArray(err?.errorCodes) ? err.errorCodes : [];
    for (const rawCode of errorCodesFromIndex) {
      const code = redactDiagnosticText(String(rawCode ?? '').trim(), redactor);
      if (!code) continue;
      let bucket = errorCodeBuckets.get(code);
      if (!bucket) {
        bucket = { code, threadIds: new Set(), occurrenceCount: 0, sampleThreads: [] };
        errorCodeBuckets.set(code, bucket);
      }
      if (!bucket.threadIds.has(thread.id)) {
        bucket.threadIds.add(thread.id);
        if (bucket.sampleThreads.length < 3) bucket.sampleThreads.push(sampleThread);
      }
    }

    let bundle;
    try {
      bundle = await collectTaskDiagnosticBundle({
        ...stores,
        threadId: thread.id,
        includeOfflineReport: false,
        maxLogLines: 20,
        maxEventsPerRun: 60,
        existingSkills,
        skipSkillLookup: true
      });
    } catch {
      continue;
    }
    analyzedThreadCount += 1;
    totalHardFailures += Number(bundle?.totalHardFailures ?? 0);

    const hasHighTurnSignal = (bundle?.preliminarySignals ?? []).some((s) => s.code === 'HIGH_TURN_PATH_ANOMALY')
      || (bundle?.runs ?? []).some((r) => (r?.eventCount ?? 0) >= 40 || (r?.modelUsage?.calls ?? 0) >= 8);
    if (hasHighTurnSignal) highTurnThreadCount += 1;

    const allEvents = (bundle?.runs ?? []).flatMap((r) => r?.failureEvents ?? []);
    for (const evt of allEvents) {
      const code = redactDiagnosticText(String(evt?.errorCode ?? evt?.decisionReason ?? '').trim(), redactor);
      if (code) {
        let bucket = errorCodeBuckets.get(code);
        if (!bucket) {
          bucket = { code, threadIds: new Set(), occurrenceCount: 0, sampleThreads: [] };
          errorCodeBuckets.set(code, bucket);
        }
        bucket.occurrenceCount += 1;
        if (!bucket.threadIds.has(thread.id)) {
          bucket.threadIds.add(thread.id);
          if (bucket.sampleThreads.length < 3) bucket.sampleThreads.push(sampleThread);
        }
      }
      const toolName = redactDiagnosticText(String(evt?.tool ?? '').trim(), redactor);
      if (toolName) {
        let tBucket = failureToolBuckets.get(toolName);
        if (!tBucket) {
          tBucket = { tool: toolName, threadIds: new Set(), failureCount: 0, codeCounts: new Map() };
          failureToolBuckets.set(toolName, tBucket);
        }
        tBucket.threadIds.add(thread.id);
        tBucket.failureCount += 1;
        if (code) tBucket.codeCounts.set(code, (tBucket.codeCounts.get(code) ?? 0) + 1);
      }
    }

    for (const suggestion of bundle?.rsiSuggestions ?? []) {
      const sigKey = suggestion.signatureKey || suggestion.id;
      if (!sigKey) continue;
      let bucket = rsiBuckets.get(sigKey);
      if (!bucket) {
        bucket = {
          ...suggestion,
          signatureKey: sigKey,
          threadIds: new Set(),
          totalEvidenceCount: 0,
          sampleThreads: []
        };
        rsiBuckets.set(sigKey, bucket);
      }
      if (!bucket.threadIds.has(thread.id)) {
        bucket.threadIds.add(thread.id);
        if (bucket.sampleThreads.length < 3) bucket.sampleThreads.push(sampleThread);
      }
      bucket.totalEvidenceCount += Number(suggestion.evidenceCount ?? 1);
      if ((RSI_PRIORITY_RANK[suggestion.priority] ?? 9) < (RSI_PRIORITY_RANK[bucket.priority] ?? 9)) {
        bucket.priority = suggestion.priority;
      }
      if (!bucket.alreadyCoveredBySkill && suggestion.alreadyCoveredBySkill) {
        bucket.alreadyCoveredBySkill = suggestion.alreadyCoveredBySkill;
      }
    }
  }

  // Ensure error codes that only appeared in thread index get at least thread-count occurrences.
  const topErrorCodes = [...errorCodeBuckets.values()]
    .map((bucket) => ({
      code: bucket.code,
      threadCount: bucket.threadIds.size,
      occurrenceCount: Math.max(bucket.occurrenceCount, bucket.threadIds.size),
      sampleThreads: bucket.sampleThreads
    }))
    .sort((a, b) => b.threadCount - a.threadCount || b.occurrenceCount - a.occurrenceCount)
    .slice(0, 10);

  const topFailureTools = [...failureToolBuckets.values()]
    .map((bucket) => {
      const topCode = [...bucket.codeCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      return {
        tool: bucket.tool,
        threadCount: bucket.threadIds.size,
        failureCount: bucket.failureCount,
        ...(topCode ? { topErrorCode: topCode } : {})
      };
    })
    .sort((a, b) => b.failureCount - a.failureCount || b.threadCount - a.threadCount)
    .slice(0, 8);

  const rsiBacklog = [...rsiBuckets.values()]
    .map((bucket) => {
      const affectedThreadCount = bucket.threadIds.size;
      const promotedPriority = affectedThreadCount >= 2 && bucket.priority === 'MEDIUM'
        ? 'HIGH'
        : bucket.priority;
      const impactScore = affectedThreadCount * 10
        + bucket.totalEvidenceCount * 2
        + (promotedPriority === 'HIGH' ? 5 : 0);
      const { threadIds: _drop, ...cleanBucket } = bucket;
      return redactDiagnosticValue({
        ...cleanBucket,
        priority: promotedPriority,
        affectedThreadCount,
        impactScore,
        landingDraft: buildRsiLandingDraft({
          ...cleanBucket,
          priority: promotedPriority
        }, { affectedThreadCount }, redactor)
      }, redactor);
    })
    .sort((a, b) => {
      const aCov = a.alreadyCoveredBySkill?.enabled === true ? 1 : 0;
      const bCov = b.alreadyCoveredBySkill?.enabled === true ? 1 : 0;
      if (aCov !== bCov) return aCov - bCov;
      if (b.impactScore !== a.impactScore) return b.impactScore - a.impactScore;
      return (RSI_PRIORITY_RANK[a.priority] ?? 9) - (RSI_PRIORITY_RANK[b.priority] ?? 9);
    })
    .slice(0, 12);

  const topRsiShortNote = rsiBacklog[0]?.shortNote
    ? compactHandTypeLine(rsiBacklog[0].shortNote, HAND_TYPE_RSI_MAX_CHARS)
    : compactHandTypeLine('无需 RSI 改造：近期任务未见重复系统性故障。', HAND_TYPE_RSI_MAX_CHARS);

  const summary = {
    ok: true,
    schemaVersion: 'dda.rsi_cohort_summary.v1',
    scannedAtMs: Date.now(),
    workspaceLabel,
    scannedThreadCount: filteredThreads.length,
    analyzedThreadCount,
    errorThreadCount,
    selfHealedThreadCount,
    highTurnThreadCount,
    totalHardFailures,
    topErrorCodes,
    topFailureTools,
    rsiBacklog,
    topRsiShortNote,
    redactionApplied: true
  };
  summary.summaryMarkdown = renderCrossTaskRsiMarkdown(summary);
  return sanitizeDiagnosticJson(summary);
}
