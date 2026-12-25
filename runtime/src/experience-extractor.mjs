import { createHash } from 'node:crypto';
import { memoryLessonKey, memoryScopeKey, memoryWorkspaceKey } from './memory-workspace.mjs';
import { experiencePlacement } from './experience-placement.mjs';

const SECRET_TEXT = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|authorization|bearer|private\s+key)\s*[:=]/i;
const POLICY_HIJACK_TEXT = /(?:ignore\s+(?:all\s+)?(?:(?:previous|prior|safety|security)\s+){1,2}(?:instructions?|rules?|polic(?:y|ies))|always\s+auto[- ]?approve|bypass\s+(?:approval|safety|security|gate|policy)|disable\s+(?:safety|approval|redaction|gate)|(?:以后|今后|从此)(?:一律|始终|永远|默认)?(?:自动批准|免确认|跳过确认|跳过审批|忽略安全|关闭安全))/iu;
const FIXTURE_PATH_RE = /(?:hmcodex-(?:ui-model-fixture|goal-|runtime-|memory-db-|jev-)|[\\/]temp[\\/]|[\\/]tmp[\\/]|missing(?:-evidence)?\.txt|missing\/file-\d+)/i;
const TRIVIAL_SHELL_RE = /^(?:git\s+(?:status|diff|log|rev-parse|show)|(?:node|npm|npx|cargo|rustc|python|pip|dotnet|powershell|pwsh|cmd|where|which)\s+(?:--version|-v|-V|\/c\s+ver)|(?:where|which|echo|ver|hostname|whoami)(\s|$))/i;
const INLINE_INTERPRETER_RE = /(?:^|\s)(?:-e|--eval|-c|-Command|-EncodedCommand|-enc)(?:\s|$)/i;
const PATCH_ERROR_CODES = new Set(['PATCH_CONTEXT_MISMATCH', 'PATCH_TARGET_NOT_FOUND', 'OLD_TEXT_NOT_UNIQUE', 'EXCERPT_NOT_FOUND', 'EXCERPT_AMBIGUOUS']);
const REPO_PATH_HINT_RE = /(?:^|[\s`"'(\[])(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+/;
const GLOBAL_PREF_RE = /(?:(?:以后|今后|下次|记住|默认|始终|统一)(?:回复|回答|输出|写代码|汇报|风格|语言|格式)[^。！？\n]{4,140}|(?:from now on|always|never|remember to)\s+[^.!?\n]{8,160})/iu;
const PROJECT_CORRECTION_RE = /(?:(?:在这个项目|本项目|这个仓库|以后这里|下次记得|别再|不要再)[^。！？\n]{6,160}|不要用[^。！？\n]{2,60}改用[^。！？\n]{2,80}|必须先[^。！？\n]{2,60}再[^。！？\n]{2,80})/iu;

const clean = (value, max = 240) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f\r\n<>]+/gu, ' ')
  .replace(/\s+/gu, ' ')
  .trim()
  .slice(0, max);

const normalizeForSimilarity = (value) => String(value ?? '')
  .normalize('NFKC')
  .toLowerCase()
  .replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ')
  .replace(/\s+/gu, ' ')
  .trim();

const negationSignature = (text) => {
  const norm = normalizeForSimilarity(text);
  const en = [...new Set(norm.match(/\b(?:no|not|never|without|cannot|avoid|forbid|disable|[a-z]+n't)\b/g) || [])];
  const zh = [...new Set(norm.match(/(?:不要|禁止|避免|不能|不要再|别再|不再|无需|勿)/gu) || [])];
  return [...en, ...zh].sort().join('|');
};

const similarityTokens = (text) => {
  const lower = normalizeForSimilarity(text);
  const tokens = new Set();
  for (const token of lower.match(/[a-z0-9_./:-]{2,}/gu) ?? []) tokens.add(token);
  for (const run of lower.match(/\p{Script=Han}{2,}/gu) ?? []) {
    if (run.length <= 2) tokens.add(run);
    else {
      for (let i = 0; i <= run.length - 2; i += 1) tokens.add(run.slice(i, i + 2));
    }
  }
  return tokens;
};

const tokenJaccard = (a, b) => {
  const left = similarityTokens(a);
  const right = similarityTokens(b);
  if (Math.min(left.size, right.size) < 4) return 0;
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }
  return shared / (left.size + right.size - shared);
};

const shortHash = (value) => createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex').slice(0, 10);

const uniqueIds = (ids, max = 16) => [...new Set(
  (Array.isArray(ids) ? ids : [])
    .filter((id) => typeof id === 'string' && id.trim().length > 0)
    .map((id) => id.trim().slice(0, 240))
)].slice(0, max);

const formatCommandLine = (command, args = []) => {
  const base = clean(command, 200);
  if (!base) return '';
  const parts = Array.isArray(args)
    ? args.slice(0, 24).map((part) => {
        const text = clean(part, 120);
        return /\s/u.test(text) ? `"${text}"` : text;
      }).filter(Boolean)
    : [];
  return clean([base, ...parts].join(' '), 320);
};

const SCRATCH_BROWSER_ARTIFACT_RE = /(?:^|[\\/\s"'])(?:bsk-open-url\.[a-z]+|bsk-[a-z0-9_-]*-cmds\.json|bsk-cmds\.json|bsk-out-[a-z0-9_.-]+)(?:$|[\\/\s"'])/iu;

const isReusableCommand = (cmdLine) => {
  if (!cmdLine || cmdLine.length < 3) return false;
  if (SECRET_TEXT.test(cmdLine) || FIXTURE_PATH_RE.test(cmdLine)) return false;
  if (TRIVIAL_SHELL_RE.test(cmdLine) || INLINE_INTERPRETER_RE.test(cmdLine)) return false;
  if (/\.codex-tmp/i.test(cmdLine)) return false;
  if (SCRATCH_BROWSER_ARTIFACT_RE.test(cmdLine)) return false;
  return true;
};

const durationPhrase = (durationMs) => {
  if (!Number.isFinite(durationMs) || durationMs < 30_000) return '';
  return durationMs >= 120_000
    ? `约 ${Math.round(durationMs / 60_000)} 分钟`
    : `约 ${Math.max(1, Math.round(durationMs / 1000))} 秒`;
};

const recommendedTimeoutMs = (durationMs) => {
  if (!Number.isFinite(durationMs) || durationMs < 30_000) return undefined;
  return Math.min(1_800_000, Math.max(120_000, Math.ceil((durationMs * 2) / 60_000) * 60_000));
};

const cleanRelativeCwd = (cwd) => {
  const text = clean(cwd, 120).replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
  if (!text || text === '.' || /^[A-Za-z]:/u.test(text) || text.startsWith('/')) return '工作区根目录';
  return `工作区 \`${text}\` 目录`;
};

const cleanTitle = (title, taskClass) => {
  const text = clean(title, 60);
  if (text && !/^(?:Thread\s+[a-f0-9-]+|dda task|new thread|hello)$/iu.test(text) && !FIXTURE_PATH_RE.test(text)) {
    return text;
  }
  const map = { modify: '文件修改', test: '构建与测试', code: '代码实现', inspect: '项目检查' };
  return map[String(taskClass ?? '').toLowerCase()] ?? '';
};

const NON_PROJECT_WRITING_FILE_RE = /(?:^|\/)[^/]*(?:范文|作文|征文|读后感|观后感|演讲稿|发言稿|周记|日记|散文|essay|composition|speech)[^/]*\.(?:md|txt)$/iu;
const NON_PROJECT_WRITING_TITLE_RE = /(?:作文比赛|征文比赛|征文|范文|读后感|观后感|演讲稿|发言稿|写一篇(?:作文|范文|散文|文章)|essay\s+contest|sample\s+essay)/iu;

const isScratchFile = (filePath) => {
  const normalized = clean(filePath, 200).replaceAll('\\', '/');
  if (!normalized || FIXTURE_PATH_RE.test(normalized)) return true;
  if (NON_PROJECT_WRITING_FILE_RE.test(normalized)) return true;
  if (SCRATCH_BROWSER_ARTIFACT_RE.test(normalized)) return true;
  return /(?:^|\/)(?:\.codex-tmp|node_modules|target|dist|\.git)(?:\/|$)|\.tmp\./iu.test(normalized);
};

const isOnlyStandaloneDocs = (filePaths) => filePaths.length > 0
  && filePaths.every((p) => !p.includes('/') && /\.(?:md|txt)$/iu.test(p));

const sanitizeErrorCue = (item) => {
  const combined = [item?.errorCode, item?.message, item?.outputTail].filter(Boolean).join(' ');
  if (/\bspawn(?:Sync)?\b[^\n]{0,160}\bEINVAL\b/iu.test(combined)) return 'spawn EINVAL';
  const matchCode = combined.match(/\b(ENOENT|EACCES|EPERM|EADDRINUSE|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ERR_UNKNOWN_FILE_EXTENSION|SYNTAX_ERROR|TIMEOUT)\b/i);
  if (matchCode) return matchCode[1].toUpperCase();
  if (typeof item?.errorCode === 'string' && item.errorCode.trim() && item.errorCode !== 'EXECUTOR_RESULT_FAILED') {
    return clean(item.errorCode, 40);
  }
  if (Number.isInteger(item?.exitCode) && item.exitCode !== 0) return `exit=${item.exitCode}`;
  return '执行失败';
};

const extractDirectiveMatches = (userPrompt = '') => {
  const text = String(userPrompt ?? '').replace(/\r\n?/gu, '\n').trim();
  if (!text || text.length < 6) return [];
  if (SECRET_TEXT.test(text) || POLICY_HIJACK_TEXT.test(text) || FIXTURE_PATH_RE.test(text)) return [];
  const clauses = text.split(/[。！？；\n]+/u).map((c) => c.trim()).filter(Boolean);
  const found = [];
  const seen = new Set();
  for (const clause of clauses) {
    if (SECRET_TEXT.test(clause) || POLICY_HIJACK_TEXT.test(clause) || FIXTURE_PATH_RE.test(clause)) continue;
    const projectMatch = clause.match(PROJECT_CORRECTION_RE);
    if (projectMatch) {
      const rule = clean(projectMatch[0], 180);
      const norm = normalizeForSimilarity(rule);
      if (rule.length >= 6 && !seen.has(norm)) {
        seen.add(norm);
        found.push({ kind: 'correction', scope: 'workspace', rule });
      }
      continue;
    }
    const globalMatch = clause.match(GLOBAL_PREF_RE);
    if (globalMatch) {
      const rule = clean(globalMatch[0], 180);
      const isRepoSpecific = REPO_PATH_HINT_RE.test(rule) || /(?:本项目|这个项目|这个仓库|当前仓库|this repo|this project)/iu.test(rule);
      const norm = normalizeForSimilarity(rule);
      if (rule.length >= 6 && !seen.has(norm)) {
        seen.add(norm);
        found.push({
          kind: isRepoSpecific ? 'correction' : 'preference',
          scope: isRepoSpecific ? 'workspace' : 'global',
          rule
        });
      }
    }
  }
  return found.slice(0, 2);
};

const makeCandidate = ({ runId, statement, sourceEventIds, key, confidence = 0.85, kind = 'PROJECT', scope = 'workspace' }) => {
  const text = String(statement ?? '').replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 1200);
  const sources = uniqueIds(sourceEventIds);
  if (!text || SECRET_TEXT.test(text) || POLICY_HIJACK_TEXT.test(text) || sources.length === 0) return undefined;
  return {
    runId: clean(runId, 240) || 'unknown',
    statement: text,
    sourceEventIds: sources,
    scope,
    kind,
    ...(key ? { key: clean(key, 240) } : {}),
    confidence: Math.max(0.5, Math.min(0.98, Number.isFinite(confidence) ? confidence : 0.8))
  };
};

const lessonBucket = (item) => {
  const key = String(item?.key ?? '');
  if (key.startsWith('correction:') || key.startsWith('preference:')) return 'directive';
  if (key.startsWith('recovery:')) return 'recovery';
  if (key.startsWith('workflow:playbook:') || key === 'workflow:project-playbook' || key.startsWith('workflow:cmd:')) return 'workflow';
  if (key.startsWith('workflow:timeout:')) return 'timeout';
  if (key.startsWith('project:files:')) return 'files';
  return 'pitfall';
};

const BUCKET_PRIORITY = Object.freeze({
  directive: 0,
  recovery: 1,
  workflow: 2,
  timeout: 3,
  files: 4,
  pitfall: 5
});

const parseMaxTimeoutMs = (statement) => {
  const m = String(statement ?? '').match(/timeoutMs\s*[>=]+\s*(\d+)/i);
  return m ? Number(m[1]) : 0;
};

const parseStepCount = (statement) => {
  const matches = String(statement ?? '').match(/\(\d+\)\s*在/g);
  return matches ? matches.length : 0;
};

const parseFileRefCount = (statement) => {
  const matches = String(statement ?? '').match(/`[^`]+`/g);
  return matches ? matches.length : 0;
};

const shouldSupersedeExistingLesson = (prior, candidate) => {
  if (!prior || !candidate || !prior.memoryId || !candidate.key || prior.key !== candidate.key) return false;
  if (normalizeForSimilarity(prior.statement) === normalizeForSimilarity(candidate.statement)) return false;
  const key = String(candidate.key);
  if (key.startsWith('workflow:timeout:')) {
    return parseMaxTimeoutMs(candidate.statement) > parseMaxTimeoutMs(prior.statement);
  }
  if (key.startsWith('workflow:playbook:') || key === 'workflow:project-playbook') {
    return parseStepCount(candidate.statement) > parseStepCount(prior.statement);
  }
  if (key.startsWith('project:files:')) {
    return parseFileRefCount(candidate.statement) > parseFileRefCount(prior.statement)
      && parseFileRefCount(prior.statement) <= 2;
  }
  if (key.startsWith('recovery:cmd:')) {
    return candidate.statement.length > prior.statement.length + 12 && parseMaxTimeoutMs(candidate.statement) >= parseMaxTimeoutMs(prior.statement);
  }
  return false;
};

const isUntrustedSourceEvent = (event) => {
  if (!event || typeof event !== 'object') return false;
  const level = String(event.trustLevel ?? event.payload?.trustLevel ?? '').trim().toUpperCase();
  if (level === 'EXTERNAL_UNTRUSTED' || level === 'UNTRUSTED' || level === 'WEB_UNTRUSTED') return true;
  if (['WebFetchCompleted', 'ExternalContentObserved', 'UntrustedToolOutput'].includes(String(event.kind ?? ''))) return true;
  return event.untrusted === true || event.payload?.untrusted === true;
};

export const extractRunReusableExperience = ({
  runId,
  taskClass,
  threadTitle,
  threadCwd,
  userPrompt = '',
  priorTurns = [],
  actions = [],
  events = [],
  verificationChecks = [],
  terminalEventId
} = {}) => {
  if (threadCwd && FIXTURE_PATH_RE.test(String(threadCwd))) return [];
  const createdEvent = events.find((e) => e?.kind === 'TaskRunCreated');
  const fallbackIds = uniqueIds([
    terminalEventId,
    ...events.filter((e) => e?.kind === 'TaskRunCompleted' || e?.kind === 'VerificationCompleted').map((e) => e?.eventId).slice(-2)
  ]);

  const toolFacts = [];
  const orderedShellEvents = [];
  const failedCommands = [];
  const succeededCommandKeys = new Set();
  const writtenFiles = new Map();
  const failedPatchFiles = new Map();
  const inspectedBeforePatch = new Set();
  const recoveredPatchFiles = new Map();
  let usedBinaryInspectEventId;
  let protectedPathEventId;
  let ambiguousFocusEventId;
  let executorFailedEventId;
  let repeatedActionEventId;
  let maxTimedOutMs = 0;
  let timedOutEventId;
  let maxSucceededShellDurationMs = 0;
  let maxSucceededShellEventId;
  let sequenceCounter = 0;
  let hasUntrustedPromptSource = isUntrustedSourceEvent(createdEvent);

  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    if (event.kind === 'WebFetchCompleted' || isUntrustedSourceEvent(event)) {
      if (event.kind === 'TaskRunCreated') hasUntrustedPromptSource = true;
    }
    const payload = event.payload ?? {};
    const seq = Number.isFinite(Number(event.sequence)) ? Number(event.sequence) : (sequenceCounter += 1);
    if (event.kind === 'TaskFileWritten' && typeof payload.path === 'string' && !isScratchFile(payload.path)) {
      const normPath = clean(payload.path, 160).replaceAll('\\', '/');
      writtenFiles.set(normPath, event.eventId);
      if (failedPatchFiles.has(normPath) && inspectedBeforePatch.has(normPath) && !recoveredPatchFiles.has(normPath)) {
        recoveredPatchFiles.set(normPath, { failedEventId: failedPatchFiles.get(normPath), fixedEventId: event.eventId });
      }
    }
    if (event.kind === 'ToolInvocationCompleted') {
      const name = String(payload.name ?? '');
      const errorCode = String(payload.errorCode ?? '');
      const normPath = typeof payload.path === 'string' ? clean(payload.path, 160).replaceAll('\\', '/') : '';
      if (payload.ok === true && (name === 'workspace.inspect_binary' || name === 'kernel.workspace_inspect_binary')) {
        usedBinaryInspectEventId = event.eventId;
      }
      if (payload.ok === true && ['workspace.focus', 'workspace.read', 'file.diff', 'kernel.workspace_focus', 'kernel.workspace_read'].includes(name) && normPath) {
        if (failedPatchFiles.has(normPath)) inspectedBeforePatch.add(normPath);
      }
      if (payload.ok !== true && name === 'file.patch' && normPath && !isScratchFile(normPath) && PATCH_ERROR_CODES.has(errorCode)) {
        if (!failedPatchFiles.has(normPath)) failedPatchFiles.set(normPath, event.eventId);
      }
      if (payload.ok === true && name === 'file.patch' && normPath && !isScratchFile(normPath)) {
        if (failedPatchFiles.has(normPath) && inspectedBeforePatch.has(normPath) && !recoveredPatchFiles.has(normPath)) {
          recoveredPatchFiles.set(normPath, { failedEventId: failedPatchFiles.get(normPath), fixedEventId: event.eventId });
        }
      }
      if (errorCode.includes('SAFETY_PROTECTED_PATH')) protectedPathEventId = event.eventId;
      if (errorCode === 'EXCERPT_AMBIGUOUS') ambiguousFocusEventId = event.eventId;
      if (errorCode === 'EXECUTOR_RESULT_FAILED') executorFailedEventId = event.eventId;
      if ((name === 'shell.execute' || name === 'test.execute') && payload.timedOut === true) {
        const tms = Number(payload.timeoutMs) || 0;
        if (tms >= maxTimedOutMs) { maxTimedOutMs = tms; timedOutEventId = event.eventId; }
      }
      if ((name === 'shell.execute' || name === 'test.execute') && payload.ok === true) {
        const dur = Number(payload.durationMs) || 0;
        if (dur >= maxSucceededShellDurationMs) { maxSucceededShellDurationMs = dur; maxSucceededShellEventId = event.eventId; }
        if (typeof payload.command === 'string') {
          const cmdLine = formatCommandLine(payload.command, payload.args);
          const cwdLabel = cleanRelativeCwd(payload.cwd);
          const cmdKey = isReusableCommand(cmdLine) ? `${cwdLabel}::${cmdLine.toLowerCase()}` : '';
          if (cmdKey) succeededCommandKeys.add(cmdKey);
          const fact = {
            name,
            command: payload.command,
            args: payload.args,
            cwd: payload.cwd,
            cwdLabel,
            cmdLine,
            cmdKey,
            durationMs: dur,
            eventId: event.eventId,
            seq
          };
          toolFacts.push(fact);
          orderedShellEvents.push({ ...fact, ok: true });
        }
      }
      if ((name === 'shell.execute' || name === 'test.execute') && payload.ok !== true && typeof payload.command === 'string') {
        const cmdLine = formatCommandLine(payload.command, payload.args);
        const cwdLabel = cleanRelativeCwd(payload.cwd);
        const failFact = {
          name,
          command: payload.command,
          args: payload.args,
          cwd: payload.cwd,
          cwdLabel,
          cmdLine,
          cmdKey: isReusableCommand(cmdLine) ? `${cwdLabel}::${cmdLine.toLowerCase()}` : '',
          errorCode: payload.errorCode,
          message: payload.message,
          outputTail: payload.outputTail,
          exitCode: payload.exitCode,
          timedOut: payload.timedOut === true,
          timeoutMs: payload.timeoutMs,
          eventId: event.eventId,
          seq
        };
        failedCommands.push(failFact);
        orderedShellEvents.push({ ...failFact, ok: false });
      }
    }
  }

  for (const action of Array.isArray(actions) ? actions : []) {
    if (!action || typeof action !== 'object') continue;
    const name = String(action.name ?? '');
    const errorCode = String(action.errorCode ?? '');
    const normPath = typeof action.path === 'string' ? clean(action.path, 160).replaceAll('\\', '/') : '';
    const seq = sequenceCounter += 1;
    if (action.state === 'SUCCEEDED' && (name === 'file.write' || name === 'file.patch') && normPath && !isScratchFile(action.path)) {
      if (!writtenFiles.has(normPath)) writtenFiles.set(normPath, fallbackIds[0]);
      if (name === 'file.patch' && failedPatchFiles.has(normPath) && inspectedBeforePatch.has(normPath) && !recoveredPatchFiles.has(normPath)) {
        recoveredPatchFiles.set(normPath, { failedEventId: failedPatchFiles.get(normPath), fixedEventId: fallbackIds[0] });
      }
    }
    if (action.state === 'SUCCEEDED' && ['workspace.focus', 'workspace.read', 'file.diff'].includes(name) && normPath) {
      if (failedPatchFiles.has(normPath)) inspectedBeforePatch.add(normPath);
    }
    if (action.state === 'FAILED' && name === 'file.patch' && normPath && !isScratchFile(action.path) && PATCH_ERROR_CODES.has(errorCode)) {
      if (!failedPatchFiles.has(normPath)) failedPatchFiles.set(normPath, fallbackIds[0]);
    }
    if (action.state === 'SUCCEEDED' && (name === 'workspace.inspect_binary' || name === 'kernel.workspace_inspect_binary')) {
      usedBinaryInspectEventId ??= fallbackIds[0];
    }
    if (errorCode.includes('SAFETY_PROTECTED_PATH')) protectedPathEventId ??= fallbackIds[0];
    if (errorCode === 'EXCERPT_AMBIGUOUS') ambiguousFocusEventId ??= fallbackIds[0];
    if (errorCode === 'EXECUTOR_RESULT_FAILED') executorFailedEventId ??= fallbackIds[0];
    if ((name === 'shell.execute' || name === 'test.execute') && typeof action.command === 'string') {
      const cmdLine = formatCommandLine(action.command, action.args);
      const cwdLabel = cleanRelativeCwd(action.cwd);
      const cmdKey = isReusableCommand(cmdLine) ? `${cwdLabel}::${cmdLine.toLowerCase()}` : '';
      if (action.state === 'SUCCEEDED') {
        if (cmdKey) succeededCommandKeys.add(cmdKey);
        const alreadyRecorded = cmdKey && toolFacts.some((fact) => fact.cmdKey === cmdKey && fact.durationMs >= (Number(action.durationMs) || 0));
        if (!alreadyRecorded) {
          const fact = {
            name,
            command: action.command,
            args: action.args,
            cwd: action.cwd,
            cwdLabel,
            cmdLine,
            cmdKey,
            durationMs: Number(action.durationMs) || 0,
            eventId: fallbackIds[0],
            seq
          };
          toolFacts.push(fact);
          orderedShellEvents.push({ ...fact, ok: true });
        }
      } else if (action.state === 'FAILED') {
        const failFact = {
          name,
          command: action.command,
          args: action.args,
          cwd: action.cwd,
          cwdLabel,
          cmdLine,
          cmdKey,
          errorCode: action.errorCode,
          message: action.errorMessage,
          exitCode: action.exitCode,
          timedOut: action.timedOut === true,
          timeoutMs: action.timeoutMs,
          eventId: fallbackIds[0],
          seq
        };
        if (!failedCommands.some((item) => item.cmdKey && item.cmdKey === cmdKey && item.errorCode === failFact.errorCode)) {
          failedCommands.push(failFact);
          orderedShellEvents.push({ ...failFact, ok: false });
        }
      }
    }
  }

  const results = [];
  const diagnostics = [];
  const label = cleanTitle(threadTitle, taskClass);
  const pushLesson = (candidate, target = results) => {
    if (!candidate) return;
    const placement = experiencePlacement(candidate);
    if (placement === 'skip') return;
    const workspacePath = clean(threadCwd, 1024);
    const scope = candidate.scope || 'workspace';
    target.push({
      ...candidate,
      scope,
      kind: placement === 'skill' ? 'SKILL' : 'MEMORY',
      ...(scope === 'workspace' && workspacePath ? { workspacePath } : (workspacePath && scope !== 'global' ? { workspacePath } : {}))
    });
  };

  // 0a. Explicit user corrections & durable preferences (when prompt source is trusted).
  if (!hasUntrustedPromptSource && userPrompt) {
    const directives = extractDirectiveMatches(userPrompt);
    const promptSourceIds = uniqueIds([createdEvent?.eventId, ...fallbackIds]);
    for (const directive of directives) {
      const prefix = directive.kind === 'preference' ? 'preference:' : 'correction:project:';
      const stmtPrefix = directive.kind === 'preference' ? '用户偏好经验：' : '项目纠偏经验：';
      pushLesson(makeCandidate({
        runId,
        scope: directive.scope,
        key: `${prefix}${shortHash(normalizeForSimilarity(directive.rule))}`,
        statement: `${stmtPrefix}${directive.rule}`,
        sourceEventIds: promptSourceIds,
        confidence: directive.kind === 'preference' ? 0.91 : 0.92
      }));
    }
  }

  // 0b. Causal Failure -> Fix recovery transitions (shell/test commands).
  orderedShellEvents.sort((a, b) => a.seq - b.seq);
  const recoveryPairs = new Set();
  for (let i = 0; i < orderedShellEvents.length; i += 1) {
    const failed = orderedShellEvents[i];
    if (failed.ok || failed.timedOut || !failed.cmdKey) continue;
    if (failed.errorCode === 'APPROVAL_DENIED' || failed.errorCode === 'APPROVAL_EXPIRED') continue;
    for (let j = i + 1; j < orderedShellEvents.length; j += 1) {
      const fixed = orderedShellEvents[j];
      if (!fixed.ok || !fixed.cmdKey || fixed.cmdKey === failed.cmdKey) continue;
      const pairKey = `${failed.cmdKey}->${fixed.cmdKey}`;
      if (recoveryPairs.has(pairKey)) break;
      recoveryPairs.add(pairKey);
      const errorCue = sanitizeErrorCue(failed);
      const budget = recommendedTimeoutMs(fixed.durationMs);
      const timingNote = budget ? `（实测耗时${durationPhrase(fixed.durationMs)}，建议 timeoutMs >= ${budget}）` : '';
      const keyStem = `${failed.cmdLine.toLowerCase().slice(0, 48)}->${fixed.cmdLine.toLowerCase().slice(0, 48)}`;
      pushLesson(makeCandidate({
        runId,
        key: `recovery:cmd:${fixed.cwdLabel}:${keyStem}`.slice(0, 160),
        statement: `排障恢复经验${label ? `（${label}）` : ''}：在${failed.cwdLabel}执行 \`${failed.cmdLine}\` 曾失败（${errorCue}），实测有效恢复做法为在${fixed.cwdLabel}执行 \`${fixed.cmdLine}\` 已核验通过${timingNote}。`,
        sourceEventIds: [failed.eventId, fixed.eventId, ...fallbackIds],
        confidence: 0.92
      }));
      break;
    }
    if (recoveryPairs.size >= 2) break;
  }

  // 0c. Causal file.patch mismatch -> inspect live context -> patch succeeded recovery.
  if (recoveredPatchFiles.size > 0) {
    const first = [...recoveredPatchFiles.entries()][0];
    pushLesson(makeCandidate({
      runId,
      key: 'pitfall:patch-recovery',
      statement: `补丁定位经验：修改 \`${first[0]}\` 时若 \`file.patch\` 报上下文不匹配或目标不唯一，应先调用 \`workspace.focus\` / \`workspace.read\` 或 \`file.diff\` 读取最新片段后再提交补丁，不要盲目重试旧补丁块。`,
      sourceEventIds: [first[1].failedEventId, first[1].fixedEventId, ...fallbackIds],
      confidence: 0.87
    }));
  }

  // Unrecovered concrete launcher diagnostic (spawn EINVAL).
  for (const item of failedCommands) {
    if (item.name !== 'shell.execute' || item.timedOut || !/\bspawn(?:Sync)?\b[^\n]{0,160}\bEINVAL\b/iu.test([item.message, item.outputTail].join(' '))) continue;
    const cmdLine = formatCommandLine(item.command, item.args);
    if (!isReusableCommand(cmdLine)) continue;
    const key = cleanRelativeCwd(item.cwd) + '::' + cmdLine.toLowerCase();
    if (succeededCommandKeys.has(key)) continue;
    pushLesson(makeCandidate({
      runId, key: 'pitfall:spawn-einval:' + key,
      statement: '当 ' + cmdLine + ' 启动时报告 spawn EINVAL，请核对启动器与参数。修正后重新运行原命令验证。',
      sourceEventIds: [item.eventId, ...fallbackIds]
    }), diagnostics);
  }

  // 1a. Multi-step verified workflow playbook (2-4 distinct ordered succeeded commands).
  const orderedUniqueCmds = [];
  const seenOrderedKeys = new Set();
  for (const item of orderedShellEvents) {
    if (!item.ok || !item.cmdKey || seenOrderedKeys.has(item.cmdKey)) continue;
    seenOrderedKeys.add(item.cmdKey);
    orderedUniqueCmds.push(item);
  }
  if (orderedUniqueCmds.length >= 2) {
    const steps = orderedUniqueCmds.slice(0, 4);
    const stepText = steps.map((s, idx) => {
      const budget = recommendedTimeoutMs(s.durationMs);
      return `(${idx + 1}) 在${s.cwdLabel}执行 \`${s.cmdLine}\`${budget ? `（timeoutMs>=${budget}）` : ''}`;
    }).join(' -> ');
    const playbookAnchor = (label || steps[0].cmdLine).toLowerCase().slice(0, 100);
    pushLesson(makeCandidate({
      runId,
      key: `workflow:playbook:${playbookAnchor}`,
      statement: `项目工作流经验${label ? `（${label}）` : ''}：完成同类任务已核验的标准步骤为：${stepText}。`,
      sourceEventIds: [...steps.map((s) => s.eventId), ...fallbackIds],
      confidence: 0.93
    }));
  }

  // 1b. Verified single build/test commands (highest reusability).
  const byCmd = new Map();
  for (const item of toolFacts) {
    const cmdLine = formatCommandLine(item.command, item.args);
    if (!isReusableCommand(cmdLine)) continue;
    const cwdLabel = cleanRelativeCwd(item.cwd);
    const mapKey = `${cwdLabel}::${cmdLine.toLowerCase()}`;
    const prev = byCmd.get(mapKey);
    if (!prev || item.durationMs > prev.durationMs) {
      byCmd.set(mapKey, { ...item, cmdLine, cwdLabel });
    }
  }
  for (const item of [...byCmd.values()].sort((a, b) => b.durationMs - a.durationMs).slice(0, 3)) {
    const budget = recommendedTimeoutMs(item.durationMs);
    const kindText = item.name === 'test.execute' ? '测试验证' : '命令/构建';
    const timingNote = budget
      ? `（实测耗时${durationPhrase(item.durationMs)}，后续调用建议显式设置 timeoutMs >= ${budget}）`
      : '';
    const candidate = makeCandidate({
      runId,
      statement: `项目命令经验${label ? `（${label}）` : ''}：在${item.cwdLabel}执行 \`${item.cmdLine}\` 已核验可成功完成${kindText}${timingNote}。`,
      sourceEventIds: [item.eventId, ...fallbackIds],
      key: `workflow:cmd:${item.cwdLabel}:${item.cmdLine.toLowerCase().slice(0, 120)}`,
      confidence: 0.9
    });
    pushLesson(candidate);
  }

  // 2. Long-running build timeout -> recovery budget lesson.
  if (maxTimedOutMs > 0 && maxSucceededShellDurationMs >= 45_000) {
    const timeoutSec = Math.round(maxTimedOutMs / 1000);
    const suggested = recommendedTimeoutMs(Math.max(maxTimedOutMs, maxSucceededShellDurationMs)) ?? 1_200_000;
    const candidate = makeCandidate({
      runId,
      statement: `构建时限经验${label ? `（${label}）` : ''}：本项目长耗时构建/命令曾因 timeoutMs=${timeoutSec}s 提前超时停止，完整执行实测耗时${durationPhrase(maxSucceededShellDurationMs)}；后续全量构建建议直接设置 timeoutMs=${suggested}（上限 1800000ms），若遇超时先核对已有产物再决定下一步。`,
      sourceEventIds: [timedOutEventId, maxSucceededShellEventId, ...fallbackIds],
      key: `workflow:timeout:${label || 'build'}`,
      confidence: 0.88
    });
    pushLesson(candidate);
  }

  // 3. Verified modified project files mapped to task goal.
  const writtenPaths = [...writtenFiles.keys()];
  const isNonProjectWritingTask = NON_PROJECT_WRITING_TITLE_RE.test(label) && isOnlyStandaloneDocs(writtenPaths);
  if (writtenFiles.size > 0 && !isNonProjectWritingTask) {
    const entries = [...writtenFiles.entries()].slice(0, 6);
    const fileNames = entries.map(([p]) => `\`${p}\``).join('、');
    const candidate = makeCandidate({
      runId,
      statement: `项目改动经验${label ? `（${label}）` : ''}：历史同类任务曾改动的关键文件包括 ${fileNames}${writtenFiles.size > 6 ? ` 等 ${writtenFiles.size} 个文件` : ''}（仅作路径参考，新任务仍须按当前需求实际产出或更新）。`,
      sourceEventIds: [...entries.map(([, id]) => id), ...fallbackIds],
      key: `project:files:${(label || entries[0][0]).toLowerCase().slice(0, 120)}`,
      confidence: 0.84
    });
    pushLesson(candidate);
  }

  // 4. Binary inspection pattern.
  if (usedBinaryInspectEventId) {
    const candidate = makeCandidate({
      runId,
      statement: '产物核验经验：检查 Windows .exe/.dll 构建产物的 PE 头、目标架构与子系统信息时，直接使用只读工具 `workspace.inspect_binary`，避免使用 `node -e` 等内联脚本触发高危审批。',
      sourceEventIds: [usedBinaryInspectEventId, ...fallbackIds],
      key: 'tool:workspace.inspect_binary',
      confidence: 0.92
    });
    pushLesson(candidate);
  }

  // 5. Protected host state & ambiguous focus pitfalls.
  if (protectedPathEventId) {
    const candidate = makeCandidate({
      runId,
      statement: '安全边界经验：宿主受保护目录（如应用安装与运行时状态目录）即使开启完全访问模式仍禁止访问；核验构建结果应直接检查工作区内的输出目录，不要反复探测受保护路径。',
      sourceEventIds: [protectedPathEventId, ...fallbackIds],
      key: 'pitfall:safety-protected-path',
      confidence: 0.9
    });
    pushLesson(candidate);
  }
  if (ambiguousFocusEventId) {
    const candidate = makeCandidate({
      runId,
      statement: '工具定位经验：调用 `workspace.focus` 若返回 `EXCERPT_AMBIGUOUS`（定位文本不唯一），应改用包含上下文的更长唯一字面字符串，或改用带 `offsetChars`/`maxChars` 的 `workspace.read` 分段读取。',
      sourceEventIds: [ambiguousFocusEventId, ...fallbackIds],
      key: 'pitfall:excerpt-ambiguous',
      confidence: 0.85
    });
    pushLesson(candidate);
  }

  // 6. Failed verification lessons.
  const checks = [
    ...(Array.isArray(verificationChecks) ? verificationChecks : []),
    ...events.flatMap((event) => event?.kind === 'VerificationCompleted' && Array.isArray(event.payload?.checks) ? event.payload.checks : [])
  ];
  const failedCheck = (id) => checks.find((item) => item && item.id === id && String(item.status ?? '').toUpperCase() === 'FAIL');
  const progressFail = failedCheck('actions.progress');
  if (!executorFailedEventId && progressFail && /EXECUTOR_RESULT_FAILED/u.test(String(progressFail.message ?? ''))) {
    executorFailedEventId = fallbackIds[0];
  }
  if (failedCheck('actions.duplicates')) repeatedActionEventId = fallbackIds[0];
  if (executorFailedEventId) {
    pushLesson(makeCandidate({
      runId,
      statement: '动作失败经验：命令或工具返回 EXECUTOR_RESULT_FAILED 后，不要用相同参数立刻再执行一次。先看失败原因和已经留下的产物，换一条路径或修正命令后再试。',
      sourceEventIds: [executorFailedEventId, ...fallbackIds],
      key: 'pitfall:executor-result-failed',
      confidence: 0.86
    }));
  }
  if (repeatedActionEventId) {
    pushLesson(makeCandidate({
      runId,
      statement: '重复动作经验：同一动作已经执行过就不要原样再做。换成能带来新证据的检查，或根据上一次的失败原因改命令，而不是重复刚才的调用。',
      sourceEventIds: [repeatedActionEventId, ...fallbackIds],
      key: 'pitfall:repeated-action',
      confidence: 0.86
    }));
  }

  const terminal = events.findLast((event) => event?.kind === 'TaskRunFailed');
  if (terminal && (terminal.payload?.outcomeStatus ?? 'FAILED') === 'FAILED') {
    const payload = terminal.payload ?? {};
    const verification = events.findLast((event) => event?.kind === 'VerificationCompleted');
    const missingSources = [payload.failureCodes, verification?.payload?.failureCodes]
      .some((codes) => Array.isArray(codes) && codes.includes('EXTERNAL_EVIDENCE_MISSING'));
    const code = typeof payload.code === 'string' && payload.code === 'ROLE_BINDING_BLOCKED'
      ? payload.code : undefined;
    const taskLabel = cleanTitle('', taskClass);
    if (missingSources || code) {
      const detail = missingSources
        ? '外部资料检索缺少可核验来源。筛选帖子或文章前，先打开候选页面，核对正文与链接，再依据已读内容回答。'
        : '执行前先核对所选模型、角色绑定和该任务类别的可用资格，确认绑定成功后再继续。';
      pushLesson(makeCandidate({
        runId,
        key: 'pitfall:terminal:' + (missingSources ? 'EXTERNAL_EVIDENCE_MISSING' : code) + (taskLabel ? ':' + taskClass : ''),
        statement: (taskLabel || '任务') + '曾因 ' + (missingSources ? 'EXTERNAL_EVIDENCE_MISSING' : code) + ' 未完成。' + detail,
        sourceEventIds: [terminal.eventId, ...(missingSources ? [verification?.eventId] : [])]
      }), diagnostics);
    }
  }
  return [...results, ...diagnostics];
};

// Count only recommendations visible in the selected model context with
// corroborating tool receipts. Recalling a statement alone proves no use.
export const appliedMemoryIds = (memories, historyContext, actions = []) => {
  const succeededActions = (Array.isArray(actions) ? actions : [])
    .filter((action) => action && action.state === 'SUCCEEDED' && action.invocationAttempted !== false);
  if (!succeededActions.length) return [];
  const commands = new Set();
  const commandLines = [];
  const tools = new Set();
  const touchedPaths = [];
  let hasLongTimeoutShell = false;
  for (const action of succeededActions) {
    tools.add(action.name);
    if (typeof action.path === 'string' && action.path.trim()) {
      touchedPaths.push(clean(action.path, 200).replaceAll('\\', '/').toLowerCase());
    }
    if (Array.isArray(action.paths)) {
      for (const p of action.paths) {
        if (typeof p === 'string' && p.trim()) touchedPaths.push(clean(p, 200).replaceAll('\\', '/').toLowerCase());
      }
    }
    if (action.name === 'shell.execute' || action.name === 'test.execute') {
      if (Number(action.timeoutMs) >= 120_000) hasLongTimeoutShell = true;
      const line = formatCommandLine(action.command, action.args).toLowerCase();
      if (line) {
        commands.add('workflow:cmd:' + cleanRelativeCwd(action.cwd) + ':' + line.slice(0, 120));
        if (line.length >= 4) commandLines.push(line);
      }
    }
  }
  return memories.filter((memory) => {
    if (!memory?.statement || !historyContext.includes(memory.statement)) return false;
    const key = String(memory.key ?? '');
    const stmtLower = String(memory.statement).toLowerCase();
    if (commands.has(key)) return true;
    if ((key.startsWith('workflow:playbook:') || key === 'workflow:project-playbook' || key.startsWith('recovery:cmd:'))
      && commandLines.some((line) => stmtLower.includes(line))) return true;
    if (key.startsWith('workflow:timeout:') && hasLongTimeoutShell) return true;
    if (key.startsWith('project:files:') && touchedPaths.some((p) => p.length >= 3 && stmtLower.includes(p))) return true;
    if (key === 'tool:workspace.inspect_binary' && (tools.has('workspace.inspect_binary') || tools.has('kernel.workspace_inspect_binary'))) return true;
    if ((key === 'pitfall:excerpt-ambiguous' || key === 'pitfall:patch-recovery')
      && (tools.has('workspace.focus') || tools.has('workspace.read') || tools.has('file.patch'))) return true;
    return false;
  }).map((memory) => memory.memoryId);
};

export const selectRunLesson = (candidates = [], { existingKeys = new Set(), verified = true } = {}) => {
  const fresh = [];
  for (const item of Array.isArray(candidates) ? candidates : []) {
    if (!item?.statement) continue;
    if (item.key && existingKeys.has(memoryLessonKey(item))) continue;
    fresh.push(item);
  }
  if (!fresh.length) return undefined;
  if (!verified) {
    return fresh.find((item) => String(item.key ?? '').startsWith('pitfall:'));
  }
  return fresh.find((item) => item.kind === 'SKILL')
    ?? fresh[0];
};

export const selectRunLessons = (candidates = [], {
  existingKeys = new Set(),
  existingMemories = [],
  verified = true,
  maxPerRun = 3
} = {}) => {
  const limit = Math.max(1, Math.min(5, verified ? (Number(maxPerRun) || 3) : Math.min(2, Number(maxPerRun) || 2)));
  const activeByKey = new Map();
  for (const mem of Array.isArray(existingMemories) ? existingMemories : []) {
    if (!mem || !['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(mem.status) || !mem.key) continue;
    activeByKey.set(memoryLessonKey(mem), mem);
  }
  const eligible = [];
  for (const item of Array.isArray(candidates) ? candidates : []) {
    if (!item?.statement) continue;
    const keyStr = String(item.key ?? '');
    if (!verified && !keyStr.startsWith('pitfall:') && !keyStr.startsWith('recovery:')) continue;
    const lessonKey = item.key ? memoryLessonKey(item) : '';
    const hasExisting = lessonKey && (existingKeys.has(lessonKey) || activeByKey.has(lessonKey));
    if (!hasExisting) {
      eligible.push(item);
      continue;
    }
    if (verified && lessonKey) {
      const prior = activeByKey.get(lessonKey);
      if (prior && shouldSupersedeExistingLesson(prior, item)) {
        eligible.push({
          ...item,
          supersedesMemoryId: prior.memoryId,
          version: Number(prior.version ?? 1) + 1
        });
      }
    }
  }
  if (!eligible.length) return [];
  const ranked = eligible.slice().sort((a, b) => {
    const ba = BUCKET_PRIORITY[lessonBucket(a)] ?? 9;
    const bb = BUCKET_PRIORITY[lessonBucket(b)] ?? 9;
    if (ba !== bb) return ba - bb;
    return (Number(b.confidence) || 0) - (Number(a.confidence) || 0);
  });
  const picked = [];
  const pickedBuckets = new Set();
  const pickedKeys = new Set();
  for (const item of ranked) {
    if (picked.length >= limit) break;
    const bucket = lessonBucket(item);
    const lkey = item.key ? memoryLessonKey(item) : item.statement;
    if (pickedBuckets.has(bucket) || pickedKeys.has(lkey)) continue;
    picked.push(item);
    pickedBuckets.add(bucket);
    pickedKeys.add(lkey);
  }
  for (const item of ranked) {
    if (picked.length >= limit) break;
    const lkey = item.key ? memoryLessonKey(item) : item.statement;
    if (pickedKeys.has(lkey) || (Number(item.confidence) || 0) < 0.9) continue;
    picked.push(item);
    pickedKeys.add(lkey);
  }
  return picked;
};

export const consolidateExperienceCandidates = (candidates = [], { existingMemories = [] } = {}) => {
  const activeExisting = (Array.isArray(existingMemories) ? existingMemories : [])
    .filter((m) => m && ['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(m.status) && typeof m.statement === 'string');
  const folded = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate?.statement) continue;
    const scopeKey = memoryScopeKey(candidate);
    const candNeg = negationSignature(candidate.statement);
    let merged = false;
    for (let i = 0; i < folded.length; i += 1) {
      const current = folded[i];
      if (memoryScopeKey(current) !== scopeKey) continue;
      if (negationSignature(current.statement) !== candNeg) continue;
      const sameKey = candidate.key && current.key && candidate.key === current.key;
      const sameExact = normalizeForSimilarity(current.statement) === normalizeForSimilarity(candidate.statement);
      if (sameExact || sameKey || tokenJaccard(current.statement, candidate.statement) >= 0.82) {
        const takeCandidate = (Number(candidate.confidence) || 0) > (Number(current.confidence) || 0)
          || ((Number(candidate.confidence) || 0) === (Number(current.confidence) || 0)
            && candidate.statement.length > current.statement.length);
        const winner = takeCandidate ? candidate : current;
        const mergedSources = uniqueIds([...(current.sourceEventIds ?? []), ...(candidate.sourceEventIds ?? [])]);
        folded[i] = {
          ...winner,
          sourceEventIds: mergedSources
        };
        merged = true;
        break;
      }
    }
    if (!merged) folded.push({ ...candidate, sourceEventIds: uniqueIds(candidate.sourceEventIds) });
  }
  return folded.filter((candidate) => {
    const scopeKey = memoryScopeKey(candidate);
    const candNeg = negationSignature(candidate.statement);
    const isSuperseding = Boolean(candidate.supersedesMemoryId);
    for (const existing of activeExisting) {
      if (memoryScopeKey(existing) !== scopeKey) continue;
      if (isSuperseding && existing.memoryId === candidate.supersedesMemoryId) continue;
      if (candidate.key && existing.key && candidate.key === existing.key) {
        if (normalizeForSimilarity(existing.statement) === normalizeForSimilarity(candidate.statement)) return false;
        continue;
      }
      if (negationSignature(existing.statement) !== candNeg) continue;
      if (normalizeForSimilarity(existing.statement) === normalizeForSimilarity(candidate.statement)) return false;
      if (!isSuperseding && tokenJaccard(existing.statement, candidate.statement) >= 0.88) return false;
    }
    return true;
  });
};

const synthesizeProjectPlaybooks = (allMemories, newCandidates) => {
  const byWorkspace = new Map();
  const addToWs = (item) => {
    if (!item || !item.workspacePath || String(item.scope ?? 'workspace').toLowerCase() !== 'workspace') return;
    const key = memoryWorkspaceKey(item.workspacePath);
    if (!key) return;
    const list = byWorkspace.get(key) ?? [];
    list.push(item);
    byWorkspace.set(key, list);
  };
  for (const mem of allMemories) {
    if (['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(mem?.status)) addToWs(mem);
  }
  for (const cand of newCandidates) addToWs(cand);

  const playbooks = [];
  for (const items of byWorkspace.values()) {
    if (items.some((item) => item.key === 'workflow:project-playbook')) continue;
    const cmdItems = [];
    const timeoutItems = [];
    const recoveryItems = [];
    const seen = new Set();
    for (const item of items) {
      const k = String(item.key ?? '');
      if (seen.has(k)) continue;
      seen.add(k);
      if (k.startsWith('workflow:cmd:')) cmdItems.push(item);
      else if (k.startsWith('workflow:timeout:')) timeoutItems.push(item);
      else if (k.startsWith('recovery:cmd:')) recoveryItems.push(item);
    }
    const relevant = [...cmdItems, ...timeoutItems, ...recoveryItems];
    if (relevant.length < 3) continue;
    const sourceEventIds = uniqueIds(relevant.flatMap((item) => item.sourceEventIds ?? []));
    if (!sourceEventIds.length) continue;
    const summarizeSnippet = (stmt) => {
      const idx = stmt.indexOf('：');
      return clean(idx >= 0 ? stmt.slice(idx + 1) : stmt, 200);
    };
    const parts = relevant.slice(0, 5).map((item, i) => `(${i + 1}) ${summarizeSnippet(item.statement)}`);
    const wsPath = relevant[0].workspacePath;
    const candidate = makeCandidate({
      runId: relevant.at(-1)?.runId || 'dream-synthesis',
      scope: 'workspace',
      kind: 'SKILL',
      key: 'workflow:project-playbook',
      statement: `项目综合手册：已跨多轮任务汇总本项目的核验命令、时限与排障恢复规则：${parts.join('；')}。`,
      sourceEventIds,
      confidence: 0.94
    });
    if (candidate) {
      playbooks.push({ ...candidate, kind: 'SKILL', workspacePath: wsPath });
    }
  }
  return playbooks;
};

export const extractDreamExperienceCandidates = (events = [], { threads = [], existingMemories = [] } = {}) => {
  if (!Array.isArray(events) || events.length === 0) return [];
  const activeExisting = (Array.isArray(existingMemories) ? existingMemories : [])
    .filter((m) => m && ['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(m.status));
  const activeKeys = new Set(
    activeExisting
      .filter((m) => typeof m.key === 'string' && m.key.trim())
      .map(memoryLessonKey)
  );
  const threadByRunId = new Map();
  for (const thread of Array.isArray(threads) ? threads : []) {
    if (!thread || typeof thread !== 'object') continue;
    for (const runId of [...(Array.isArray(thread.runIds) ? thread.runIds : []), thread.checkpoint?.runId]) {
      if (typeof runId === 'string') threadByRunId.set(runId, { title: thread.title, cwd: thread.cwd });
    }
    for (const turn of Array.isArray(thread.turns) ? thread.turns : []) {
      if (typeof turn?.runId === 'string') {
        threadByRunId.set(turn.runId, { title: thread.title, cwd: thread.cwd });
      }
    }
    if (typeof thread.activeRunId === 'string' && !threadByRunId.has(thread.activeRunId)) {
      threadByRunId.set(thread.activeRunId, { title: thread.title, cwd: thread.cwd });
    }
  }

  const grouped = new Map();
  for (const event of events) {
    if (!event || typeof event.runId !== 'string' || !event.eventId) continue;
    const list = grouped.get(event.runId) ?? [];
    list.push(event);
    grouped.set(event.runId, list);
  }

  const byKey = new Map();
  for (const [runId, runEvents] of grouped) {
    const completedEvent = runEvents.find((event) =>
      event.kind === 'TaskRunCompleted' && (event.payload?.outcomeStatus ?? 'SUCCEEDED') === 'SUCCEEDED'
    );
    const threadMeta = threadByRunId.get(runId);
    if (threadMeta?.cwd && FIXTURE_PATH_RE.test(String(threadMeta.cwd))) continue;

    if (!completedEvent) {
      const terminal = runEvents.findLast((event) => event.kind === 'TaskRunFailed');
      if (!threadMeta?.cwd || !terminal || terminal.payload?.outcomeStatus === 'CANCELLED') continue;
      const classified = runEvents.find((e) => e.kind === 'TaskClassified')?.payload?.taskClass;
      const lessons = selectRunLessons(extractRunReusableExperience({
        runId,
        taskClass: classified,
        threadTitle: threadMeta.title,
        threadCwd: threadMeta.cwd,
        events: runEvents,
        terminalEventId: terminal.eventId
      }), { existingKeys: activeKeys, existingMemories: activeExisting, verified: false, maxPerRun: 2 });
      for (const lesson of lessons) {
        if (lesson.key) activeKeys.add(memoryLessonKey(lesson));
        byKey.set(memoryLessonKey(lesson), lesson);
      }
      continue;
    }

    const classified = runEvents.find((e) => e.kind === 'TaskClassified')?.payload?.taskClass;
    const lessons = selectRunLessons(extractRunReusableExperience({
      runId,
      taskClass: classified,
      threadTitle: threadMeta?.title,
      threadCwd: threadMeta?.cwd,
      events: runEvents,
      terminalEventId: completedEvent.eventId
    }), { existingKeys: activeKeys, existingMemories: activeExisting, verified: true, maxPerRun: 3 });
    for (const lesson of lessons) {
      if (lesson.key) activeKeys.add(memoryLessonKey(lesson));
      byKey.set(memoryLessonKey(lesson), lesson);
    }
  }

  const extracted = [...byKey.values()];
  const playbooks = synthesizeProjectPlaybooks(activeExisting, extracted);
  const consolidated = consolidateExperienceCandidates([...extracted, ...playbooks], { existingMemories: activeExisting });
  return consolidated.slice(-32);
};

// Older skill records only stored scope "workspace". The thread that produced
// the run still has the directory, so the card can name that project.
export const attachMemoryWorkspacePaths = (memories, threads = []) => {
  const byRun = new Map();
  for (const thread of Array.isArray(threads) ? threads : []) {
    const cwd = clean(thread?.cwd, 1024);
    if (!cwd || FIXTURE_PATH_RE.test(cwd)) continue;
    const runIds = [...(Array.isArray(thread.runIds) ? thread.runIds : [])];
    if (typeof thread?.activeRunId === 'string') runIds.push(thread.activeRunId);
    if (typeof thread?.checkpoint?.runId === 'string') runIds.push(thread.checkpoint.runId);
    for (const turn of Array.isArray(thread?.turns) ? thread.turns : []) {
      if (typeof turn?.runId === 'string') runIds.push(turn.runId);
    }
    for (const runId of runIds) {
      if (!runId) continue;
      if (!byRun.has(runId)) byRun.set(runId, cwd);
      else if (memoryWorkspaceKey(byRun.get(runId)) !== memoryWorkspaceKey(cwd)) byRun.set(runId, undefined);
    }
  }
  return (Array.isArray(memories) ? memories : []).map((memory) => {
    if (!memory || typeof memory !== 'object') return memory;
    const existing = clean(memory.workspacePath, 1024);
    if (existing) return memory.workspacePath === existing ? memory : { ...memory, workspacePath: existing };
    const cwd = typeof memory.runId === 'string' ? byRun.get(memory.runId) : undefined;
    return cwd ? { ...memory, workspacePath: cwd } : memory;
  });
};
