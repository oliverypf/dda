import { readFile } from 'node:fs/promises';
import { release } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTaskCancelRegistry } from '../../runtime/src/task-cancel-registry.mjs';
import { buildRuntimeEnv, redactText } from '../../runtime/src/platform/environment-policy.mjs';
import { syncProcessEnvFromWindowsRegistry } from '../../runtime/src/platform/windows-env.mjs';
import { createPlatformPaths, directoryPermission, ensurePlatformDirs } from '../../runtime/src/platform/paths.mjs';
import { detectCliHost, releaseChannelForPolicy, resolvePlatformIdentity } from '../../runtime/src/platform/platform-identity.mjs';
import { createProcessSupervisor, reclaimRecordedProcesses } from '../../runtime/src/platform/process-supervisor.mjs';
import { describeApproval } from './approval.mjs';
import { describeClarification } from './clarification.mjs';
import { EXIT, errorResult, exitCodeForError, messageForCode, rebuildFailedTaskResult } from './exit-codes.mjs';
import { migrateDataDirectory } from './migrate.mjs';
import { parseCli } from './parse-args.mjs';
import { classifyStatefulEvent } from './event-classification.mjs';
import { checkNodeVersion } from './node-check.mjs';
import { ledgerPath, readOutcomeLedger, recordUnknownOutcome } from './outcome-ledger.mjs';
import { formatHumanCommandResult, humanEventLine, isRuntimeEvent, isSilentHumanEvent } from './render.mjs';
import { runRepl } from './repl.mjs';
import { runRuntimeCommand } from './runtime-bridge.mjs';
import { resolveWorkspace } from './workspace.mjs';
import { readStdinText, resolveTaskPrompt } from './resolve-prompt.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_ENTRY = join(HERE, '../../runtime/src/index.mjs');
const CLI_VERSION = '0.1.0';
const PROTOCOL_VERSION = '1.0';
const COMMANDS = new Set([
  'health', 'task', 'repl', 'chat', 'thread', 'thread-events', 'recovery', 'tools',
  'cancel', 'memory', 'skill', 'council', 'connector', 'schedule', 'superagent', 'bothub', 'wechat', 'provider', 'git-audit', 'diagnose', 'execution-state',
  'harness-events', 'model-profile', 'plugin',
  'support-info', 'support-bundle', 'dashboard', 'metrics', 'capacity', 'migrate-data'
]);
const SUBCOMMANDS = Object.freeze({
  thread: new Set(['list', 'get', 'create', 'fork']),
  cancel: new Set(['request', 'list']),
  memory: new Set(['list', 'get', 'propose', 'add', 'verify', 'activate', 'retract', 'deprecate', 'edit', 'delete', 'resolve-conflict', 'expire', 'decay', 'prune', 'conflicts']),
  skill: new Set(['list', 'get', 'create', 'update', 'delete', 'import']),
  council: new Set(['list', 'get', 'create', 'update', 'delete']),
  connector: new Set(['list', 'get', 'templates', 'create', 'add', 'update', 'delete', 'enable', 'disable', 'test', 'set-secret', 'clear-secret']),
  schedule: new Set(['list', 'get', 'create', 'add', 'update', 'delete', 'enable', 'disable', 'run-due', 'daemon']),
  superagent: new Set(['status', 'config', 'update-config', 'submit', 'ingest', 'tickets', 'ticket', 'threads', 'decisions', 'adopt', 'discard', 'stop', 'watchdog', 'poll-channels', 'tick', 'daemon']),
  bothub: new Set(['status', 'config', 'update-config', 'bots', 'bot-upsert', 'bot-add', 'bot-delete', 'bot-memory-add', 'bot-memories', 'rooms', 'room-create', 'room-get', 'room', 'room-update', 'invite', 'send', 'message', 'teach', 'routines', 'routine-run', 'spaces', 'space-upsert', 'pact', 'checkins', 'approve', 'reject', 'poll-external']),
  wechat: new Set(['status', 'login', 'logout', 'qr-start', 'qr-poll', 'config', 'update', 'enable', 'disable', 'poll-once', 'reply', 'send', 'daemon']),
  provider: new Set(['list', 'get', 'presets', 'templates', 'add', 'create', 'update', 'remove', 'delete', 'use', 'activate', 'enable', 'disable']),
  'git-audit': new Set(['list', 'snapshot', 'export', 'verify']),
  'execution-state': new Set(['list', 'get', 'cancel-approval']),
  'harness-events': new Set(['summary', 'list', 'verify']),
  'model-profile': new Set(['list', 'rebuild', 'rank', 'evaluate']),
  plugin: new Set(['list', 'status', 'versions', 'discover', 'validate', 'transition', 'load', 'revoke', 'install-version', 'activate-version', 'rollback-version'])
});
const SUBCOMMAND_ALIASES = Object.freeze({
  memory: Object.freeze({ add: 'propose', deprecate: 'retract' }),
  superagent: Object.freeze({ ingest: 'submit', ticket: 'ticket-get' }),
  bothub: Object.freeze({ message: 'send', room: 'room-get', 'bot-add': 'bot-upsert' }),
  wechat: Object.freeze({ config: 'update' }),
  provider: Object.freeze({ templates: 'presets', create: 'add', delete: 'remove', activate: 'use' }),
  'model-profile': Object.freeze({ evaluate: 'rank' }),
  plugin: Object.freeze({ status: 'list' })
});

const HELP = `dda [command] [subcommand] [options]

命令：
  health                         检查 runtime、配置和数据目录
  repl [--workspace PATH | --unbound-project] [--thread-id ID] [--model ID] [--stream]  进入交互式多轮会话（交互终端直接运行 dda 默认进入；chat / --repl / --interactive / -i 同义）
  task --workspace PATH --prompt TEXT | --prompt-file PATH [--provider-id ID] [--model ID|PROVIDER::MODEL] [--vision-model ID] [--reasoning-effort auto|off|low|medium|high|max]
  thread list|get|create|fork
  thread-events --thread-id ID [--limit N] [--before CURSOR]
  cancel [request --run-id ID [--reason TEXT] | list]
  recovery [--workspace PATH]
  tools --workspace PATH [--tool NAME] [--input JSON]
  memory list|get|add|verify|activate|deprecate|conflicts
  skill list|get|create|update|delete|import [--skill-id ID] [--name NAME] [--description TEXT]
  council list|get|create|update|delete [--council-id ID] [--name NAME] [--experts JSON|--experts-file PATH]
  connector list|get|templates|add|update|delete|enable|disable|test|set-secret|clear-secret [--connector-id ID]
  schedule list|get|create|update|delete|enable|disable|run-due|daemon [--schedule-id ID] [--schedule-kind daily|weekly|interval|once|cron]
  superagent status|config|update-config|submit|tickets|ticket|threads|decisions|adopt|discard|stop|watchdog|poll-channels|tick|daemon [--ticket-id ID] [--thread-key KEY]
  bothub status|bots|bot-upsert|rooms|room-create|room-get|invite|send|teach|routines|routine-run|spaces|space-upsert|pact|checkins|approve|reject [--room-id ID] [--bot-ids LIST]
  wechat status|login|logout|config|enable|disable|send|daemon [--workspace PATH] [--thread-mode reuse_thread|new_thread|superagent|bothub] [--remote-approval true|false] [--image PATH]
  provider list|get|presets|add|update|use|enable|disable|remove [--provider-id ID] [--preset NAME] [--set-active]
  git-audit list|snapshot|export|verify [--run-id ID] [--workspace PATH]
  diagnose (--thread-id ID | --run-id ID | --title TEXT [--full]) | --rsi-summary [--limit N] | --list-errors
  execution-state list|get|cancel-approval [--record-type TYPE] [--record-id ID]
  harness-events summary|list|verify [--run-id ID]
  model-profile list|evaluate [--status STATUS] [--run-id ID]
  plugin list|status [--status STATUS]
  support-info | support-bundle --output PATH
  dashboard | metrics | capacity
  migrate-data --from PATH [--apply]

公共选项：
  --format human|jsonl   --config PATH   --data-dir PATH
  --workspace PATH       --timeout-ms N  --events stdout
  --quiet --verbose --help --version

任务统一使用 CONTROLLED。副作用需要授权范围、逐项审批和一次性租约。
有终端时默认 --approval-mode prompt（支持交互审批与 user.clarify 问答）；
无终端时默认 deny，可显式选择 jsonl（stdin 接收 approval_response 与 clarification_response）。

同一入口可在 Linux、Windows 和鸿蒙 PC 上运行。平台由当前系统决定，也可以用
DDA_PLATFORM=linux-cli|windows-cli|harmonyos-cli 显式指定。
`;

const argvRequestsJsonl = (argv = []) => {
  const inline = argv.some((token) => token === '--format=jsonl');
  if (inline) return true;
  const index = argv.indexOf('--format');
  return index >= 0 && argv[index + 1] === 'jsonl';
};

async function runtimePackageVersion() {
  try {
    const parsed = JSON.parse(await readFile(join(HERE, '../../runtime/package.json'), 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : '0.1.0';
  } catch {
    return '0.1.0';
  }
}

// Matches runtime DEFAULT_MODEL_CONFIG.apiKeyEnv. That route reads this
// variable when no config file names a credential, so the CLI forwards it
// only while the model route is still the shipped default. The string is
// inlined so the CLI process does not import the model-config module.
const DEFAULT_PROVIDER_KEY_ENV = 'OPENCODE_GO_API_KEY';
// Matches the runtime resolveDecisionConfig default key name. Jev itself is an
// explicit per-deployment opt-in (a `decision` block or DDA_JEV_*), but
// the key is still forwarded while the decision route targets the default
// TypeSafe host, so an opted-in deployment works without a config file.
const DEFAULT_DECISION_KEY_ENV = 'JEV_API_KEY';
// Mirror runtime DEFAULT_MODEL_CONFIG.baseURL and the resolveDecisionConfig
// default endpoint. A default key is only forwarded while its plane still
// targets the host the key belongs to, so an overridden endpoint never
// receives the shipped OpenCode/TypeSafe credential.
const DEFAULT_MODEL_BASE_URL = 'https://opencode.ai/zen/go/v1';
const DEFAULT_DECISION_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
const KEY_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;
// DDA_*_API_KEY_ENV variables hold the *name* of a credential variable,
// not a secret, so the value points the CLI at a secret to forward.
const KEY_ENV_POINTER_PATTERN = /^DDA_[A-Z0-9_]*_KEY_ENV$/u;

// Decide which credential variables the runtime child is allowed to see. The
// explicitly named key for each plane is always forwarded; the shipped default
// key is forwarded only while that plane still targets its default host, so an
// overridden DDA_MODEL_ENDPOINT / DDA_JEV_ENDPOINT never receives the
// default OpenCode/TypeSafe secret.
export async function providerKeyNames(configPath, env = {}) {
  let fileConfig = {};
  if (configPath) {
    try {
      const parsed = JSON.parse(await readFile(configPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fileConfig = parsed;
    } catch {
      // A missing or unreadable config still uses the runtime default keys.
    }
  }
  const envValue = (name) => {
    const value = env?.[name];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const fileString = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

  const names = [];

  // Model plane. The runtime resolves the credential variable as
  // config.apiKeyEnv -> DDA_MODEL_API_KEY_ENV -> OPENCODE_GO_API_KEY.
  const modelApiKeyEnv = fileString(fileConfig.apiKeyEnv) ?? envValue('DDA_MODEL_API_KEY_ENV');
  const modelBaseURL = fileString(fileConfig.baseURL) ?? envValue('DDA_MODEL_BASE_URL') ?? DEFAULT_MODEL_BASE_URL;
  const modelEndpoint = fileString(fileConfig.endpoint) ?? envValue('DDA_MODEL_ENDPOINT');
  const modelRouteIsDefault = modelBaseURL === DEFAULT_MODEL_BASE_URL && modelEndpoint === undefined;
  if (modelRouteIsDefault || modelApiKeyEnv === DEFAULT_PROVIDER_KEY_ENV) names.push(DEFAULT_PROVIDER_KEY_ENV);
  if (modelApiKeyEnv) names.push(modelApiKeyEnv);

  // Decision (Jev) plane. The runtime resolves the variable as
  // decision.apiKeyEnv -> DDA_JEV_API_KEY_ENV -> JEV_API_KEY.
  const decision = (fileConfig.decision && typeof fileConfig.decision === 'object' && !Array.isArray(fileConfig.decision))
    ? fileConfig.decision
    : {};
  const decisionApiKeyEnv = fileString(decision.apiKeyEnv) ?? envValue('DDA_JEV_API_KEY_ENV');
  const decisionEndpoint = fileString(decision.endpoint) ?? envValue('DDA_JEV_ENDPOINT') ?? DEFAULT_DECISION_ENDPOINT;
  const decisionRouteIsDefault = decisionEndpoint === DEFAULT_DECISION_ENDPOINT;
  if (decisionRouteIsDefault || decisionApiKeyEnv === DEFAULT_DECISION_KEY_ENV) names.push(DEFAULT_DECISION_KEY_ENV);
  if (decisionApiKeyEnv) names.push(decisionApiKeyEnv);

  // Multi-provider entries name their own credential variable (or default by provider).
  if (Array.isArray(fileConfig.providers)) {
    for (const entry of fileConfig.providers) {
      if (!entry || entry.enabled === false) continue;
      if (typeof entry.apiKeyEnv === 'string' && entry.apiKeyEnv.trim()) {
        names.push(entry.apiKeyEnv.trim());
      } else if (entry.provider === 'anthropic') {
        names.push('ANTHROPIC_API_KEY');
      } else if (entry.provider === 'deepseek') {
        names.push('DEEPSEEK_API_KEY');
      } else if (entry.provider === 'openai' || entry.provider === 'openai-responses') {
        names.push('OPENAI_API_KEY');
      }
    }
  }

  // Optional image generation model credential.
  if (fileConfig.imageGeneration && typeof fileConfig.imageGeneration === 'object'
    && typeof fileConfig.imageGeneration.apiKeyEnv === 'string' && fileConfig.imageGeneration.apiKeyEnv.trim()) {
    names.push(fileConfig.imageGeneration.apiKeyEnv.trim());
  }

  // Registry entries name their own credential variable.
  if (Array.isArray(fileConfig.models)) {
    for (const model of fileConfig.models) {
      if (typeof model?.apiKeyEnv === 'string') names.push(model.apiKeyEnv);
    }
  }

  // Any DDA_*_API_KEY_ENV points at a secret the runtime will read for a
  // provider (for example the OpenViking context plane), so forward the target.
  for (const [key, value] of Object.entries(env ?? {})) {
    if (KEY_ENV_POINTER_PATTERN.test(key) && typeof value === 'string' && value.trim()) names.push(value.trim());
  }

  return [...new Set(names.filter((name) => KEY_NAME_PATTERN.test(name)))];
}

export async function connectorKeyNames(connectorsPath) {
  if (!connectorsPath) return [];
  let parsed;
  try {
    parsed = JSON.parse(await readFile(connectorsPath, 'utf8'));
  } catch {
    return [];
  }
  const names = [];
  const connectors = Array.isArray(parsed?.connectors) ? parsed.connectors : [];
  for (const connector of connectors) {
    if (connector?.enabled === false) continue;
    const authRef = connector?.auth?.secretRef;
    if (typeof authRef === 'string' && authRef.startsWith('env:')) {
      names.push(authRef.slice('env:'.length));
    }
    if (connector?.secretEnv && typeof connector.secretEnv === 'object' && !Array.isArray(connector.secretEnv)) {
      for (const ref of Object.values(connector.secretEnv)) {
        if (typeof ref === 'string' && ref.startsWith('env:')) {
          names.push(ref.slice('env:'.length));
        }
      }
    }
  }
  return [...new Set(names.filter((name) => KEY_NAME_PATTERN.test(name)))];
}

function writeJson(stream, value) {
  stream.write(`${JSON.stringify(value)}\n`);
}

export async function main(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const isTTY = io.isTTY ?? Boolean(stderr.isTTY);
  const stdoutIsTTY = io.stdoutIsTTY ?? Boolean(stdout.isTTY);
  const colorAllowed = !env.NO_COLOR && env.TERM !== 'dumb';
  const stderrColor = isTTY && colorAllowed;
  const stdoutColor = stdoutIsTTY && colorAllowed;
  const terminalWidth = Number.isInteger(stdout.columns) && stdout.columns > 20 ? stdout.columns : 84;
  // Terminal approval needs a human on both ends: questions go to stderr and
  // answers come from stdin. A piped stdin can never answer a y/N prompt.
  const stdin = io.stdin ?? process.stdin;
  const approvalTTY = io.approvalTTY ?? (isTTY && Boolean(stdin?.isTTY));
  const host = detectCliHost({
    env,
    platform: io.platform ?? process.platform,
    release: io.release ?? release()
  });
  const emitJson = (value) => writeJson(stdout, value);

  // The runtime child loads node:sqlite, so an older Node fails deep inside
  // the child with an opaque builtin-module error. Stop at startup with a
  // DEPENDENCY_ERROR that names the real requirement.
  const node = checkNodeVersion(io.nodeVersion ?? process.version);
  if (!node.ok) {
    const nodeFormat = argvRequestsJsonl(argv) ? 'jsonl'
      : (isTTY ? 'human' : 'jsonl');
    if (nodeFormat === 'jsonl') emitJson(errorResult('DEPENDENCY_ERROR', { detected: node.detected, required: node.required }));
    else stderr.write(`错误  DEPENDENCY_ERROR  ${messageForCode('DEPENDENCY_ERROR')}（当前 ${node.detected}，需要 ${node.required}）\n`);
    return EXIT.DEPENDENCY_ERROR;
  }

  let parsed;
  try {
    parsed = parseCli(argv);
  } catch (error) {
    const code = error?.code ?? 'ARGUMENT_INVALID';
    const format = argvRequestsJsonl(argv) ? 'jsonl' : 'human';
    if (format === 'jsonl') emitJson(errorResult(code));
    else stderr.write(`错误  ${code}  ${messageForCode(code)}\n`);
    return EXIT.USAGE_ERROR;
  }
  const format = parsed.options.format ?? (isTTY ? 'human' : 'jsonl');
  io.format = format;
  const reportError = (code, extras = {}) => {
    const result = errorResult(code, extras);
    if (format === 'jsonl') emitJson(result);
    else stderr.write(redactText(`错误  ${code}  ${result.error.message}\n`));
    return exitCodeForError(code);
  };

  const defaultInteractiveRepl = Boolean(stdin?.isTTY) && isTTY;
  if (
    parsed.command === 'chat'
    || (!parsed.command && !parsed.options.help && !parsed.options.version
      && (parsed.options.repl || parsed.options.interactive || defaultInteractiveRepl))
  ) {
    parsed.command = 'repl';
  }
  if (parsed.options.help || parsed.command === 'help' || (!parsed.command && !parsed.options.version)) {
    stdout.write(HELP);
    return EXIT.SUCCESS;
  }
  if (parsed.options.version || parsed.command === 'version') {
    const version = {
      cli: CLI_VERSION,
      runtime: await runtimePackageVersion(),
      protocol: PROTOCOL_VERSION,
      platform: host
    };
    if (format === 'jsonl') emitJson({ ok: true, ...version });
    else stdout.write(`dda ${version.cli}\nruntime ${version.runtime}\nprotocol ${version.protocol}\nplatform ${version.platform}\n`);
    return EXIT.SUCCESS;
  }
  if (!COMMANDS.has(parsed.command)) return reportError('UNKNOWN_COMMAND');

  const pathEnv = {
    ...env,
    DDA_PLATFORM: host,
    ...(parsed.options.dataDir ? { DDA_DATA_DIR: parsed.options.dataDir } : {}),
    ...(parsed.options.config ? { DDA_MODEL_CONFIG: parsed.options.config } : {})
  };
  const paths = createPlatformPaths(pathEnv);
  if (!paths.dataDir() || !paths.configDir()) return reportError('STORAGE_ERROR');
  const outcomeLedger = ledgerPath(paths.dataDir());

  // Directory setup creates dataDir/plugins. That must not happen before
  // migrate-data, or a fresh target is reported as TARGET_NONEMPTY.
  if (parsed.command === 'migrate-data') {
    if (!parsed.options.from) return reportError('ARGUMENT_INVALID');
    const report = await migrateDataDirectory({
      sourceRoot: parsed.options.from,
      targetRoot: paths.dataDir(),
      apply: parsed.options.apply === true
    });
    emitJson(report);
    if (report.status === 'FAILED') return EXIT.STORAGE_ERROR;
    if (report.status === 'STOPPED') return EXIT.STORAGE_ERROR;
    return EXIT.SUCCESS;
  }

  try {
    await ensurePlatformDirs(paths);
  } catch (error) {
    return reportError(error?.code === 'ENOSPC' ? 'ENOSPC' : 'STORAGE_ERROR');
  }

  const executionMode = 'CONTROLLED';
  const prepareChildEnv = async (opts = parsed.options) => {
    const effectiveEnv = io.env === undefined && host === 'windows-cli'
      ? await (async () => {
          const mergedEnv = { ...env };
          await syncProcessEnvFromWindowsRegistry({ env: mergedEnv }).catch(() => {});
          return mergedEnv;
        })()
      : env;
    const configPath = opts.config ?? (effectiveEnv.DDA_MODEL_CONFIG?.trim() || undefined);
    const connectorsConfigPath = opts.connectorsConfig ?? (effectiveEnv.DDA_CONNECTORS_CONFIG?.trim() || paths.connectorsConfigPath());
    const [modelKeys, connKeys] = await Promise.all([
      providerKeyNames(configPath ?? paths.modelConfigPath(), effectiveEnv),
      connectorKeyNames(connectorsConfigPath)
    ]);
    const keyNames = [...new Set([...modelKeys, ...connKeys, ...(effectiveEnv.DDA_WECHAT_BOT_TOKEN ? ['DDA_WECHAT_BOT_TOKEN'] : [])])];
    const nextEnv = buildRuntimeEnv(effectiveEnv, { extraKeys: keyNames });
    if (io.env !== undefined) {
      nextEnv.DDA_DISABLE_SYSTEM_ENV_REFRESH ??= '1';
    }
    nextEnv.DDA_PLATFORM = host;
    nextEnv.DDA_RELEASE_CHANNEL = releaseChannelForPolicy('CONTROLLED');
    nextEnv.DDA_DATA_DIR = paths.dataDir();
    delete nextEnv.DDA_BAKED_RELEASE_CHANNEL;
    if (configPath) nextEnv.DDA_MODEL_CONFIG = configPath;
    if (opts.connectorsConfig) nextEnv.DDA_CONNECTORS_CONFIG = opts.connectorsConfig;
    if (opts.wechatConfig) nextEnv.DDA_WECHAT_CONFIG = opts.wechatConfig;
    return nextEnv;
  };

  if (parsed.command === 'repl') {
    if (parsed.subcommand !== undefined) return reportError('ARGUMENT_INVALID');
    return runRepl({
      parsed,
      io,
      stdout,
      stderr,
      stdin,
      env,
      host,
      paths,
      outcomeLedger,
      isTTY,
      stdoutIsTTY,
      approvalTTY,
      stderrColor,
      stdoutColor,
      terminalWidth,
      format,
      reportError,
      emitJson,
      prepareChildEnv,
      runtimeEntry: RUNTIME_ENTRY,
      runCliCommand: (subArgv, subIo) => main(subArgv, subIo)
    });
  }

  let workspace;
  if (parsed.command === 'task' || parsed.command === 'tools' || (parsed.command === 'thread' && parsed.subcommand === 'create')) {
    if (!parsed.options.workspace && !(parsed.command === 'task' && parsed.options.unboundProject)) {
      return reportError(parsed.command === 'task' ? 'ARGUMENT_INVALID' : 'WORKSPACE_NOT_FOUND');
    }
    if (parsed.options.workspace) {
      try {
        workspace = resolveWorkspace(parsed.options.workspace, host);
      } catch (error) {
        return reportError(error.code ?? 'WORKSPACE_NOT_FOUND');
      }
    }
  } else if (parsed.options.workspace) {
    try {
      workspace = resolveWorkspace(parsed.options.workspace, host);
    } catch (error) {
      return reportError(error.code ?? 'WORKSPACE_NOT_FOUND');
    }
  }
  const allowedSubcommands = SUBCOMMANDS[parsed.command];
  if (allowedSubcommands && parsed.subcommand !== undefined && !allowedSubcommands.has(parsed.subcommand)) {
    return reportError('UNKNOWN_COMMAND');
  }
  if ((parsed.command === 'thread' && ['get', 'fork'].includes(parsed.subcommand)) || parsed.command === 'thread-events') {
    if (!parsed.options.threadId) return reportError('ARGUMENT_INVALID');
  }
  if (parsed.command === 'cancel' && (parsed.subcommand ?? 'request') === 'request' && !parsed.options.runId) {
    return reportError('ARGUMENT_INVALID');
  }
  if (parsed.command === 'diagnose' && !parsed.options.threadId && !parsed.options.runId && !parsed.options.title && !parsed.options.rsiSummary && !parsed.options.listErrors) {
    return reportError('ARGUMENT_INVALID');
  }
  if (parsed.command === 'execution-state' && ['get', 'cancel-approval'].includes(parsed.subcommand) && !parsed.options.recordId) {
    return reportError('ARGUMENT_INVALID');
  }
  if (parsed.command === 'support-bundle' && !parsed.options.output) return reportError('ARGUMENT_INVALID');

  let approvalMode;
  let taskPrompt;
  if (parsed.command === 'task') {
    const stdinIsTTY = Boolean(stdin?.isTTY);
    const resolved = await resolveTaskPrompt({
      options: parsed.options,
      executionMode,
      approvalTTY,
      stdin,
      stdinIsTTY,
      readStdin: io.readStdin ?? readStdinText
    });
    if (!resolved.ok) return reportError(resolved.code);
    taskPrompt = resolved.prompt;
    approvalMode = resolved.approvalMode;
    if (!approvalMode || (approvalMode === 'prompt' && !approvalTTY)) return reportError('APPROVAL_UNAVAILABLE');
    // A mode that needs host input but has no reader would leave every
    // request pending until it expires; fail early instead.
    if (approvalMode === 'prompt' && typeof io.readApprovalLine !== 'function') return reportError('APPROVAL_UNAVAILABLE');
    if (approvalMode === 'jsonl' && !io.approvalInput) return reportError('APPROVAL_UNAVAILABLE');
  }

  const childEnv = await prepareChildEnv(parsed.options);
  const configPath = parsed.options.config ?? (childEnv.DDA_MODEL_CONFIG?.trim() || undefined);

  const runtimeArgs = [];
  if (parsed.subcommand && SUBCOMMANDS[parsed.command]) {
    runtimeArgs.push(SUBCOMMAND_ALIASES[parsed.command]?.[parsed.subcommand] ?? parsed.subcommand);
  }
  if (workspace) runtimeArgs.push('--workspace', workspace);
  else if (parsed.command === 'task' && parsed.options.unboundProject) {
    runtimeArgs.push('--workspace', '', '--defer-workspace');
  }
  if (taskPrompt && parsed.options.promptFile && taskPrompt.length > 8000) {
    runtimeArgs.push('--prompt-file', resolve(parsed.options.promptFile));
  } else if (taskPrompt) {
    runtimeArgs.push('--prompt', taskPrompt);
  } else if (parsed.options.prompt) {
    runtimeArgs.push('--prompt', parsed.options.prompt);
  }
  if (parsed.command === 'task') runtimeArgs.push('--execution-mode', executionMode, '--events', 'stdout');
  if (parsed.options.providerId) runtimeArgs.push('--provider-id', parsed.options.providerId);
  if (parsed.options.provider) runtimeArgs.push('--provider', parsed.options.provider);
  if (parsed.options.protocol) runtimeArgs.push('--protocol', parsed.options.protocol);
  if (parsed.options.preset) runtimeArgs.push('--preset', parsed.options.preset);
  if (parsed.options.endpoint) runtimeArgs.push('--endpoint', parsed.options.endpoint);
  if (parsed.options.apiKeyEnv) runtimeArgs.push('--api-key-env', parsed.options.apiKeyEnv);
  if (parsed.options.sessionHeader) runtimeArgs.push('--session-header', parsed.options.sessionHeader);
  if (parsed.options.setActive) runtimeArgs.push('--set-active');
  if (parsed.options.model) runtimeArgs.push('--model', parsed.options.model);
  if (parsed.options.visionModel) runtimeArgs.push('--vision-model', parsed.options.visionModel);
  if (parsed.options.reasoningEffort) runtimeArgs.push('--reasoning-effort', parsed.options.reasoningEffort);
  if (parsed.options.resume) runtimeArgs.push('--resume');
  if (parsed.options.forceResume) runtimeArgs.push('--force-resume');
  if (parsed.options.strictRecovery) runtimeArgs.push('--strict-recovery');
  if (parsed.options.verificationOnly) runtimeArgs.push('--verification-only');
  if (parsed.options.threadId) runtimeArgs.push('--thread-id', parsed.options.threadId);
  if (parsed.options.runId) runtimeArgs.push('--run-id', parsed.options.runId);
  if (parsed.options.full) runtimeArgs.push('--full', 'true');
  if (parsed.options.rsiSummary) runtimeArgs.push('--rsi-summary', 'true');
  if (parsed.options.listErrors) runtimeArgs.push('--list-errors', 'true');
  if (parsed.options.reason) runtimeArgs.push('--reason', parsed.options.reason);
  if (parsed.options.status) runtimeArgs.push('--status', parsed.options.status);
  if (parsed.options.limit) runtimeArgs.push('--limit', parsed.options.limit);
  if (parsed.options.before) runtimeArgs.push('--before', parsed.options.before);
  if (parsed.options.recordType) runtimeArgs.push('--record-type', parsed.options.recordType);
  if (parsed.options.recordId) runtimeArgs.push('--record-id', parsed.options.recordId);
  if (parsed.options.memoryId) runtimeArgs.push('--memory-id', parsed.options.memoryId);
  if (parsed.options.statement) runtimeArgs.push('--statement', parsed.options.statement);
  if (parsed.options.sourceEventIds) runtimeArgs.push('--source-event-ids', parsed.options.sourceEventIds);
  if (parsed.options.supersedesMemoryId) runtimeArgs.push('--supersedes-memory-id', parsed.options.supersedesMemoryId);
  if (parsed.options.accessMode) runtimeArgs.push('--access-mode', parsed.options.accessMode);
  if (parsed.options.strictLeaseCommands) runtimeArgs.push('--strict-lease-commands');
  if (parsed.options.sessionId) runtimeArgs.push('--session-id', parsed.options.sessionId);
  if (parsed.options.title) runtimeArgs.push('--title', parsed.options.title);
  if (parsed.options.tool) runtimeArgs.push('--tool', parsed.options.tool);
  if (parsed.options.input) runtimeArgs.push('--input', parsed.options.input);
  if (parsed.options.output) runtimeArgs.push('--output', parsed.options.output);
  if (parsed.options.skillId) runtimeArgs.push('--skill-id', parsed.options.skillId);
  if (parsed.options.name) runtimeArgs.push('--name', parsed.options.name);
  if (parsed.options.description) runtimeArgs.push('--description', parsed.options.description);
  if (parsed.options.instructions) runtimeArgs.push('--instructions', parsed.options.instructions);
  if (parsed.options.instructionsFile) runtimeArgs.push('--instructions-file', parsed.options.instructionsFile);
  if (parsed.options.matches) runtimeArgs.push('--matches', parsed.options.matches);
  if (parsed.options.roles) runtimeArgs.push('--roles', parsed.options.roles);
  if (parsed.options.enabled !== undefined) runtimeArgs.push('--enabled', parsed.options.enabled);
  if (parsed.options.disabled) runtimeArgs.push('--disabled');
  if (parsed.options.overwrite) runtimeArgs.push('--overwrite');
  if (parsed.options.source) runtimeArgs.push('--source', parsed.options.source);
  if (parsed.options.file) runtimeArgs.push('--file', parsed.options.file);
  if (parsed.options.markdown) runtimeArgs.push('--markdown', parsed.options.markdown);
  if (parsed.options.skillsDir) runtimeArgs.push('--skills-dir', parsed.options.skillsDir);
  if (parsed.options.councilId) runtimeArgs.push('--council-id', parsed.options.councilId);
  if (parsed.options.councilsDir) runtimeArgs.push('--councils-dir', parsed.options.councilsDir);
  if (parsed.options.rounds) runtimeArgs.push('--rounds', parsed.options.rounds);
  if (parsed.options.modelDiversity) runtimeArgs.push('--model-diversity', parsed.options.modelDiversity);
  if (parsed.options.modelIds) runtimeArgs.push('--model-ids', parsed.options.modelIds);
  if (parsed.options.chairModelId) runtimeArgs.push('--chair-model-id', parsed.options.chairModelId);
  if (parsed.options.chairModelTier) runtimeArgs.push('--chair-model-tier', parsed.options.chairModelTier);
  if (parsed.options.experts) runtimeArgs.push('--experts', parsed.options.experts);
  if (parsed.options.expertsFile) runtimeArgs.push('--experts-file', parsed.options.expertsFile);
  if (parsed.options.connectorId) runtimeArgs.push('--connector-id', parsed.options.connectorId);
  if (parsed.options.connectorType) runtimeArgs.push('--connector-type', parsed.options.connectorType);
  if (parsed.options.template) runtimeArgs.push('--template', parsed.options.template);
  if (parsed.options.baseUrl) runtimeArgs.push('--base-url', parsed.options.baseUrl);
  if (parsed.options.url) runtimeArgs.push('--url', parsed.options.url);
  if (parsed.options.transport) runtimeArgs.push('--transport', parsed.options.transport);
  if (parsed.options.command) runtimeArgs.push('--command', parsed.options.command);
  if (parsed.options.args) runtimeArgs.push('--args', parsed.options.args);
  if (parsed.options.cwd) runtimeArgs.push('--cwd', parsed.options.cwd);
  if (parsed.options.env) runtimeArgs.push('--env', parsed.options.env);
  if (parsed.options.secretEnv) runtimeArgs.push('--secret-env', parsed.options.secretEnv);
  if (parsed.options.headers) runtimeArgs.push('--headers', parsed.options.headers);
  if (parsed.options.authType) runtimeArgs.push('--auth-type', parsed.options.authType);
  if (parsed.options.secretRef) runtimeArgs.push('--secret-ref', parsed.options.secretRef);
  if (parsed.options.secretValue) runtimeArgs.push('--secret-value', parsed.options.secretValue);
  if (parsed.options.headerName) runtimeArgs.push('--header-name', parsed.options.headerName);
  if (parsed.options.defaultOwner) runtimeArgs.push('--default-owner', parsed.options.defaultOwner);
  if (parsed.options.defaultRepo) runtimeArgs.push('--default-repo', parsed.options.defaultRepo);
  if (parsed.options.healthPath) runtimeArgs.push('--health-path', parsed.options.healthPath);
  if (parsed.options.allowWrite !== undefined) runtimeArgs.push('--allow-write', parsed.options.allowWrite);
  if (parsed.options.readOnlyTools) runtimeArgs.push('--read-only-tools', parsed.options.readOnlyTools);
  if (parsed.options.allowedTools) runtimeArgs.push('--allowed-tools', parsed.options.allowedTools);
  if (parsed.options.connectorsConfig) runtimeArgs.push('--connectors-config', parsed.options.connectorsConfig);
  if (parsed.options.configJson) runtimeArgs.push('--config-json', parsed.options.configJson);
  if (parsed.options.scheduleId) runtimeArgs.push('--schedule-id', parsed.options.scheduleId);
  if (parsed.options.scheduleKind) runtimeArgs.push('--schedule-kind', parsed.options.scheduleKind);
  if (parsed.options.cron) runtimeArgs.push('--cron', parsed.options.cron);
  if (parsed.options.timeOfDay) runtimeArgs.push('--time-of-day', parsed.options.timeOfDay);
  if (parsed.options.daysOfWeek) runtimeArgs.push('--days-of-week', parsed.options.daysOfWeek);
  if (parsed.options.intervalMinutes) runtimeArgs.push('--interval-minutes', parsed.options.intervalMinutes);
  if (parsed.options.runAt) runtimeArgs.push('--run-at', parsed.options.runAt);
  if (parsed.options.timezone) runtimeArgs.push('--timezone', parsed.options.timezone);
  if (parsed.options.threadMode) runtimeArgs.push('--thread-mode', parsed.options.threadMode);
  if (parsed.options.catchUpPolicy) runtimeArgs.push('--catch-up-policy', parsed.options.catchUpPolicy);
  if (parsed.options.schedulesPath) runtimeArgs.push('--schedules-path', parsed.options.schedulesPath);
  if (parsed.options.intervalMs) runtimeArgs.push('--interval-ms', parsed.options.intervalMs);
  if (parsed.options.qrcode) runtimeArgs.push('--qrcode', parsed.options.qrcode);
  if (parsed.options.toUserId) runtimeArgs.push('--to-user-id', parsed.options.toUserId);
  if (parsed.options.contextToken) runtimeArgs.push('--context-token', parsed.options.contextToken);
  if (parsed.options.allowedUsers) runtimeArgs.push('--allowed-users', parsed.options.allowedUsers);
  if (parsed.options.remoteApproval !== undefined) runtimeArgs.push('--remote-approval', parsed.options.remoteApproval);
  if (parsed.options.image) runtimeArgs.push('--image', parsed.options.image);
  if (parsed.options.wechatConfig) runtimeArgs.push('--wechat-config', parsed.options.wechatConfig);
  if (parsed.options.messageKey) runtimeArgs.push('--message-key', parsed.options.messageKey);
  if (parsed.options.pollerOwner) runtimeArgs.push('--poller-owner', parsed.options.pollerOwner);
  if (parsed.options.text) runtimeArgs.push('--text', parsed.options.text);
  if (parsed.options.error) runtimeArgs.push('--error', parsed.options.error);
  if (parsed.options.ticketId) runtimeArgs.push('--ticket-id', parsed.options.ticketId);
  if (parsed.options.threadKey) runtimeArgs.push('--thread-key', parsed.options.threadKey);
  if (parsed.options.channel) runtimeArgs.push('--channel', parsed.options.channel);
  if (parsed.options.actor) runtimeArgs.push('--actor', parsed.options.actor);
  if (parsed.options.conversationId) runtimeArgs.push('--conversation-id', parsed.options.conversationId);
  if (parsed.options.routerModel) runtimeArgs.push('--router-model', parsed.options.routerModel);
  if (parsed.options.workerModel) runtimeArgs.push('--worker-model', parsed.options.workerModel);
  if (parsed.options.maxWorkers) runtimeArgs.push('--max-workers', parsed.options.maxWorkers);
  if (parsed.options.isolationMode) runtimeArgs.push('--isolation-mode', parsed.options.isolationMode);
  if (parsed.options.allowedPaths) runtimeArgs.push('--allowed-paths', parsed.options.allowedPaths);
  if (parsed.options.allowedCapabilities) runtimeArgs.push('--allowed-capabilities', parsed.options.allowedCapabilities);
  if (parsed.options.allowedCommands) runtimeArgs.push('--allowed-commands', parsed.options.allowedCommands);
  if (parsed.options.heartbeatTimeoutMs) runtimeArgs.push('--heartbeat-timeout-ms', parsed.options.heartbeatTimeoutMs);
  if (parsed.options.maxDurationMs) runtimeArgs.push('--max-duration-ms', parsed.options.maxDurationMs);
  if (parsed.options.superagentDb) runtimeArgs.push('--superagent-db', parsed.options.superagentDb);
  if (parsed.options.superagentConfig) runtimeArgs.push('--superagent-config', parsed.options.superagentConfig);
  if (parsed.options.wechatBridge !== undefined) runtimeArgs.push('--wechat-bridge', parsed.options.wechatBridge);
  if (parsed.options.githubBridge !== undefined) runtimeArgs.push('--github-bridge', parsed.options.githubBridge);
  if (parsed.options.githubConnectorId) runtimeArgs.push('--github-connector-id', parsed.options.githubConnectorId);
  if (parsed.options.githubRepos) runtimeArgs.push('--github-repos', parsed.options.githubRepos);
  if (parsed.options.githubMention !== undefined) runtimeArgs.push('--github-mention', parsed.options.githubMention);
  if (parsed.options.githubAutoComment !== undefined) runtimeArgs.push('--github-auto-comment', parsed.options.githubAutoComment);
  if (parsed.options.dryRun) runtimeArgs.push('--dry-run');
  if (parsed.options.offlineRouter) runtimeArgs.push('--offline-router');
  if (parsed.options.spawnNow) runtimeArgs.push('--spawn-now');
  if (parsed.options.botId) runtimeArgs.push('--bot-id', parsed.options.botId);
  if (parsed.options.handle) runtimeArgs.push('--handle', parsed.options.handle);
  if (parsed.options.roomId) runtimeArgs.push('--room-id', parsed.options.roomId);
  if (parsed.options.roomKind) runtimeArgs.push('--room-kind', parsed.options.roomKind);
  if (parsed.options.botIds) runtimeArgs.push('--bot-ids', parsed.options.botIds);
  if (parsed.options.handoffPolicy) runtimeArgs.push('--handoff-policy', parsed.options.handoffPolicy);
  if (parsed.options.maxHandoffDepth) runtimeArgs.push('--max-handoff-depth', parsed.options.maxHandoffDepth);
  if (parsed.options.inviteCode) runtimeArgs.push('--invite-code', parsed.options.inviteCode);
  if (parsed.options.displayName) runtimeArgs.push('--display-name', parsed.options.displayName);
  if (parsed.options.senderName) runtimeArgs.push('--sender-name', parsed.options.senderName);
  if (parsed.options.replyTo) runtimeArgs.push('--reply-to', parsed.options.replyTo);
  if (parsed.options.routineId) runtimeArgs.push('--routine-id', parsed.options.routineId);
  if (parsed.options.demonstration) runtimeArgs.push('--demonstration', parsed.options.demonstration);
  if (parsed.options.stepsJson) runtimeArgs.push('--steps-json', parsed.options.stepsJson);
  if (parsed.options.triggerPhrases) runtimeArgs.push('--trigger-phrases', parsed.options.triggerPhrases);
  if (parsed.options.spaceId) runtimeArgs.push('--space-id', parsed.options.spaceId);
  if (parsed.options.spaceKind) runtimeArgs.push('--space-kind', parsed.options.spaceKind);
  if (parsed.options.content) runtimeArgs.push('--content', parsed.options.content);
  if (parsed.options.itemsJson) runtimeArgs.push('--items-json', parsed.options.itemsJson);
  if (parsed.options.checkinId) runtimeArgs.push('--checkin-id', parsed.options.checkinId);
  if (parsed.options.memoryScope) runtimeArgs.push('--memory-scope', parsed.options.memoryScope);
  if (parsed.options.fieldTag) runtimeArgs.push('--field-tag', parsed.options.fieldTag);
  if (parsed.options.shareableFields) runtimeArgs.push('--shareable-fields', parsed.options.shareableFields);
  if (parsed.options.specialtyKeywords) runtimeArgs.push('--specialty-keywords', parsed.options.specialtyKeywords);
  if (parsed.options.bothubDb) runtimeArgs.push('--bothub-db', parsed.options.bothubDb);
  if (parsed.options.bothubConfig) runtimeArgs.push('--bothub-config', parsed.options.bothubConfig);
  if (parsed.options.offlineBot) runtimeArgs.push('--offline-bot');
  if (parsed.options.timeoutMs && parsed.command === 'wechat') runtimeArgs.push('--timeout-ms', parsed.options.timeoutMs);
  if (parsed.options.unboundProject) runtimeArgs.push('--unbound-project');
  if (parsed.options.clearSecret) runtimeArgs.push('--clear-secret');
  if (configPath) runtimeArgs.push('--config', configPath);

  const registryPath = join(paths.stateDir(), 'processes.json');
  await reclaimRecordedProcesses(registryPath).catch(() => undefined);
  const supervisor = createProcessSupervisor({ registryPath });
  const active = { record: undefined, runId: undefined };
  let cancelSignal;
  const onSigint = () => {
    if (!active.record) return;
    if (cancelSignal) {
      stderr.write('正在强制结束 runtime\n');
      void supervisor.terminateGroup(active.record.processId, 200);
      return;
    }
    cancelSignal = 'SIGINT';
    stderr.write('正在取消任务\n');
    if (!active.runId) {
      void supervisor.terminateGroup(active.record.processId, 200);
      return;
    }
    const registry = createTaskCancelRegistry({ storagePath: `${paths.resolveStore('trajectory.jsonl')}.cancels.json` });
    void registry.request(active.runId, { reason: 'SIGINT', requestedBy: host }).catch(() => undefined);
  };
  const onSigterm = () => {
    cancelSignal = 'SIGTERM';
    if (active.record) void supervisor.terminateGroup(active.record.processId, 500);
  };
  if (!io.disableSignals) {
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
  }

  const seen = new Set();
  let finalResult;
  let emittedHumanEvents = false;
  // A CONTROLLED task that fails after a declined or expired approval exits
  // with the contract's approval code (5), not a generic runtime error.
  let approvalDeclined = false;
  // Track whether the runtime recorded a cancelled terminal state, and whether
  // it emitted an event this headless CLI cannot interpret (fail closed).
  let observedCancelled = false;
  let unsupportedEvent;
  const policy = 'CONTROLLED';
  try {
    const outcome = await runRuntimeCommand({
      supervisor,
      entry: RUNTIME_ENTRY,
      command: parsed.command,
      args: runtimeArgs,
      env: childEnv,
      cwd: workspace ?? paths.dataDir(),
      timeoutMs: parsed.options.timeoutMs ? Number(parsed.options.timeoutMs) : undefined,
      approvalMode,
      tty: approvalTTY,
      approvalInput: io.approvalInput,
      readApprovalLine: io.readApprovalLine,
      readClarificationLine: io.readClarificationLine,
      onReady: (record) => { active.record = record; },
      onStderr: (line) => {
        if (parsed.options.verbose || format === 'human') stderr.write(`${redactText(line)}\n`);
      },
      onStdout: (event) => {
        if (isRuntimeEvent(event)) {
          active.runId = event.runId;
          const key = `${event.runId}:${event.sequence}:${event.eventId ?? ''}`;
          if (seen.has(key)) return;
          seen.add(key);
          if (event.kind === 'approval.resolved' && event.payload?.state && event.payload.state !== 'APPROVED') approvalDeclined = true;
          if (event.kind === 'run.cancelled' || (event.kind === 'run.state_changed' && event.payload?.state === 'CANCELLED')) observedCancelled = true;
          // Unknown kinds are still preserved and shown below; we only remember
          // that a state-affecting one appeared so the run fails closed.
          if (!unsupportedEvent) {
            const classification = classifyStatefulEvent(event);
            if (classification.unsupported) unsupportedEvent = classification;
          }
          if (format === 'jsonl') emitJson(event);
          else if (!parsed.options.quiet && !isSilentHumanEvent(event)) {
            emittedHumanEvents = true;
            stderr.write(`${humanEventLine(event, { color: stderrColor })}\n`);
          }
          if (event.kind === 'approval.requested' && approvalMode === 'prompt') stderr.write(`${describeApproval(event)}\n`);
          if (event.kind === 'clarification.requested' && approvalMode === 'prompt') stderr.write(`${describeClarification(event)}\n`);
          return;
        }
        finalResult = event;
      }
    });
    if (outcome.timedOut) {
      // A CLI timeout does not mean the action was cancelled; the outcome is
      // unknown. Leave a durable marker so a later `recovery` can see it.
      await recordUnknownOutcome(outcomeLedger, {
        state: 'UNKNOWN',
        reason: 'CLI_TIMEOUT',
        runId: outcome.runId,
        command: parsed.command,
        ...(parsed.options.timeoutMs ? { timeoutMs: Number(parsed.options.timeoutMs) } : {})
      }).catch(() => undefined);
      const unknown = errorResult('TASK_RESULT_UNKNOWN', { runId: outcome.runId, state: 'UNKNOWN' });
      if (format === 'jsonl') emitJson(unknown);
      else stderr.write(`${unknown.error.message}\n`);
      return EXIT.RUNTIME_ERROR;
    }
    if (cancelSignal) {
      // Keep the cancelled terminal state visible to recovery even when the
      // runtime was interrupted before it could record its own.
      if (!observedCancelled) {
        await recordUnknownOutcome(outcomeLedger, {
          state: 'CANCELLED',
          reason: `${cancelSignal}_NO_TERMINAL`,
          runId: active.runId,
          command: parsed.command
        }).catch(() => undefined);
      }
      return cancelSignal === 'SIGINT' ? EXIT.SIGINT : EXIT.CANCELLED;
    }
    if (unsupportedEvent) return reportError(unsupportedEvent.code, { runId: outcome.runId });
    if (outcome.protocolError) return reportError('PROTOCOL_ERROR', { runId: outcome.runId });
    const result = finalResult ?? outcome.objects.find((item) => !isRuntimeEvent(item));
    if (!result) {
      return reportError(outcome.protocolError ? 'PROTOCOL_ERROR' : 'DEPENDENCY_ERROR', { runId: outcome.runId });
    }
    if (format === 'jsonl' && parsed.command === 'task') {
      emitJson(result.ok === false
        ? rebuildFailedTaskResult(result, { approvalDeclined })
        : result);
    }
    if (result.ok === false) {
      const code = typeof result.error === 'string' ? result.error : result.error?.code ?? 'RUNTIME_ERROR';
      if (format === 'jsonl' && parsed.command !== 'task') emitJson(errorResult(code, { runId: result.runId }));
      if (format === 'human') {
        const shown = approvalDeclined ? 'APPROVAL_DENIED' : code;
        stderr.write(redactText(`错误  ${shown}  ${messageForCode(shown)}\n`));
      }
      return approvalDeclined ? EXIT.APPROVAL_DENIED : exitCodeForError(code);
    }
    if (parsed.command === 'support-info') {
      const payload = supportInfo(result, paths, policy, host, await runtimePackageVersion());
      if (format === 'jsonl') emitJson(payload);
      else stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      return EXIT.SUCCESS;
    }
    if (parsed.command === 'recovery') {
      // Surface the CLI's own timeout/interruption markers alongside the
      // runtime reconciliation so an uncertain run is not lost.
      const cliUnknownOutcomes = await readOutcomeLedger(outcomeLedger).catch(() => []);
      const merged = { ...result, cliUnknownOutcomes, cliUnknownOutcomeCount: cliUnknownOutcomes.length };
      if (format === 'jsonl') emitJson(merged);
      else stdout.write(`恢复完成  reconciled=${merged.reconciled ?? 0}  cliUnknownOutcomes=${cliUnknownOutcomes.length}\n`);
      return EXIT.SUCCESS;
    }
    if (format === 'human') {
      if (parsed.command === 'health') {
        const permission = await directoryPermission(paths.dataDir());
        if (permission.wide && !parsed.options.quiet) stderr.write('警告  数据目录权限过宽\n');
        stdout.write(`健康检查通过  ${result.model?.provider ?? ''} ${result.model?.model ?? ''}\n`);
      } else {
        if (parsed.command === 'task' && emittedHumanEvents && !parsed.options.quiet) {
          stderr.write('\n');
        }
        stdout.write(formatHumanCommandResult(parsed.command, parsed.subcommand, result, { color: stdoutColor, width: terminalWidth }));
      }
    } else if (parsed.command === 'health') {
      const permission = await directoryPermission(paths.dataDir());
      emitJson({ ...result, permissions: permission, ...(permission.wide ? { warning: 'DATA_PERMISSION_WIDE' } : {}) });
    } else if (parsed.command !== 'task') emitJson(result);
    return EXIT.SUCCESS;
  } catch (error) {
    const code = String(error?.code ?? error?.message ?? 'RUNTIME_ERROR');
    return reportError(code.includes('ENOENT') ? 'DEPENDENCY_ERROR' : code);
  } finally {
    if (!io.disableSignals) {
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
    }
  }
}

function supportInfo(runtimeResult, paths, policy, host, runtimeVersion) {
  const identity = resolvePlatformIdentity({
    DDA_PLATFORM: host,
    DDA_RELEASE_CHANNEL: releaseChannelForPolicy(policy)
  });
  return {
    ok: true,
    platform: identity.platform,
    architecture: identity.architecture,
    node: process.version,
    cliVersion: CLI_VERSION,
    runtimeVersion,
    protocolVersion: PROTOCOL_VERSION,
    policyChannel: identity.policyChannel,
    executor: identity.executor,
    dataRoot: paths.dataDir(),
    runtime: runtimeResult
  };
}
