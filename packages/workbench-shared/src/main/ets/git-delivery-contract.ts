export interface HarmonyGitActionObservation {
  toolName: string;
  command: string;
  args: string[];
  syncMode?: string;
  status: string; // 'ok' | 'failed' | 'declined'
  exitCode?: number;
  outputText?: string;
}

export interface HarmonyGitDeliveryGap {
  status: 'FAIL' | 'UNCERTAIN';
  reasonCode: string;
  nextAction: string;
  message: string;
}

const DIAGNOSIS_PROMPT_RE: RegExp = /(?:^问题定位(?:（[^）]+）)?[：:]|\bdiagnostics\.diagnose_task\b|\bdiagnose_task\b)/i;
const GIT_COMMIT_PUSH_INTENT_RE: RegExp = /(?:\bgit\s+(?:add|stage|commit|push)\b|\b(?:commit|stage)\s+(?:and\s+)?push\b|\bcommit\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+)?(?:changes|code|files|work)\b|\bpush\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+)?(?:changes|code|commits?|branch)\b|(?:提交|暂存|推送).{0,12}(?:代码|改动|变更|修改|文件|仓库|分支|git)|(?:提交并推送|推送代码|提交代码))/i;
const GIT_COMMIT_REQUEST_RE: RegExp = /(?:\bgit\s+commit\b|\bcommit\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+|staged\s+)?(?:changes|code|files|work)\b|提交(?:并推送)?(?:代码|改动|变更|修改|文件)?)/i;
const NEGATED_FORCE_PUSH_SPAN_RE: RegExp = /(?:(?:禁止|严禁|切勿|请勿|勿|不得|不可|不能|不要|不用|无需|暂不|先不|别|不准|不允许|避免)\s*(?:进行|执行|使用)?\s*(?:强推|强制推送|(?:git\s+)?push\s+(?:--force(?:-with-lease)?|-f)\b)|\b(?:do\s+not|don't|does\s+not|doesn't|never|without|avoid|forbid(?:den)?(?:\s+to)?|prohibit(?:ed)?(?:\s+from)?|no)\s+(?:force[-\s]+push(?:ing)?|(?:git\s+)?push(?:ing)?\s+(?:--force(?:-with-lease)?|-f))\b)/gi;
const GIT_NEGATED_ZH_CLAUSE_RE: RegExp = /(?:(?:禁止|严禁|切勿|请勿|勿|不得|不可|不能|不要|不用|无需|暂不|先不|别|不准|不允许|避免|跳过)(?:(?:[^，。；！？,.;!?\r\n]{0,24}?(?:、|或|以及|及|和))\s*)?(?:进行|执行|运行|做|触发|调用|操作|使用|发起)?\s*(?:任何\s*)?(?:git\s+)?(?:(?:commit|add|stage|push)\b|提交(?:代码|改动|变更|修改|文件)?|暂存(?:代码|改动|变更|修改|文件)?|推(?:送(?:代码)?|到远端|上去|代码)?)(?:\s*(?:、|或|以及|及|和)\s*(?:进行|执行|运行|做|触发|调用|操作|使用|发起)?\s*(?:任何\s*)?(?:git\s+)?(?:(?:commit|add|stage|push)\b|提交(?:代码|改动|变更|修改|文件)?|暂存(?:代码|改动|变更|修改|文件)?|推(?:送(?:代码)?|到远端|上去|代码)?))*|不\s*(?:进行|执行)?\s*(?:git\s+)?(?:(?:commit|add|stage|push)\b|提交(?:代码|改动|变更|修改|文件)?|暂存(?:代码|改动|变更|修改|文件)?|推(?:送(?:代码)?|到远端|上去|代码)?))/gi;
const GIT_NEGATED_EN_CLAUSE_RE: RegExp = /\b(?:do\s+not|don't|does\s+not|doesn't|never|without|avoid|skip|forbid(?:den)?(?:\s+to)?|prohibit(?:ed)?(?:\s+from)?|no)\s+(?:(?:running|executing|doing|performing|triggering)\s+)?(?:git\s+)?(?:add(?:ing)?|stag(?:e|ing)|commit(?:ting)?|push(?:ing)?)(?:\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+|any\s+)?(?:changes|code|files|work|commits?|branch))?(?:(?:\s*,\s*(?:(?:or|and\/or|nor|and)\s+)?|\s+(?:or|and\/or|nor|and)\s+)(?:(?:running|executing|doing|performing|triggering)\s+)?(?:git\s+)?(?:add(?:ing)?|stag(?:e|ing)|commit(?:ting)?|push(?:ing)?)(?:\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+|any\s+)?(?:changes|code|files|work|commits?|branch))?)*\b/gi;
const GIT_COMMIT_NEGATED_RE: RegExp = /(?:(?:禁止|严禁|切勿|请勿|勿|不得|不可|不能|不要|不用|无需|暂不|先不|别|不准|不允许|避免|跳过)(?:(?:[^，。；！？,.;!?\r\n]{0,24}?(?:、|或|以及|及|和))\s*)?(?:进行|执行|运行|做|触发|调用|操作|使用|发起)?\s*(?:任何\s*)?(?:git\s+)?(?:(?:commit|add|stage)\b|提交(?:代码|改动|变更|修改|文件)?|暂存(?:代码|改动|变更|修改|文件)?)|不\s*(?:进行|执行)?\s*(?:git\s+)?(?:(?:commit|add|stage)\b|提交(?:代码|改动|变更|修改|文件)?|暂存(?:代码|改动|变更|修改|文件)?)|\b(?:do\s+not|don't|does\s+not|doesn't|never|without|avoid|skip|forbid(?:den)?(?:\s+to)?|prohibit(?:ed)?(?:\s+from)?|no)\s+(?:(?:running|executing|doing|performing|triggering)\s+)?(?:(?:git\s+)?(?:push(?:ing)?|add(?:ing)?|stag(?:e|ing))(?:\s*,\s*|\s+(?:or|and\/or|nor|and)\s+))*(?:git\s+)?(?:commit(?:ting)?|add(?:ing)?|stag(?:e|ing))\b)/i;
const GIT_COMMIT_QUESTION_OR_GUIDE_RE: RegExp = /(?:[?？]$|(?:如何|怎么|怎样)\s*(?:提交|commit)|\bhow\s+(?:to|do\s+i|can\s+i)\s+commit\b)/i;
const GIT_PUSH_REQUEST_RE: RegExp = /(?:\bpush\b|推送|推到远端|推上去|推代码)/i;
const GIT_PUSH_NEGATED_RE: RegExp = /(?:(?:禁止|严禁|切勿|请勿|勿|不得|不可|不能|不要|不用|无需|暂不|先不|别|不准|不允许|避免|跳过)(?:(?:[^，。；！？,.;!?\r\n]{0,24}?(?:、|或|以及|及|和))\s*)?(?:进行|执行|运行|做|触发|调用|操作|使用|发起)?\s*(?:任何\s*)?(?:git\s+)?(?:push\b|推(?:送(?:代码)?|到远端|上去|代码)?)|不\s*(?:进行|执行)?\s*(?:git\s+)?(?:push\b|推(?:送(?:代码)?|到远端|上去|代码)?)|\b(?:do\s+not|don't|does\s+not|doesn't|never|without|avoid|skip|forbid(?:den)?(?:\s+to)?|prohibit(?:ed)?(?:\s+from)?|no)\s+(?:(?:running|executing|doing|performing|triggering)\s+)?(?:(?:git\s+)?(?:add(?:ing)?|stag(?:e|ing)|commit(?:ting)?)(?:\s*,\s*|\s+(?:or|and\/or|nor|and)\s+))*(?:git\s+)?push(?:ing)?\b)/i;
const GIT_PUSH_QUESTION_OR_GUIDE_RE: RegExp = /(?:[?？]$|(?:如何|怎么|怎样)\s*(?:推送|push)|推送(?:说明|教程|指南|方法|步骤|失败原因|报错原因|了吗)|\bhow\s+(?:to|do\s+i|can\s+i)\s+push\b)/i;
const GIT_AUTH_FAILURE_RE: RegExp = /(?:could\s+not\s+read\s+Username|Authentication\s+failed|terminal\s+prompts\s+disabled|No\s+such\s+device\s+or\s+address|GIT_PUSH_AUTH_REQUIRED|Permission\s+denied\s*\(publickey\)|HTTP\s*401|HTTP\s*403|401\s+Unauthorized|403\s+Forbidden)/i;
const GLOBAL_VALUE_FLAGS: string[] = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--exec-path'];

export function isGitDeliveryDiagnosisPrompt(prompt: string): boolean {
  const trimmed: string = (prompt ?? '').trim();
  if (!trimmed) {
    return false;
  }
  return DIAGNOSIS_PROMPT_RE.test(trimmed);
}

export function stripHarmonyNegatedGitMentions(prompt: string): string {
  if (!prompt) {
    return '';
  }
  return prompt
    .replace(NEGATED_FORCE_PUSH_SPAN_RE, ' ')
    .replace(GIT_NEGATED_ZH_CLAUSE_RE, ' ')
    .replace(GIT_NEGATED_EN_CLAUSE_RE, ' ');
}

export function hasHarmonyNegatedGitPush(prompt: string): boolean {
  const instruction: string = (prompt ?? '').trim();
  if (!instruction) {
    return false;
  }
  return GIT_PUSH_NEGATED_RE.test(instruction.replace(NEGATED_FORCE_PUSH_SPAN_RE, ' '));
}

export function hasHarmonyNegatedGitCommit(prompt: string): boolean {
  const instruction: string = (prompt ?? '').trim();
  if (!instruction) {
    return false;
  }
  return GIT_COMMIT_NEGATED_RE.test(instruction.replace(NEGATED_FORCE_PUSH_SPAN_RE, ' '));
}

export function requestsHarmonyGitCommit(prompt: string): boolean {
  const instruction: string = (prompt ?? '').trim();
  if (!instruction || isGitDeliveryDiagnosisPrompt(instruction)) {
    return false;
  }
  if (hasHarmonyNegatedGitCommit(instruction) || GIT_COMMIT_QUESTION_OR_GUIDE_RE.test(instruction)) {
    return false;
  }
  const stripped: string = stripHarmonyNegatedGitMentions(instruction);
  if (!GIT_COMMIT_PUSH_INTENT_RE.test(stripped) || !GIT_COMMIT_REQUEST_RE.test(stripped)) {
    return false;
  }
  return true;
}

export function requestsHarmonyGitPush(prompt: string): boolean {
  const instruction: string = (prompt ?? '').trim();
  if (!instruction || isGitDeliveryDiagnosisPrompt(instruction)) {
    return false;
  }
  if (hasHarmonyNegatedGitPush(instruction) || GIT_PUSH_QUESTION_OR_GUIDE_RE.test(instruction)) {
    return false;
  }
  const stripped: string = stripHarmonyNegatedGitMentions(instruction);
  if (!GIT_COMMIT_PUSH_INTENT_RE.test(stripped) || !GIT_PUSH_REQUEST_RE.test(stripped)) {
    return false;
  }
  return true;
}

export function isGitAuthFailureText(text: string): boolean {
  if (!text) {
    return false;
  }
  return GIT_AUTH_FAILURE_RE.test(text);
}

function normalizeBinaryStem(cmd: string): string {
  const trimmed: string = (cmd ?? '').trim().replace(/\\/g, '/');
  const slashIdx: number = trimmed.lastIndexOf('/');
  const base: string = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return base.replace(/\.exe$/i, '').toLowerCase();
}

export function inspectHarmonyGitSubcommand(cmd: string, argv: string[]): string {
  if (normalizeBinaryStem(cmd) !== 'git' || !Array.isArray(argv)) {
    return '';
  }
  let idx: number = 0;
  while (idx < argv.length) {
    const arg: string = String(argv[idx] ?? '');
    if (arg === '--') {
      idx += 1;
      break;
    }
    if (!arg.startsWith('-')) {
      break;
    }
    if (GLOBAL_VALUE_FLAGS.indexOf(arg) >= 0) {
      idx += 2;
      continue;
    }
    idx += 1;
  }
  if (idx >= argv.length) {
    return '';
  }
  const sub: string = String(argv[idx] ?? '').trim().toLowerCase();
  const subArgs: string[] = argv.slice(idx + 1).map((item: string): string => String(item ?? ''));
  for (let i = 0; i < subArgs.length; i += 1) {
    const flag: string = subArgs[i];
    if (flag === '--') {
      break;
    }
    if (flag === '--help' || flag === '-h') {
      return '';
    }
    if (flag === '--dry-run' || (sub === 'push' && flag === '-n')) {
      return '';
    }
  }
  if (sub === 'commit' || sub === 'push') {
    return sub;
  }
  return '';
}

export function evaluateHarmonyGitDelivery(
  prompt: string,
  actions: HarmonyGitActionObservation[],
  hasPushCredentials: boolean
): HarmonyGitDeliveryGap | undefined {
  if (isGitDeliveryDiagnosisPrompt(prompt)) {
    return undefined;
  }
  const needCommit: boolean = requestsHarmonyGitCommit(prompt);
  const needPush: boolean = requestsHarmonyGitPush(prompt);
  if (!needCommit && !needPush) {
    return undefined;
  }
  let commitSucceeded: boolean = false;
  let commitFailed: boolean = false;
  let pushSucceeded: boolean = false;
  let pushFailed: boolean = false;
  let pushAuthFailed: boolean = false;
  const list: HarmonyGitActionObservation[] = Array.isArray(actions) ? actions : [];
  for (let i = 0; i < list.length; i += 1) {
    const action: HarmonyGitActionObservation = list[i];
    if (!action) {
      continue;
    }
    const status: string = (action.status ?? '').toLowerCase();
    const ok: boolean = (status === 'ok' || status === 'succeeded') &&
      (action.exitCode === undefined || action.exitCode === 0);
    const failed: boolean = status === 'failed' || status === 'error' ||
      (action.exitCode !== undefined && action.exitCode !== 0);
    if (action.toolName === 'sync_repo' && action.syncMode === 'push') {
      if (ok) {
        commitSucceeded = true;
        pushSucceeded = true;
      } else if (failed) {
        pushFailed = true;
        if (isGitAuthFailureText(action.outputText ?? '')) {
          pushAuthFailed = true;
        }
      }
      continue;
    }
    if (action.toolName !== 'run_command') {
      continue;
    }
    const sub: string = inspectHarmonyGitSubcommand(action.command, action.args);
    if (sub === 'commit') {
      if (ok) {
        commitSucceeded = true;
      } else if (failed) {
        commitFailed = true;
      }
    } else if (sub === 'push') {
      if (ok) {
        pushSucceeded = true;
      } else if (failed) {
        pushFailed = true;
        if (isGitAuthFailureText(action.outputText ?? '')) {
          pushAuthFailed = true;
        }
      }
    }
  }
  if (needCommit && !commitSucceeded && commitFailed) {
    return {
      status: 'FAIL',
      reasonCode: 'GIT_COMMIT_FAILED',
      nextAction: 'RETRY_GIT_COMMIT',
      message: '请求的 git commit 执行失败，且后续没有成功的提交记录。'
    };
  }
  if (needPush && !pushSucceeded) {
    if (pushFailed && pushAuthFailed) {
      return {
        status: 'FAIL',
        reasonCode: 'GIT_PUSH_AUTH_REQUIRED',
        nextAction: 'PROVIDE_GIT_TOKEN',
        message: 'git push 因缺少或无效凭据失败；请在设置中配置 Git 访问令牌（PAT），或通过 sync_repo(mode="push", token=...) 推送，避免盲目重试。'
      };
    }
    if (pushFailed) {
      return {
        status: 'FAIL',
        reasonCode: 'GIT_PUSH_FAILED',
        nextAction: 'CHECK_GIT_PUSH_ERROR',
        message: '请求的 git push 执行失败，且后续没有成功的推送记录。'
      };
    }
    return {
      status: 'UNCERTAIN',
      reasonCode: 'GIT_PUSH_UNVERIFIED',
      nextAction: hasPushCredentials ? 'EXECUTE_GIT_PUSH' : 'NEED_PUSH_CREDENTIALS',
      message: hasPushCredentials
        ? '未观察到成功的 git push 或 sync_repo(mode="push") 记录。'
        : '未观察到成功的 git push 记录，且当前环境未检测到可用的 Git 推送凭据（PAT）。'
    };
  }
  if (needCommit && !commitSucceeded && !pushSucceeded) {
    return {
      status: 'UNCERTAIN',
      reasonCode: 'GIT_COMMIT_UNVERIFIED',
      nextAction: 'EXECUTE_GIT_COMMIT',
      message: '未观察到成功的 git commit 或 sync_repo(mode="push") 记录。'
    };
  }
  return undefined;
}

function tokenizeStoredRunCommand(rawText: string): string[] {
  const firstLine: string = (rawText ?? '').split('\n')[0].trim();
  const tokens: string[] = [];
  let i: number = 0;
  while (i < firstLine.length) {
    while (i < firstLine.length && (firstLine[i] === ' ' || firstLine[i] === '\t')) {
      i += 1;
    }
    if (i >= firstLine.length) {
      break;
    }
    const ch: string = firstLine[i];
    if (ch === '"') {
      let end: number = i + 1;
      let buf: string = '';
      while (end < firstLine.length) {
        if (firstLine[end] === '\\' && end + 1 < firstLine.length) {
          buf += firstLine[end + 1];
          end += 2;
          continue;
        }
        if (firstLine[end] === '"') {
          end += 1;
          break;
        }
        buf += firstLine[end];
        end += 1;
      }
      tokens.push(buf);
      i = end;
      continue;
    }
    let end: number = i;
    while (end < firstLine.length && firstLine[end] !== ' ' && firstLine[end] !== '\t') {
      end += 1;
    }
    tokens.push(firstLine.slice(i, end));
    i = end;
  }
  return tokens;
}

function parseExitCodeFromToolText(text: string): number | undefined {
  const match: RegExpExecArray | null = /退出码\s*(-?\d+)/.exec(text ?? '');
  if (!match) {
    return undefined;
  }
  const num: number = Number(match[1]);
  return Number.isSafeInteger(num) ? num : undefined;
}

function isCleanAndUpToDateGitStatus(text: string): boolean {
  const lower: string = (text ?? '').toLowerCase();
  const hasClean: boolean = lower.indexOf('working tree clean') >= 0 || lower.indexOf('nothing to commit') >= 0;
  const hasUpToDate: boolean = lower.indexOf('up to date with') >= 0 || lower.indexOf('up-to-date with') >= 0;
  return hasClean && hasUpToDate;
}

export interface HarmonyGitStoredMessage {
  role: string;
  text: string;
  status?: string;
  toolName?: string;
}

export function evaluateStoredTaskGitDelivery(
  title: string,
  incomplete: boolean,
  messages: HarmonyGitStoredMessage[]
): HarmonyGitDeliveryGap | undefined {
  if (incomplete) {
    return undefined;
  }
  const msgs: HarmonyGitStoredMessage[] = Array.isArray(messages) ? messages : [];
  let lastUserIdx: number = -1;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const prompt: string = lastUserIdx >= 0 ? (msgs[lastUserIdx].text ?? '') : (title ?? '');
  if (isGitDeliveryDiagnosisPrompt(prompt)) {
    return undefined;
  }
  if (!requestsHarmonyGitCommit(prompt) && !requestsHarmonyGitPush(prompt)) {
    return undefined;
  }
  const startIdx: number = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  const actions: HarmonyGitActionObservation[] = [];
  let cleanAndSynced: boolean = false;
  for (let i = startIdx; i < msgs.length; i += 1) {
    const msg = msgs[i];
    if (msg.role !== 'tool') {
      continue;
    }
    const text: string = msg.text ?? '';
    const msgStatus: string = (msg.status ?? '').toLowerCase();
    const isFailed: boolean = msgStatus === 'failed' || msgStatus === 'error' || msgStatus === 'denied';
    if (msg.toolName === 'sync_repo') {
      const firstLine: string = text.split('\n')[0] ?? '';
      let syncMode: string = 'pull';
      if (firstLine.indexOf('[push]') >= 0) {
        syncMode = 'push';
      } else if (firstLine.indexOf('[status]') >= 0) {
        syncMode = 'status';
      }
      actions.push({
        toolName: 'sync_repo',
        command: 'sync_repo',
        args: [],
        syncMode: syncMode,
        status: isFailed ? 'failed' : 'ok',
        outputText: text
      });
      continue;
    }
    if (msg.toolName === 'run_command') {
      const tokens: string[] = tokenizeStoredRunCommand(text);
      if (tokens.length === 0) {
        continue;
      }
      const cmd: string = tokens[0];
      const argv: string[] = tokens.slice(1);
      const exitCode: number | undefined = parseExitCodeFromToolText(text);
      const effectiveStatus: string = (isFailed || (exitCode !== undefined && exitCode !== 0)) ? 'failed' : 'ok';
      if (normalizeBinaryStem(cmd) === 'git' && argv.length > 0 && argv[0].toLowerCase() === 'status' &&
        effectiveStatus === 'ok' && isCleanAndUpToDateGitStatus(text)) {
        cleanAndSynced = true;
      }
      actions.push({
        toolName: 'run_command',
        command: cmd,
        args: argv,
        status: effectiveStatus,
        exitCode: exitCode,
        outputText: text
      });
    }
  }
  const gap: HarmonyGitDeliveryGap | undefined = evaluateHarmonyGitDelivery(prompt, actions, false);
  if (!gap) {
    return undefined;
  }
  if ((gap.reasonCode === 'GIT_PUSH_UNVERIFIED' || gap.reasonCode === 'GIT_COMMIT_UNVERIFIED') && cleanAndSynced) {
    return undefined;
  }
  return gap;
}
