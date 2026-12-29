import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createTaskCancelRegistry } from '../../runtime/src/task-cancel-registry.mjs';
import { redactText } from '../../runtime/src/platform/environment-policy.mjs';
import { createProcessSupervisor, reclaimRecordedProcesses } from '../../runtime/src/platform/process-supervisor.mjs';
import { describeApproval } from './approval.mjs';
import { describeClarification } from './clarification.mjs';
import { classifyStatefulEvent } from './event-classification.mjs';
import { EXIT, errorResult, exitCodeForError, messageForCode, rebuildFailedTaskResult } from './exit-codes.mjs';
import { recordUnknownOutcome } from './outcome-ledger.mjs';
import { ANSI, formatHumanCommandResult, humanEventLine, isRuntimeEvent, isSilentHumanEvent } from './render.mjs';
import { runRuntimeCommand } from './runtime-bridge.mjs';
import { resolveWorkspace } from './workspace.mjs';

const HISTORY_LIMIT = 200;
const DOUBLE_SIGINT_EXIT_MS = 3000;
const DEFAULT_PROMPT_LABEL = 'dda> ';
const CONTINUATION_PROMPT_LABEL = '... ';

const PASSTHROUGH_COMMANDS = new Set([
  'health', 'tools', 'memory', 'skill', 'council', 'connector', 'schedule',
  'superagent', 'bothub', 'wechat', 'provider', 'git-audit', 'diagnose',
  'execution-state', 'harness-events', 'model-profile', 'plugin', 'recovery',
  'support-info', 'dashboard', 'metrics', 'capacity', 'thread-events', 'cancel'
]);

const SUBCOMMAND_COMPLETIONS = Object.freeze({
  '/provider': ['list', 'get', 'presets', 'add', 'update', 'use', 'enable', 'disable', 'remove'],
  '/effort': ['auto', 'off', 'low', 'medium', 'high', 'max'],
  '/access': ['CONTROLLED', 'REQUIRE_APPROVAL', 'FULL_ACCESS'],
  '/approval': ['prompt', 'deny'],
  '/stream': ['on', 'off'],
  '/verbose': ['on', 'off'],
  '/quiet': ['on', 'off'],
  '/image': ['clear'],
  '/attach': ['clear'],
  '/workspace': ['--unbound'],
  '/ws': ['--unbound'],
  '/cd': ['--unbound'],
  '/memory': ['list', 'get', 'add', 'verify', 'activate', 'deprecate', 'conflicts'],
  '/skill': ['list', 'get', 'create', 'update', 'delete', 'import'],
  '/council': ['list', 'get', 'create', 'update', 'delete'],
  '/connector': ['list', 'get', 'templates', 'add', 'update', 'delete', 'enable', 'disable', 'test', 'set-secret', 'clear-secret'],
  '/schedule': ['list', 'get', 'create', 'update', 'delete', 'enable', 'disable', 'run-due', 'daemon'],
  '/superagent': ['status', 'config', 'update-config', 'submit', 'tickets', 'ticket', 'threads', 'decisions', 'adopt', 'discard', 'stop', 'watchdog', 'poll-channels', 'tick', 'daemon'],
  '/bothub': ['status', 'bots', 'bot-upsert', 'rooms', 'room-create', 'room-get', 'invite', 'send', 'teach', 'routines', 'routine-run', 'spaces', 'space-upsert', 'pact', 'checkins', 'approve', 'reject'],
  '/wechat': ['status', 'login', 'logout', 'config', 'enable', 'disable', 'poll-once', 'reply', 'send', 'daemon']
});

const BUILTIN_SLASH_COMMANDS = Object.freeze([
  '/help', '/?', '/exit', '/quit', '/q', '/clear', '/say', '/status',
  '/new', '/reset', '/threads', '/history', '/thread', '/use', '/fork',
  '/resume', '/retry', '/workspace', '/ws', '/cd', '/unbound',
  '/model', '/vision', '/effort', '/access', '/approval',
  '/image', '/attach', '/stream', '/verbose', '/quiet',
  ...[...PASSTHROUGH_COMMANDS].map((name) => `/${name}`)
]);

const REPL_HELP = `REPL 交互指令：
  会话管理：
    /new [标题]              开启新会话（/reset 同义）
    /threads [N]             查看会话列表（/history 同义）
    /thread [ID]             查看当前会话或切换到指定会话（/use ID 同义）
    /fork [标题]             从当前会话分叉新会话
    /resume [补充说明]        续接当前会话的断点/暂停任务（/retry 同义）
    /say <文本>              原样发送文本（用于发送以 / 开头的提示词）
  工作区与模型：
    /workspace [PATH|--unbound]  查看或切换工作区（/ws、/cd 同义；--unbound 进入通用对话）
    /unbound                 切换到通用对话模式（不绑定项目）
    /model [MODEL|default]   查看、设置或重置模型
    /vision [MODEL|default]  查看、设置或重置视觉模型
    /effort [auto|off|low|medium|high|max]  查看或设置推理强度
    /access [CONTROLLED|REQUIRE_APPROVAL|FULL_ACCESS]  查看或设置访问模式
    /approval [prompt|deny]  查看或设置审批方式
    /image [clear|PATH...]   管理随下一轮发送的图片（/attach 同义）
  显示与控制：
    /status                  查看当前会话状态
    /stream [on|off]         开关流式输出
    /verbose [on|off]        开关详细日志
    /quiet [on|off]          开关静默事件输出
    /clear                   清屏（仅 TTY）
    /help                    显示本帮助（/? 同义）
    /exit                    退出 REPL（/quit、/q 同义）
  运维命令透传（自动继承当前数据目录、配置、工作区与输出格式）：
    /${[...PASSTHROUGH_COMMANDS].join(' /')}

多行输入：行尾加 \\ 续行，或用 \`\`\` 开启/结束代码块。
快捷键：执行中 Ctrl+C 取消当前任务（再次 Ctrl+C 强制终止）；空闲时连按两次 Ctrl+C 退出。
`;

const paint = (text, code, enabled) => (enabled && code ? `${code}${text}${ANSI.reset}` : text);

function expandHome(inputPath, env = process.env) {
  const raw = String(inputPath ?? '');
  const home = env.HOME || env.USERPROFILE || homedir();
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2));
  return raw;
}

export function tokenizeReplArgs(input) {
  const tokens = [];
  let current = '';
  let inToken = false;
  let quote = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\' && i + 1 < input.length && (input[i + 1] === quote || input[i + 1] === '\\')) {
        current += input[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length && /\s|"|'|\\/u.test(input[i + 1])) {
      current += input[i + 1];
      inToken = true;
      i += 1;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }
  if (inToken) tokens.push(current);
  return tokens;
}

export function replCompleter(line) {
  const text = String(line ?? '');
  if (!text.startsWith('/')) return [[], text];
  const spaceIndex = text.indexOf(' ');
  if (spaceIndex === -1) {
    const hits = BUILTIN_SLASH_COMMANDS.filter((cmd) => cmd.startsWith(text));
    return [hits.length ? hits : BUILTIN_SLASH_COMMANDS, text];
  }
  const cmd = text.slice(0, spaceIndex);
  const rest = text.slice(spaceIndex + 1);
  if (rest.includes(' ')) return [[], text];
  const options = SUBCOMMAND_COMPLETIONS[cmd];
  if (!options) return [[], text];
  const hits = options.filter((opt) => opt.startsWith(rest));
  return [hits.length ? hits : options, rest];
}

function shouldPersistHistoryLine(line) {
  const trimmed = String(line ?? '').trim();
  if (!trimmed) return false;
  if (/secret-value|set-secret/iu.test(trimmed)) return false;
  return true;
}

async function loadReplHistory(historyPath) {
  if (!historyPath) return [];
  try {
    const raw = await readFile(historyPath, 'utf8');
    return raw.split(/\r?\n/u).map((l) => l.trimEnd()).filter(Boolean).slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
}

async function saveReplHistory(historyPath, lines) {
  if (!historyPath) return;
  try {
    await mkdir(dirname(historyPath), { recursive: true, mode: 0o700 });
    const bounded = lines.slice(0, HISTORY_LIMIT).map((l) => redactText(String(l)));
    await writeFile(historyPath, `${bounded.join('\n')}${bounded.length ? '\n' : ''}`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // History persistence is best-effort.
  }
}

function createReplLineReader({ stdin, stderr, interactiveTTY, history = [], onSigint }) {
  let closed = false;
  const bufferedLines = [];
  let activeWaiter;
  let queue = Promise.resolve();
  const recordedHistory = [...history];

  const rl = createInterface({
    input: stdin,
    ...(interactiveTTY
      ? {
          output: stderr,
          terminal: true,
          completer: replCompleter,
          historySize: HISTORY_LIMIT,
          history: [...history]
        }
      : { terminal: false })
  });

  rl.on('line', (line) => {
    if (activeWaiter) {
      const waiter = activeWaiter;
      activeWaiter = undefined;
      waiter.resolve({ kind: 'line', text: typeof line === 'string' ? line : '' });
      return;
    }
    bufferedLines.push(typeof line === 'string' ? line : '');
  });

  rl.on('SIGINT', () => {
    if (typeof onSigint === 'function') onSigint();
  });

  rl.once('close', () => {
    closed = true;
    if (activeWaiter) {
      const waiter = activeWaiter;
      activeWaiter = undefined;
      waiter.resolve({ kind: 'eof' });
    }
  });

  const readSingleLine = (promptText, { discardBuffered = false, showPromptOnNonTTY = false } = {}) =>
    new Promise((resolveWait) => {
      if (discardBuffered) {
        bufferedLines.length = 0;
      } else if (bufferedLines.length > 0) {
        const nextLine = bufferedLines.shift();
        if (showPromptOnNonTTY) {
          try { stderr.write(promptText); } catch { /* ignore */ }
        }
        resolveWait({ kind: 'line', text: nextLine });
        return;
      }
      if (closed) {
        resolveWait({ kind: 'eof' });
        return;
      }
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolveWait(value);
      };
      activeWaiter = {
        resolve: finish,
        cancel: () => finish({ kind: 'cancelled' })
      };
      if (interactiveTTY) {
        rl.setPrompt(promptText);
        rl.prompt(true);
      } else if (showPromptOnNonTTY) {
        try { stderr.write(promptText); } catch { /* ignore */ }
      }
    });

  const enqueueInteraction = (promptText, fallback) => {
    const run = async () => {
      const res = await readSingleLine(promptText, {
        discardBuffered: interactiveTTY,
        showPromptOnNonTTY: true
      });
      if (res.kind !== 'line') return fallback;
      return res.text;
    };
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  let pendingBuffer = [];
  let inFence = false;

  const cancelActiveWaiter = () => {
    if (activeWaiter) {
      const waiter = activeWaiter;
      activeWaiter = undefined;
      waiter.cancel();
      return true;
    }
    return false;
  };

  const clearDraft = () => {
    const hadDraft = pendingBuffer.length > 0 || Boolean(rl.line?.length);
    pendingBuffer = [];
    inFence = false;
    if (interactiveTTY && rl.line) {
      rl.write(null, { ctrl: true, name: 'u' });
    }
    return hadDraft;
  };

  const recordHistory = (text) => {
    if (!shouldPersistHistoryLine(text)) return;
    const redacted = redactText(text);
    const existingIdx = recordedHistory.indexOf(redacted);
    if (existingIdx !== -1) recordedHistory.splice(existingIdx, 1);
    recordedHistory.unshift(redacted);
    if (recordedHistory.length > HISTORY_LIMIT) recordedHistory.length = HISTORY_LIMIT;
  };

  return {
    rl,
    isClosed: () => closed,
    isDone: () => closed && bufferedLines.length === 0 && pendingBuffer.length === 0,
    hasPendingWaiter: () => Boolean(activeWaiter),
    hasDraft: () => pendingBuffer.length > 0 || Boolean(rl.line?.length),
    cancelActiveWaiter,
    clearDraft,
    getHistory: () => [...recordedHistory],
    async readPromptInput(promptLabel = DEFAULT_PROMPT_LABEL) {
      pendingBuffer = [];
      inFence = false;
      while (true) {
        const label = pendingBuffer.length === 0 ? promptLabel : CONTINUATION_PROMPT_LABEL;
        const showPrompt = interactiveTTY;
        if (showPrompt) {
          // handled via rl.setPrompt + rl.prompt
        }
        const res = await readSingleLine(label, { discardBuffered: false, showPromptOnNonTTY: false });
        if (res.kind === 'cancelled') {
          pendingBuffer = [];
          inFence = false;
          return { kind: 'cancelled' };
        }
        if (res.kind === 'eof') {
          if (pendingBuffer.length > 0) {
            const text = pendingBuffer.join('\n');
            pendingBuffer = [];
            inFence = false;
            recordHistory(text);
            return { kind: 'line', text };
          }
          return { kind: 'eof' };
        }
        const rawLine = res.text;
        const trimmed = rawLine.trim();
        if (!inFence && pendingBuffer.length === 0 && trimmed.startsWith('```')) {
          const closingAfterOpen = trimmed.indexOf('```', 3);
          if (closingAfterOpen === -1) {
            inFence = true;
            pendingBuffer.push(rawLine);
            continue;
          }
        } else if (inFence) {
          pendingBuffer.push(rawLine);
          if (trimmed === '```') {
            inFence = false;
            const text = pendingBuffer.join('\n');
            pendingBuffer = [];
            recordHistory(text);
            return { kind: 'line', text };
          }
          continue;
        }
        if (!inFence && rawLine.endsWith('\\') && !rawLine.endsWith('\\\\')) {
          pendingBuffer.push(rawLine.slice(0, -1));
          continue;
        }
        pendingBuffer.push(rawLine);
        const text = pendingBuffer.join('\n');
        pendingBuffer = [];
        recordHistory(text);
        return { kind: 'line', text };
      }
    },
    readApprovalLine() {
      return enqueueInteraction('批准这次操作？[y/N] ', 'n');
    },
    readClarificationLine(event) {
      const hasOptions = Array.isArray(event?.payload?.options) && event.payload.options.length > 0;
      return enqueueInteraction(hasOptions ? '请输入选项编号或自定义回答: ' : '请输入回答: ', '');
    },
    close() {
      closed = true;
      cancelActiveWaiter();
      rl.close();
    }
  };
}

function parseToggle(arg, current) {
  if (arg === undefined || arg === '') return !current;
  const normalized = String(arg).trim().toLowerCase();
  if (['on', 'true', '1', 'yes', 'enable'].includes(normalized)) return true;
  if (['off', 'false', '0', 'no', 'disable'].includes(normalized)) return false;
  return undefined;
}

function formatReplStatus(state, host) {
  return {
    ok: true,
    platform: host,
    workspace: state.unboundProject ? null : state.workspace,
    unboundProject: state.unboundProject,
    threadId: state.threadId ?? null,
    turnCount: state.turnCount,
    lastRunId: state.lastRunId ?? null,
    providerId: state.providerId ?? null,
    model: state.model ?? null,
    visionModel: state.visionModel ?? null,
    reasoningEffort: state.reasoningEffort ?? null,
    accessMode: state.accessMode ?? null,
    approvalMode: state.approvalMode,
    stream: state.stream,
    verbose: state.verbose,
    quiet: state.quiet,
    pendingImages: [...state.pendingImages]
  };
}

function formatStatusHuman(status) {
  const lines = [
    `平台      ${status.platform}`,
    `工作区    ${status.unboundProject ? '通用对话 (--unbound-project)' : (status.workspace ?? '-')}`,
    `会话      ${status.threadId ?? '（下一轮自动创建）'}  turns=${status.turnCount}`,
    `最近运行  ${status.lastRunId ?? '-'}`,
    `模型      ${[status.providerId, status.model ?? '默认'].filter(Boolean).join(' / ')}${status.visionModel ? `  vision=${status.visionModel}` : ''}`,
    `推理强度  ${status.reasoningEffort ?? '默认'}`,
    `访问模式  ${status.accessMode ?? '默认'}`,
    `审批模式  ${status.approvalMode}`,
    `显示选项  stream=${status.stream ? 'on' : 'off'}  verbose=${status.verbose ? 'on' : 'off'}  quiet=${status.quiet ? 'on' : 'off'}`
  ];
  if (status.pendingImages.length > 0) {
    lines.push(`待发图片  ${status.pendingImages.length} 张`);
  }
  return `${lines.join('\n')}\n`;
}

function promptLabelForState(state, { color }) {
  const tag = state.threadId ? ` [${String(state.threadId).slice(0, 8)}]` : '';
  return paint(`dda${tag}> `, `${ANSI.bold}${ANSI.cyan}`, color);
}

export async function runRepl({
  parsed,
  io = {},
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
  reportError,
  emitJson,
  prepareChildEnv,
  runtimeEntry,
  runCliCommand
}) {
  const options = parsed.options;
  const cwd = io.cwd ?? process.cwd();
  const replFormat = options.format === 'jsonl' ? 'jsonl' : 'human';
  const interactiveTTY = Boolean(stdin?.isTTY && stderr?.isTTY);
  const historyPath = interactiveTTY && paths.stateDir() ? join(paths.stateDir(), 'repl_history') : undefined;

  if (options.workspace && options.unboundProject) {
    return reportError('ARGUMENT_INVALID');
  }

  let initialWorkspace;
  let initialUnbound = false;
  let autoUnboundNotice = false;
  const isFilesystemRoot = (p) => /^\/$/u.test(p) || /^[A-Za-z]:[\\/]?$/u.test(p);
  if (options.unboundProject) {
    initialUnbound = true;
  } else if (options.workspace) {
    try {
      initialWorkspace = resolveWorkspace(options.workspace, host);
    } catch (error) {
      return reportError(error?.code ?? 'WORKSPACE_NOT_FOUND');
    }
  } else {
    try {
      const resolvedCwd = resolveWorkspace(cwd, host);
      if (isFilesystemRoot(resolvedCwd)) {
        initialUnbound = true;
        autoUnboundNotice = true;
      } else {
        initialWorkspace = resolvedCwd;
      }
    } catch {
      initialUnbound = true;
      autoUnboundNotice = true;
    }
  }

  if (options.approvalMode === 'jsonl') {
    return reportError('APPROVAL_MODE_INVALID');
  }
  const initialApprovalMode = options.approvalMode ?? (approvalTTY ? 'prompt' : 'deny');
  if (initialApprovalMode === 'prompt' && !approvalTTY) {
    return reportError('APPROVAL_UNAVAILABLE');
  }

  let initialPrompt;
  if (options.prompt !== undefined && options.promptFile !== undefined) {
    return reportError('ARGUMENT_INVALID');
  }
  if (options.promptFile !== undefined) {
    if (!String(options.promptFile).trim()) return reportError('ARGUMENT_INVALID');
    try {
      let raw = await readFile(options.promptFile, 'utf8');
      if (raw.endsWith('\n')) raw = raw.slice(0, -1);
      if (!raw.trim()) return reportError('ARGUMENT_INVALID');
      initialPrompt = raw;
    } catch {
      return reportError('ARGUMENT_INVALID');
    }
  } else if (options.prompt !== undefined) {
    if (!String(options.prompt).trim()) return reportError('PROMPT_REQUIRED');
    initialPrompt = options.prompt;
  }

  const initialImages = [];
  if (options.image) {
    initialImages.push(resolve(initialWorkspace ?? cwd, options.image));
  }

  const state = {
    workspace: initialWorkspace,
    unboundProject: initialUnbound,
    threadId: options.threadId,
    resumeNext: Boolean(options.resume),
    forceResumeNext: Boolean(options.forceResume),
    strictRecoveryNext: Boolean(options.strictRecovery),
    turnCount: 0,
    lastRunId: undefined,
    providerId: options.providerId,
    provider: options.provider,
    protocol: options.protocol,
    endpoint: options.endpoint,
    apiKeyEnv: options.apiKeyEnv,
    model: options.model,
    visionModel: options.visionModel,
    reasoningEffort: options.reasoningEffort,
    accessMode: options.accessMode,
    approvalMode: initialApprovalMode,
    timeoutMs: options.timeoutMs ? Number(options.timeoutMs) : undefined,
    stream: Boolean(options.stream),
    quiet: Boolean(options.quiet),
    verbose: Boolean(options.verbose),
    pendingImages: initialImages,
    format: replFormat
  };

  const registryPath = join(paths.stateDir(), 'processes.json');
  await reclaimRecordedProcesses(registryPath).catch(() => undefined);
  const supervisor = createProcessSupervisor({ registryPath });

  let activeTurn = null;
  let sigtermReceived = false;
  let lastIdleSigintMs = 0;

  let transientActive = false;
  const clearTransient = () => {
    if (!transientActive) return;
    transientActive = false;
    stderr.write('\r\x1b[K');
  };
  const updateTransient = (text) => {
    if (!isTTY || state.format !== 'human' || state.quiet || state.stream) return;
    transientActive = true;
    stderr.write(`\r\x1b[K${paint(text, ANSI.gray, stderrColor)}`);
  };

  let reader;
  const handleSigint = () => {
    if (activeTurn) {
      lastIdleSigintMs = 0;
      reader?.cancelActiveWaiter();
      clearTransient();
      if (!activeTurn.record) return;
      if (activeTurn.cancelSignal) {
        stderr.write('正在强制结束 runtime\n');
        void supervisor.terminateGroup(activeTurn.record.processId, 200).catch(() => undefined);
        return;
      }
      activeTurn.cancelSignal = 'SIGINT';
      stderr.write('正在取消当前任务...\n');
      if (!activeTurn.runId) {
        void supervisor.terminateGroup(activeTurn.record.processId, 200).catch(() => undefined);
        return;
      }
      const registry = createTaskCancelRegistry({
        storagePath: `${paths.resolveStore('trajectory.jsonl')}.cancels.json`
      });
      void registry.request(activeTurn.runId, { reason: 'SIGINT', requestedBy: host }).catch(() => undefined);
      return;
    }
    const hadDraft = reader?.clearDraft() ?? false;
    if (hadDraft) {
      lastIdleSigintMs = 0;
      stderr.write('^C\n');
      reader?.cancelActiveWaiter();
      return;
    }
    const now = Date.now();
    if (lastIdleSigintMs && now - lastIdleSigintMs <= DOUBLE_SIGINT_EXIT_MS) {
      reader?.close();
      return;
    }
    lastIdleSigintMs = now;
    stderr.write('\n（再按一次 Ctrl+C 或输入 /exit 退出）\n');
    reader?.cancelActiveWaiter();
  };

  const handleSigterm = () => {
    sigtermReceived = true;
    if (activeTurn?.record) {
      activeTurn.cancelSignal = 'SIGTERM';
      void supervisor.terminateGroup(activeTurn.record.processId, 500).catch(() => undefined);
    }
    reader?.close();
  };

  const loadedHistory = await loadReplHistory(historyPath);
  reader = createReplLineReader({
    stdin,
    stderr,
    interactiveTTY,
    history: loadedHistory,
    onSigint: handleSigint
  });

  if (!io.disableSignals) {
    process.on('SIGINT', handleSigint);
    process.on('SIGTERM', handleSigterm);
  }

  const useExternalApprovalReader = io.replUseExternalApprovalReader === true;
  const readApprovalLine = useExternalApprovalReader && typeof io.readApprovalLine === 'function'
    ? io.readApprovalLine
    : () => reader.readApprovalLine();
  const readClarificationLine = useExternalApprovalReader && typeof io.readClarificationLine === 'function'
    ? io.readClarificationLine
    : (event) => reader.readClarificationLine(event);

  const info = (line) => {
    clearTransient();
    stderr.write(`${redactText(line)}\n`);
  };

  const showReplError = (code, extras = {}) => {
    clearTransient();
    const result = errorResult(code, extras);
    if (state.format === 'jsonl') emitJson(result);
    else stderr.write(redactText(`错误  ${code}  ${result.error.message}\n`));
  };

  const getRuntimeEnv = async () => prepareChildEnv(options);

  const runRuntimeQuery = async (command, args = []) => {
    const childEnv = await getRuntimeEnv();
    const fullArgs = [...args];
    const configPath = options.config ?? (childEnv.DDA_MODEL_CONFIG?.trim() || undefined);
    if (configPath && !fullArgs.includes('--config')) fullArgs.push('--config', configPath);
    let finalResult;
    const outcome = await runRuntimeCommand({
      supervisor,
      entry: runtimeEntry,
      command,
      args: fullArgs,
      env: childEnv,
      cwd: state.workspace ?? paths.dataDir(),
      timeoutMs: state.timeoutMs,
      onStderr: (line) => {
        if (state.verbose) info(line);
      },
      onStdout: (event) => {
        if (!isRuntimeEvent(event)) finalResult = event;
      }
    });
    if (outcome.timedOut) return { ok: false, error: 'TASK_RESULT_UNKNOWN' };
    if (outcome.protocolError) return { ok: false, error: 'PROTOCOL_ERROR' };
    return finalResult ?? outcome.objects.find((item) => !isRuntimeEvent(item)) ?? { ok: false, error: 'DEPENDENCY_ERROR' };
  };

  const executeReplTurn = async (promptText, { resume = false, forceResume = false, strictRecovery = false } = {}) => {
    const childEnv = await getRuntimeEnv();
    const runtimeArgs = [];
    if (state.unboundProject || !state.workspace) {
      runtimeArgs.push('--workspace', '', '--defer-workspace', '--unbound-project');
    } else {
      runtimeArgs.push('--workspace', state.workspace);
    }
    runtimeArgs.push('--prompt', promptText, '--execution-mode', 'CONTROLLED', '--events', 'stdout');
    if (state.threadId) runtimeArgs.push('--thread-id', state.threadId);
    const useResume = resume || state.resumeNext;
    const useForceResume = forceResume || state.forceResumeNext;
    const useStrictRecovery = strictRecovery || state.strictRecoveryNext;
    if (useResume && state.threadId) runtimeArgs.push('--resume');
    if (useForceResume && state.threadId) runtimeArgs.push('--force-resume');
    if (useStrictRecovery && state.threadId) runtimeArgs.push('--strict-recovery');
    state.resumeNext = false;
    state.forceResumeNext = false;
    state.strictRecoveryNext = false;

    if (state.providerId) runtimeArgs.push('--provider-id', state.providerId);
    if (state.provider) runtimeArgs.push('--provider', state.provider);
    if (state.protocol) runtimeArgs.push('--protocol', state.protocol);
    if (state.endpoint) runtimeArgs.push('--endpoint', state.endpoint);
    if (state.apiKeyEnv) runtimeArgs.push('--api-key-env', state.apiKeyEnv);
    if (state.model) runtimeArgs.push('--model', state.model);
    if (state.visionModel) runtimeArgs.push('--vision-model', state.visionModel);
    if (state.reasoningEffort) runtimeArgs.push('--reasoning-effort', state.reasoningEffort);
    if (state.accessMode) runtimeArgs.push('--access-mode', state.accessMode);

    const imagesToSend = state.pendingImages.splice(0);
    for (const imgPath of imagesToSend) {
      runtimeArgs.push('--image', imgPath);
    }
    const configPath = options.config ?? (childEnv.DDA_MODEL_CONFIG?.trim() || undefined);
    if (configPath) runtimeArgs.push('--config', configPath);
    if (options.connectorsConfig) runtimeArgs.push('--connectors-config', options.connectorsConfig);
    if (options.wechatConfig) runtimeArgs.push('--wechat-config', options.wechatConfig);

    const turnState = { record: undefined, runId: undefined, cancelSignal: undefined };
    activeTurn = turnState;
    lastIdleSigintMs = 0;

    const seen = new Set();
    let finalResult;
    let emittedHumanEvents = false;
    let approvalDeclined = false;
    let observedCancelled = false;
    let unsupportedEvent;
    let resolvedThreadId;
    let reasoningChars = 0;
    let responseChars = 0;
    let streamedChars = 0;
    let streamedToStdout = false;
    let streamedOpenLine = false;
    let streamWasReset = false;

    const closeStreamLine = () => {
      if (streamedOpenLine) {
        stdout.write('\n');
        streamedOpenLine = false;
      }
    };

    try {
      const outcome = await runRuntimeCommand({
        supervisor,
        entry: runtimeEntry,
        command: 'task',
        args: runtimeArgs,
        env: childEnv,
        cwd: state.workspace ?? paths.dataDir(),
        timeoutMs: state.timeoutMs,
        approvalMode: state.approvalMode,
        tty: approvalTTY,
        readApprovalLine,
        readClarificationLine,
        onReady: (record) => {
          turnState.record = record;
          io.onTurnReady?.(record, turnState);
        },
        onStderr: (line) => {
          if (state.verbose) {
            clearTransient();
            closeStreamLine();
            stderr.write(`${redactText(line)}\n`);
          }
        },
        onStdout: (event) => {
          if (isRuntimeEvent(event)) {
            if (typeof event.runId === 'string') turnState.runId = event.runId;
            const key = `${event.runId}:${event.sequence}:${event.eventId ?? ''}`;
            if (seen.has(key)) return;
            seen.add(key);

            if ((event.kind === 'thread.created' || event.kind === 'thread.resumed') && typeof event.payload?.threadId === 'string') {
              resolvedThreadId = event.payload.threadId;
            }
            if (event.kind === 'approval.resolved' && event.payload?.state && event.payload.state !== 'APPROVED') {
              approvalDeclined = true;
            }
            if (event.kind === 'run.cancelled' || (event.kind === 'run.state_changed' && event.payload?.state === 'CANCELLED')) {
              observedCancelled = true;
            }
            if (!unsupportedEvent) {
              const classification = classifyStatefulEvent(event);
              if (classification.unsupported) unsupportedEvent = classification;
            }

            if (event.kind === 'model.reasoning_delta' && typeof event.payload?.text === 'string') {
              reasoningChars += event.payload.text.length;
              updateTransient(`· 思考中 (${reasoningChars} 字)`);
            } else if (event.kind === 'model.text_delta' && typeof event.payload?.text === 'string') {
              const delta = event.payload.text;
              responseChars += delta.length;
              if (state.stream && state.format === 'human') {
                clearTransient();
                const safeDelta = redactText(delta);
                stdout.write(safeDelta);
                streamedToStdout = true;
                streamedChars += safeDelta.length;
                streamedOpenLine = safeDelta.length > 0 ? !safeDelta.endsWith('\n') : streamedOpenLine;
              } else {
                updateTransient(`· 生成回复中 (${responseChars} 字)`);
              }
            } else if (event.kind === 'model.stream_retry') {
              if (streamedToStdout) {
                streamWasReset = true;
                closeStreamLine();
              }
            } else if (event.kind === 'model.request_started') {
              reasoningChars = 0;
              responseChars = 0;
            }

            if (state.format === 'jsonl') {
              emitJson(event);
            } else if (!state.quiet && !isSilentHumanEvent(event)) {
              clearTransient();
              closeStreamLine();
              emittedHumanEvents = true;
              stderr.write(`${humanEventLine(event, { color: stderrColor })}\n`);
            }

            if (event.kind === 'approval.requested' && state.approvalMode === 'prompt') {
              clearTransient();
              closeStreamLine();
              stderr.write(`${describeApproval(event)}\n`);
            }
            if (event.kind === 'clarification.requested' && state.approvalMode === 'prompt') {
              clearTransient();
              closeStreamLine();
              stderr.write(`${describeClarification(event)}\n`);
            }
            return;
          }
          finalResult = event;
        }
      });

      clearTransient();
      closeStreamLine();

      if (resolvedThreadId) state.threadId = resolvedThreadId;
      state.lastRunId = finalResult?.runId ?? outcome.runId ?? turnState.runId ?? state.lastRunId;

      if (outcome.timedOut) {
        await recordUnknownOutcome(outcomeLedger, {
          state: 'UNKNOWN',
          reason: 'CLI_TIMEOUT',
          runId: outcome.runId,
          command: 'task',
          ...(state.timeoutMs ? { timeoutMs: state.timeoutMs } : {})
        }).catch(() => undefined);
        const unknown = errorResult('TASK_RESULT_UNKNOWN', { runId: outcome.runId, state: 'UNKNOWN' });
        if (state.format === 'jsonl') emitJson(unknown);
        else stderr.write(`${unknown.error.message}\n`);
        return;
      }

      if (turnState.cancelSignal) {
        if (!observedCancelled) {
          await recordUnknownOutcome(outcomeLedger, {
            state: 'CANCELLED',
            reason: `${turnState.cancelSignal}_NO_TERMINAL`,
            runId: turnState.runId,
            command: 'task'
          }).catch(() => undefined);
        }
        if (state.format === 'jsonl') emitJson(errorResult('TASK_CANCELLED', { runId: turnState.runId }));
        else stderr.write('任务已取消\n');
        return;
      }

      if (unsupportedEvent) {
        showReplError(unsupportedEvent.code, { runId: outcome.runId });
        if (unsupportedEvent.code === 'PAUSED_UNSUPPORTED' && state.format === 'human') {
          stderr.write('提示：输入 /resume 可继续当前暂停的会话\n');
        }
        return;
      }

      if (outcome.protocolError) {
        showReplError('PROTOCOL_ERROR', { runId: outcome.runId });
        return;
      }

      const result = finalResult ?? outcome.objects.find((item) => !isRuntimeEvent(item));
      if (!result) {
        showReplError('DEPENDENCY_ERROR', { runId: outcome.runId });
        return;
      }
      if (typeof result.threadId === 'string' && result.threadId) {
        state.threadId = result.threadId;
      }

      if (result.ok === false) {
        if (state.format === 'jsonl') {
          emitJson(rebuildFailedTaskResult(result, { approvalDeclined }));
        } else {
          const code = typeof result.error === 'string' ? result.error : result.error?.code ?? 'RUNTIME_ERROR';
          const shown = approvalDeclined ? 'APPROVAL_DENIED' : code;
          stderr.write(redactText(`错误  ${shown}  ${messageForCode(shown)}\n`));
        }
        return;
      }

      state.turnCount += 1;
      if (state.format === 'jsonl') {
        emitJson(result);
      } else {
        if (emittedHumanEvents && !state.quiet && !streamedToStdout) stderr.write('\n');
        if (state.stream && streamedToStdout && !streamWasReset && streamedChars > 0) {
          // Live text deltas already printed to stdout.
          return;
        }
        stdout.write(formatHumanCommandResult('task', undefined, result, { color: stdoutColor, width: terminalWidth }));
      }
    } catch (error) {
      clearTransient();
      closeStreamLine();
      const code = String(error?.code ?? error?.message ?? 'RUNTIME_ERROR');
      showReplError(code.includes('ENOENT') ? 'DEPENDENCY_ERROR' : code);
    } finally {
      activeTurn = null;
    }
  };

  const handlePassthrough = async (commandName, rawArgs) => {
    const tokens = tokenizeReplArgs(rawArgs);
    if (commandName === 'provider' && tokens[0] === 'use' && tokens[1] && !tokens[1].startsWith('--') && !tokens.includes('--provider-id')) {
      tokens.splice(1, 1, '--provider-id', tokens[1]);
    } else if (commandName === 'provider' && tokens[0] === 'get' && tokens[1] && !tokens[1].startsWith('--') && !tokens.includes('--provider-id')) {
      tokens.splice(1, 1, '--provider-id', tokens[1]);
    } else if (commandName === 'diagnose') {
      const hasSelector = tokens.some((t) =>
        t === '--thread-id' || t.startsWith('--thread-id=')
        || t === '--run-id' || t.startsWith('--run-id=')
        || t === '--title' || t.startsWith('--title=')
        || t === '--rsi-summary' || t === '--list-errors'
      );
      if (!hasSelector) {
        if (state.threadId) tokens.push('--thread-id', state.threadId);
        else if (state.lastRunId) tokens.push('--run-id', state.lastRunId);
      }
    } else if (commandName === 'thread-events') {
      const hasThreadId = tokens.some((t) => t === '--thread-id' || t.startsWith('--thread-id='));
      if (!hasThreadId && state.threadId) tokens.push('--thread-id', state.threadId);
    }

    const subArgv = [commandName, ...tokens];
    const hasFlag = (name) => tokens.some((t) => t === name || t.startsWith(`${name}=`));
    if (options.dataDir && !hasFlag('--data-dir')) subArgv.push('--data-dir', options.dataDir);
    if (options.config && !hasFlag('--config')) subArgv.push('--config', options.config);
    if (options.connectorsConfig && !hasFlag('--connectors-config')) subArgv.push('--connectors-config', options.connectorsConfig);
    if (options.wechatConfig && !hasFlag('--wechat-config')) subArgv.push('--wechat-config', options.wechatConfig);
    if (!hasFlag('--format')) subArgv.push('--format', state.format);
    if (state.workspace && !hasFlag('--workspace')) subArgv.push('--workspace', state.workspace);

    const code = await runCliCommand(subArgv, {
      stdout,
      stderr,
      stdin,
      env,
      isTTY,
      stdoutIsTTY,
      approvalTTY,
      disableSignals: true,
      cwd: state.workspace ?? cwd
    });
    if (commandName === 'provider' && tokens[0] === 'use' && code === EXIT.SUCCESS) {
      const idIdx = tokens.indexOf('--provider-id');
      if (idIdx >= 0 && tokens[idIdx + 1]) state.providerId = tokens[idIdx + 1];
    }
  };

  const handleSlashCommand = async (trimmed) => {
    const firstSpace = trimmed.search(/\s/u);
    const cmd = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
    const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

    if (cmd === '/exit' || cmd === '/quit' || cmd === '/q') {
      return { exit: true };
    }
    if (cmd === '/help' || cmd === '/?') {
      stdout.write(REPL_HELP);
      return {};
    }
    if (cmd === '/clear') {
      if (stdoutIsTTY) stdout.write('\x1b[2J\x1b[H');
      return {};
    }
    if (cmd === '/say') {
      if (!rest) {
        showReplError('PROMPT_REQUIRED');
        return {};
      }
      await executeReplTurn(rest);
      return {};
    }
    if (cmd === '/status') {
      const payload = formatReplStatus(state, host);
      if (state.format === 'jsonl') emitJson(payload);
      else stdout.write(formatStatusHuman(payload));
      return {};
    }
    if (cmd === '/new' || cmd === '/reset') {
      state.threadId = undefined;
      state.turnCount = 0;
      state.lastRunId = undefined;
      state.resumeNext = false;
      state.forceResumeNext = false;
      state.strictRecoveryNext = false;
      if (rest && state.workspace) {
        const res = await runRuntimeQuery('thread', ['create', '--workspace', state.workspace, '--title', rest]);
        if (res?.ok !== false && res?.thread?.id) {
          state.threadId = res.thread.id;
          if (state.format === 'jsonl') emitJson({ ok: true, thread: res.thread });
          else info(`已创建新会话  ${res.thread.id}  ${res.thread.title ?? ''}`.trim());
          return {};
        }
        showReplError(typeof res?.error === 'string' ? res.error : res?.error?.code ?? 'RUNTIME_ERROR');
        return {};
      }
      if (state.format === 'jsonl') emitJson({ ok: true, threadId: null });
      else info('已开启新会话（下一轮消息自动创建 Thread）');
      return {};
    }
    if (cmd === '/threads' || cmd === '/history') {
      const args = ['list'];
      if (rest && /^[1-9][0-9]*$/u.test(rest)) args.push('--limit', rest);
      const res = await runRuntimeQuery('thread', args);
      if (res?.ok === false) {
        showReplError(typeof res.error === 'string' ? res.error : res.error?.code ?? 'RUNTIME_ERROR');
        return {};
      }
      if (state.format === 'jsonl') {
        emitJson(res);
      } else {
        const threads = Array.isArray(res?.threads) ? res.threads : [];
        if (threads.length === 0) {
          stdout.write('暂无会话记录\n');
        } else {
          const lines = threads.map((item) => {
            const id = item.id ?? item.threadId ?? '';
            const marker = id && id === state.threadId ? '* ' : '  ';
            const title = String(item.title ?? '').replace(/\s+/gu, ' ').slice(0, 80);
            const status = item.status ?? item.state ?? '';
            return `${marker}${id}  ${status ? `[${status}] ` : ''}${title}`.trimEnd();
          });
          stdout.write(`${lines.join('\n')}\n`);
        }
      }
      return {};
    }
    if (cmd === '/thread' || cmd === '/use') {
      if (!rest) {
        if (!state.threadId) {
          if (state.format === 'jsonl') emitJson({ ok: true, thread: null });
          else stdout.write('当前尚未绑定会话（发送消息后自动创建）\n');
          return {};
        }
        const res = await runRuntimeQuery('thread', ['get', '--thread-id', state.threadId]);
        if (res?.ok === false) {
          showReplError(typeof res.error === 'string' ? res.error : res.error?.code ?? 'RUNTIME_ERROR');
          return {};
        }
        if (state.format === 'jsonl') emitJson(res);
        else stdout.write(formatHumanCommandResult('thread', 'get', res, { color: stdoutColor, width: terminalWidth }));
        return {};
      }
      const res = await runRuntimeQuery('thread', ['get', '--thread-id', rest]);
      if (res?.ok === false || !res?.thread) {
        showReplError(typeof res?.error === 'string' ? res.error : res?.error?.code ?? 'THREAD_NOT_FOUND');
        return {};
      }
      state.threadId = res.thread.id;
      state.turnCount = Array.isArray(res.thread.turns) ? res.thread.turns.length : 0;
      if (typeof res.thread.cwd === 'string' && res.thread.cwd.trim()) {
        try {
          state.workspace = resolveWorkspace(res.thread.cwd, host);
          state.unboundProject = false;
        } catch {
          // Keep existing workspace if historical cwd is no longer available.
        }
      }
      if (state.format === 'jsonl') emitJson({ ok: true, thread: res.thread, workspace: state.workspace ?? null });
      else info(`已切换到会话  ${state.threadId}  turns=${state.turnCount}`);
      return {};
    }
    if (cmd === '/fork') {
      if (!state.threadId) {
        showReplError('ARGUMENT_INVALID');
        return {};
      }
      const args = ['fork', '--thread-id', state.threadId];
      if (rest) args.push('--title', rest);
      const res = await runRuntimeQuery('thread', args);
      if (res?.ok === false || !res?.thread) {
        showReplError(typeof res?.error === 'string' ? res.error : res?.error?.code ?? 'RUNTIME_ERROR');
        return {};
      }
      state.threadId = res.thread.id;
      state.turnCount = Array.isArray(res.thread.turns) ? res.thread.turns.length : state.turnCount;
      if (state.format === 'jsonl') emitJson({ ok: true, thread: res.thread });
      else info(`已分叉并切换到新会话  ${state.threadId}`);
      return {};
    }
    if (cmd === '/resume' || cmd === '/retry') {
      if (!state.threadId) {
        showReplError('ARGUMENT_INVALID');
        return {};
      }
      await executeReplTurn(rest || '继续', { resume: true });
      return {};
    }
    if (cmd === '/unbound') {
      const changed = !state.unboundProject || state.workspace !== undefined;
      state.workspace = undefined;
      state.unboundProject = true;
      if (changed) {
        state.threadId = undefined;
        state.turnCount = 0;
      }
      if (state.format === 'jsonl') emitJson({ ok: true, workspace: null, unboundProject: true });
      else info('已切换到通用对话模式（--unbound-project）');
      return {};
    }
    if (cmd === '/workspace' || cmd === '/ws' || cmd === '/cd') {
      if (!rest) {
        if (state.format === 'jsonl') emitJson({ ok: true, workspace: state.workspace ?? null, unboundProject: state.unboundProject });
        else stdout.write(`${state.unboundProject ? '通用对话 (--unbound-project)' : (state.workspace ?? '-')}\n`);
        return {};
      }
      if (rest === '--unbound') {
        return handleSlashCommand('/unbound');
      }
      const expanded = expandHome(rest, env);
      let nextWorkspace;
      try {
        nextWorkspace = resolveWorkspace(expanded, host);
      } catch (error) {
        showReplError(error?.code ?? 'WORKSPACE_NOT_FOUND');
        return {};
      }
      if (nextWorkspace !== state.workspace || state.unboundProject) {
        state.workspace = nextWorkspace;
        state.unboundProject = false;
        state.threadId = undefined;
        state.turnCount = 0;
      }
      if (state.format === 'jsonl') emitJson({ ok: true, workspace: state.workspace, unboundProject: false });
      else info(`工作区已切换至  ${state.workspace}（已重置会话）`);
      return {};
    }
    if (cmd === '/model') {
      if (rest) {
        state.model = ['default', 'reset', 'off'].includes(rest.toLowerCase()) ? undefined : rest;
      }
      if (state.format === 'jsonl') emitJson({ ok: true, model: state.model ?? null });
      else stdout.write(`model=${state.model ?? '默认'}\n`);
      return {};
    }
    if (cmd === '/vision') {
      if (rest) {
        state.visionModel = ['default', 'reset', 'off'].includes(rest.toLowerCase()) ? undefined : rest;
      }
      if (state.format === 'jsonl') emitJson({ ok: true, visionModel: state.visionModel ?? null });
      else stdout.write(`visionModel=${state.visionModel ?? '默认'}\n`);
      return {};
    }
    if (cmd === '/effort') {
      if (rest) {
        const normalized = rest.toLowerCase();
        const mapped = normalized === 'none' ? 'off' : normalized;
        if (!['auto', 'off', 'low', 'medium', 'high', 'max'].includes(mapped)) {
          showReplError('ARGUMENT_INVALID');
          return {};
        }
        state.reasoningEffort = mapped;
      }
      if (state.format === 'jsonl') emitJson({ ok: true, reasoningEffort: state.reasoningEffort ?? null });
      else stdout.write(`reasoningEffort=${state.reasoningEffort ?? '默认'}\n`);
      return {};
    }
    if (cmd === '/access') {
      if (rest) {
        const upper = rest.toUpperCase();
        if (!['CONTROLLED', 'REQUIRE_APPROVAL', 'FULL_ACCESS'].includes(upper)) {
          showReplError('ARGUMENT_INVALID');
          return {};
        }
        state.accessMode = upper;
      }
      if (state.format === 'jsonl') emitJson({ ok: true, accessMode: state.accessMode ?? null });
      else stdout.write(`accessMode=${state.accessMode ?? '默认'}\n`);
      return {};
    }
    if (cmd === '/approval') {
      if (rest) {
        const nextMode = rest.toLowerCase();
        if (!['prompt', 'deny'].includes(nextMode)) {
          showReplError('APPROVAL_MODE_INVALID');
          return {};
        }
        if (nextMode === 'prompt' && !approvalTTY) {
          showReplError('APPROVAL_UNAVAILABLE');
          return {};
        }
        state.approvalMode = nextMode;
      }
      if (state.format === 'jsonl') emitJson({ ok: true, approvalMode: state.approvalMode });
      else stdout.write(`approvalMode=${state.approvalMode}\n`);
      return {};
    }
    if (cmd === '/image' || cmd === '/attach') {
      if (!rest) {
        if (state.format === 'jsonl') emitJson({ ok: true, pendingImages: [...state.pendingImages] });
        else stdout.write(state.pendingImages.length ? `${state.pendingImages.join('\n')}\n` : '暂无待发送图片\n');
        return {};
      }
      if (rest.toLowerCase() === 'clear') {
        state.pendingImages.length = 0;
        if (state.format === 'jsonl') emitJson({ ok: true, pendingImages: [] });
        else info('已清空待发送图片');
        return {};
      }
      const tokens = tokenizeReplArgs(rest);
      const added = [];
      for (const token of tokens) {
        const candidate = resolve(state.workspace ?? cwd, expandHome(token, env));
        try {
          const infoStat = await stat(candidate);
          if (!infoStat.isFile()) {
            showReplError('ARGUMENT_INVALID');
            return {};
          }
          added.push(candidate);
        } catch {
          showReplError('ARGUMENT_INVALID');
          return {};
        }
      }
      state.pendingImages.push(...added);
      if (state.format === 'jsonl') emitJson({ ok: true, pendingImages: [...state.pendingImages] });
      else info(`已添加 ${added.length} 张图片（当前共 ${state.pendingImages.length} 张）`);
      return {};
    }
    if (cmd === '/stream') {
      const next = parseToggle(rest, state.stream);
      if (next === undefined) {
        showReplError('ARGUMENT_INVALID');
        return {};
      }
      state.stream = next;
      if (state.format === 'jsonl') emitJson({ ok: true, stream: state.stream });
      else stdout.write(`stream=${state.stream ? 'on' : 'off'}\n`);
      return {};
    }
    if (cmd === '/verbose') {
      const next = parseToggle(rest, state.verbose);
      if (next === undefined) {
        showReplError('ARGUMENT_INVALID');
        return {};
      }
      state.verbose = next;
      if (next) state.quiet = false;
      if (state.format === 'jsonl') emitJson({ ok: true, verbose: state.verbose, quiet: state.quiet });
      else stdout.write(`verbose=${state.verbose ? 'on' : 'off'}\n`);
      return {};
    }
    if (cmd === '/quiet') {
      const next = parseToggle(rest, state.quiet);
      if (next === undefined) {
        showReplError('ARGUMENT_INVALID');
        return {};
      }
      state.quiet = next;
      if (next) state.verbose = false;
      if (state.format === 'jsonl') emitJson({ ok: true, quiet: state.quiet, verbose: state.verbose });
      else stdout.write(`quiet=${state.quiet ? 'on' : 'off'}\n`);
      return {};
    }

    const commandName = cmd.slice(1);
    if (PASSTHROUGH_COMMANDS.has(commandName)) {
      await handlePassthrough(commandName, rest);
      return {};
    }

    if (state.format === 'jsonl') emitJson(errorResult('UNKNOWN_COMMAND'));
    else stderr.write(`未知 REPL 指令 ${cmd}，输入 /help 查看可用指令\n`);
    return {};
  };

  try {
    if (state.format === 'human' && !state.quiet) {
      const wsLabel = state.unboundProject ? '通用对话 (--unbound-project)' : state.workspace;
      stderr.write(`${paint('dda REPL', `${ANSI.bold}${ANSI.cyan}`, stderrColor)}  workspace=${wsLabel}  approval=${state.approvalMode}${state.threadId ? `  thread=${state.threadId}` : ''}\n`);
      if (autoUnboundNotice) {
        stderr.write('提示：当前目录未直接绑定为项目工作区，已进入通用对话模式（可用 /workspace <PATH> 绑定项目）。\n');
      }
      stderr.write('输入 /help 查看指令，/exit 退出；Ctrl+C 取消当前任务，连按两次 Ctrl+C 退出。\n');
    }

    if (initialPrompt !== undefined) {
      await executeReplTurn(initialPrompt, {
        resume: state.resumeNext,
        forceResume: state.forceResumeNext,
        strictRecovery: state.strictRecoveryNext
      });
    }

    while (!sigtermReceived && !reader.isDone()) {
      const label = promptLabelForState(state, { color: stderrColor });
      const input = await reader.readPromptInput(label);
      if (input.kind === 'eof') break;
      if (input.kind === 'cancelled') continue;
      const text = input.text;
      const trimmed = text.trim();
      if (!trimmed) {
        if (state.pendingImages.length > 0) {
          await executeReplTurn('');
        }
        continue;
      }
      if (trimmed.startsWith('/')) {
        const result = await handleSlashCommand(trimmed);
        if (result?.exit) break;
        continue;
      }
      await executeReplTurn(text);
    }

    if (sigtermReceived) return EXIT.CANCELLED;
    return EXIT.SUCCESS;
  } catch (error) {
    const code = String(error?.code ?? error?.message ?? 'RUNTIME_ERROR');
    return reportError(code.includes('ENOENT') ? 'DEPENDENCY_ERROR' : code);
  } finally {
    reader.close();
    await saveReplHistory(historyPath, reader.getHistory());
    if (!io.disableSignals) {
      process.off('SIGINT', handleSigint);
      process.off('SIGTERM', handleSigterm);
    }
  }
}
