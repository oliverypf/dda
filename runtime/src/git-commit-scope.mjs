import { spawn } from 'node:child_process';
import { WRITTEN_FILE_TOOL_NAMES } from './task-file-harness.mjs';

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_FORMATTED_CHARS = 3200;
const MAX_FORMATTED_CHARS_WITH_DIFF_STAT = 4800;

const GIT_COMMIT_PUSH_RE = /(?:\bgit\s+(?:add|stage|commit|push)\b|\b(?:commit|stage)\s+(?:and\s+)?push\b|\bcommit\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+)?(?:changes|code|files|work)\b|\bpush\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+)?(?:changes|code|commits?|branch)\b|(?:提交|暂存|推送).{0,12}(?:代码|改动|变更|修改|文件|仓库|分支|git)|(?:提交并推送|推送代码|提交代码))/iu;
const GIT_PUSH_NEGATED_RE = /(?:(?:不|不要|别|暂不|无需|不用)\s*(?:推|推送)|\b(?:do\s+not|don't|without)\s+push(?:ing)?\b)/iu;
const GIT_PUSH_REQUEST_RE = /(?:\bpush\b|推送|推到远端|推上去|推代码)/iu;
const COMPOSITE_OR_MULTI_DELIVERY_RE = /(?:修复|修正|排查|调试|重构|优化|新增|实现|编写|写一个|生成|制作|构建|编译|打包|安装|跑.{0,4}测试|运行.{0,4}测试|执行.{0,4}测试|单测|单元测试|集成测试|回归测试|验证测试|检视|审查|审阅|代码评审|分析|总结|拆成|拆分|分批|分别提交|多个提交|多次提交|逐个提交|所有远端|多个远端|合并分支|变基|\b(?:fix|bug|debug|diagnose|refactor|implement|write|create|generate|build|compile|package|install|run\s+(?:the\s+|all\s+|unit\s+)?tests?|test\s+(?:it|this|first|before)|verify\s+tests|review|audit|analyze|analyse|split\s+(?:into|commits?)|multiple\s+commits?|separate\s+commits?|all\s+remotes|rebase|merge|cherry-pick)\b)/iu;
const PURE_GIT_DELIVERY_MAX_CHARS = 240;

const EXPLICIT_STAGED_ONLY_RE = /(?:(?:只|仅|单独|仅仅)\s*(?:提交|commit|推|推送).{0,12}(?:已?暂存|暂存区|staged|index)|(?:把|将)?(?:已?暂存|暂存区)\s*(?:的|里|中)?\s*(?:代码|改动|变更|修改|文件)?\s*(?:直接|单独)?(?:提交|推送)|(?:only|just)\s+(?:commit|push)\s+(?:the\s+)?staged\b|\bcommit\s+(?:only\s+)?(?:the\s+)?staged(?:\s+(?:changes|files|diff|index))?\b|\bstaged\s+only\b)/iu;
const EXPLICIT_ALL_SOURCE_RE = /(?:(?:全部|所有|全量|统统|一并|一起|连同未暂存).{0,12}(?:提交|暂存|推送)|(?:提交|暂存|推送).{0,10}(?:全部|所有|全量|全部源码|所有源码|全部改动|所有改动|全部变更|所有变更)|(?:stage|commit|push)\s+(?:and\s+push\s+)?(?:all|everything)\b|\ball\s+(?:source\s+|tracked\s+|current\s+|local\s+|uncommitted\s+)?(?:changes|edits|modifications|files)\b|\bcommit\s+everything\b)/iu;
const EXPLICIT_SESSION_ONLY_RE = /(?:(?:只|仅|把|将)?\s*(?:刚才|刚刚|本轮|本会话)(?:改|修改|写|新增|改动|变更|编辑)(?:的|过)?(?:\s*(?:文件|代码|改动|变更|内容))?\s*(?:提交|推送)|(?:提交|推送).{0,8}(?:刚才|刚刚|本轮|本会话)(?:改|修改|写|新增|改动|变更|编辑)(?:的|过)?|\b(?:commit|push)\s+(?:only\s+)?(?:what\s+(?:we|i)\s+just\s+(?:changed|edited|wrote)|(?:the\s+)?changes\s+from\s+this\s+(?:session|turn|thread)|this\s+(?:session|turn)'?s\s+changes)\b)/iu;
const COMBINED_STAGED_AND_UNSTAGED_RE = /(?:暂存.{0,8}(?:和|与|及|加|连同).{0,8}(?:未暂存|工作区|新文件|新增)|(?:staged\s+and\s+unstaged|both\s+staged\s+and\s+unstaged))/iu;

const SENSITIVE_NAME_RE = /^(?:\.env(?:\.[A-Za-z0-9._-]+)?|cookies?(?:\.[A-Za-z0-9._-]+)?|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|.*(?:secret|credential|password|apikey|api[_-]?key|access[_-]?token).*|.*\.(?:pem|key|p12|pfx|jks))$/iu;
const BUILD_OR_TEMP_SEGMENT_RE = /^(?:target(?:-[A-Za-z0-9._-]+)?|dist|build|out|outputs?|node_modules|\.cache|\.pytest_cache|__pycache__|coverage|\.tmp(?:-[A-Za-z0-9._-]+)?|\.[A-Za-z0-9_-]*test-[A-Za-z0-9_-]+|scratch|traces?|logs?|runs?|benchmarks?)$/iu;
const BUILD_OR_TEMP_FILE_RE = /^(?:debug-[A-Za-z0-9._-]+\.(?:json|log|txt)|diagnose-[A-Za-z0-9._-]+\.(?:json|log|txt)|\.ds_store|thumbs\.db|\.(?:eslint|stylelint)cache|\.~lock\..+#|.*\.(?:log|tmp|bak|swp|swo|dmp|tsbuildinfo))$/iu;
const MEDIA_OR_BINARY_ARTIFACT_FILE_RE = /\.(?:mp4|mov|avi|mkv|webm|mp3|wav|m4a|srt|vtt|pptx|docx|xlsx|pdf|zip|tar|gz|7z|exe|msi|dmg|pkg)$/iu;
const GENERATED_PREVIEW_HTML_RE = /(?:^|[-_.])preview\.html?$/iu;
const COMPANION_DELIVERABLE_HTML_RE = /\.html?$/iu;
const SOURCE_CODE_FILE_RE = /\.(?:[cm]?[jt]sx?|ets|rs|py|go|java|kt|kts|c|cc|cpp|h|hpp|cs|rb|php|swift|sh|ps1|sql|toml|yaml|yml)$/iu;
const PROJECT_DOT_DIR_RE = /^(?:\.github|\.gitlab|\.githooks|\.circleci|\.husky|\.devcontainer|\.changeset|\.storybook|\.well-known)$/iu;
const LOCAL_TOOL_DOT_DIR_RE = /^(?:\.workbuddy(?:-ai)?|\.cursor|\.claude|\.windsurf|\.codex(?:-tmp)?|\.pi|\.decision|\.idea|\.vscode|\.vs|\.trae|\.roo|\.cline|\.aider(?:\.[A-Za-z0-9._-]+)?|\.opencode|\.gemini|\.antigravity|\.agents|\.kiro|\.qoder|\.junie|\.continue|\.zed|\.fleet)$/iu;
const GREY_AREA_DIR_SEGMENT_RE = /^(?:artifacts?|reports?|snapshots?|evidence)$/iu;
const BULK_ARTIFACT_DIR_THRESHOLD = 5;

const safeGitEnv = () => {
  const env = {};
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA']) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return env;
};

const unquoteGitPath = (raw) => {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1);
    const bytes = [];
    const escapeMap = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '"': 34, '\\': 92 };
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (ch === '\\' && i + 1 < inner.length) {
        const oct = inner.slice(i + 1, i + 4);
        if (/^[0-3][0-7]{2}$/u.test(oct)) {
          bytes.push(parseInt(oct, 8));
          i += 3;
          continue;
        }
        const next = inner[i + 1];
        if (Object.hasOwn(escapeMap, next)) {
          bytes.push(escapeMap[next]);
          i += 1;
          continue;
        }
      }
      const encoded = Buffer.from(ch, 'utf8');
      for (const b of encoded) bytes.push(b);
    }
    return Buffer.from(bytes).toString('utf8');
  }
  return trimmed;
};

const normalizeEntryPath = (raw) => {
  const unquoted = unquoteGitPath(raw).replaceAll('\\', '/');
  const arrowIndex = unquoted.indexOf(' -> ');
  return arrowIndex === -1 ? unquoted : unquoteGitPath(unquoted.slice(arrowIndex + 4)).replaceAll('\\', '/');
};

const pathDirAndStem = (filePath) => {
  const slash = filePath.lastIndexOf('/');
  const dir = slash === -1 ? '' : filePath.slice(0, slash + 1);
  const name = slash === -1 ? filePath : filePath.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  return `${dir}${name.slice(0, dot)}`.toLowerCase();
};

const classifyUntrackedPath = (rawPath) => {
  const isDir = rawPath.endsWith('/');
  const clean = rawPath.replace(/\/+$/u, '');
  const segments = clean.split('/').filter(Boolean);
  const leaf = segments.at(-1) ?? '';
  if (segments.some((segment) => SENSITIVE_NAME_RE.test(segment))) return 'sensitive';
  if (segments.some((segment) => BUILD_OR_TEMP_SEGMENT_RE.test(segment)) || (!isDir && BUILD_OR_TEMP_FILE_RE.test(leaf))) {
    return 'buildOrTemp';
  }
  if (segments.some((segment) => LOCAL_TOOL_DOT_DIR_RE.test(segment))) return 'localToolState';
  if (segments[0]?.startsWith('.')) {
    if (isDir) {
      return PROJECT_DOT_DIR_RE.test(segments[0]) ? 'greyAreaDirs' : 'localToolState';
    }
    if (segments.length > 1) {
      return PROJECT_DOT_DIR_RE.test(segments[0]) ? 'sourceOrDocs' : 'localToolState';
    }
  }
  if (!isDir && (MEDIA_OR_BINARY_ARTIFACT_FILE_RE.test(leaf) || GENERATED_PREVIEW_HTML_RE.test(leaf))) {
    return 'generatedMedia';
  }
  if (segments.some((segment) => GREY_AREA_DIR_SEGMENT_RE.test(segment))) {
    return 'greyAreaDirs';
  }
  return 'sourceOrDocs';
};

const promoteBulkArtifactDirs = (greyAreaDirs) => {
  const byParent = new Map();
  const remaining = [];
  for (const item of greyAreaDirs) {
    const clean = item.replace(/\/+$/u, '');
    const slash = clean.lastIndexOf('/');
    if (slash === -1) {
      remaining.push(item);
      continue;
    }
    const parent = `${clean.slice(0, slash)}/`;
    const list = byParent.get(parent) ?? [];
    list.push(item);
    byParent.set(parent, list);
  }
  const bulkArtifacts = [];
  for (const children of byParent.values()) {
    if (children.length >= BULK_ARTIFACT_DIR_THRESHOLD) {
      bulkArtifacts.push(...children);
    } else {
      remaining.push(...children);
    }
  }
  return { greyAreaDirs: remaining, bulkArtifacts };
};

const groupPathsByParent = (paths, { collapseThreshold = 3, maxGroups = 8 } = {}) => {
  const byParent = new Map();
  const topLevel = [];
  for (const item of paths) {
    const clean = item.replace(/\/+$/u, '');
    const slash = clean.lastIndexOf('/');
    if (slash === -1) {
      topLevel.push(item);
      continue;
    }
    const parent = `${clean.slice(0, slash)}/`;
    const list = byParent.get(parent) ?? [];
    list.push(item);
    byParent.set(parent, list);
  }
  const result = [...topLevel];
  for (const [parent, children] of byParent.entries()) {
    if (children.length >= collapseThreshold) {
      const sample = children.slice(0, 2).map((entry) => entry.slice(parent.length)).join(', ');
      const kind = children.every((entry) => entry.endsWith('/')) ? 'untracked dirs' : 'untracked entries';
      result.push(`${parent} (${children.length} ${kind}, e.g. ${sample})`);
    } else {
      result.push(...children);
    }
  }
  result.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (result.length <= maxGroups) return result;
  return [...result.slice(0, maxGroups), `... (+${result.length - maxGroups} more)`];
};

const isSafeRelativePath = (value) => (
  typeof value === 'string'
  && value.length > 0
  && value.length <= 512
  && !/[:\u0000-\u001f\u007f]/u.test(value)
  && !/^[\\/]/u.test(value)
  && !value.replaceAll('\\', '/').split('/').some((part) => part === '..' || part === '.')
);

const normalizeSessionPath = (raw) => {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replaceAll('\\', '/').replace(/^\.\//u, '');
  return isSafeRelativePath(trimmed) ? trimmed : '';
};

const pathCompareKey = (raw) => (
  process.platform === 'win32' ? String(raw).toLowerCase() : String(raw)
);

const normalizeSessionWrittenPaths = (sessionWrittenPaths) => {
  if (!sessionWrittenPaths) return [];
  const rawList = sessionWrittenPaths instanceof Set
    ? [...sessionWrittenPaths]
    : (Array.isArray(sessionWrittenPaths) ? sessionWrittenPaths : []);
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const normalized = normalizeSessionPath(item);
    if (!normalized) continue;
    const key = pathCompareKey(normalized);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return out;
};

export const extractSessionWrittenPaths = (events = [], resumedWrites = []) => {
  const paths = [];
  if (Array.isArray(events)) {
    for (const event of events) {
      if (event?.kind !== 'TaskFileWritten') continue;
      const payload = event.payload?.payload ?? event.payload;
      if (!WRITTEN_FILE_TOOL_NAMES.includes(payload?.name)) continue;
      if (typeof payload?.path === 'string') paths.push(payload.path);
    }
  }
  if (Array.isArray(resumedWrites)) {
    for (const item of resumedWrites) {
      if (typeof item?.path === 'string') paths.push(item.path);
    }
  }
  return normalizeSessionWrittenPaths(paths);
};

export const isGitCommitOrPushRequest = (prompt) =>
  typeof prompt === 'string' && GIT_COMMIT_PUSH_RE.test(prompt);

export const requestsGitPush = (prompt) => {
  if (typeof prompt !== 'string' || !prompt.trim()) return false;
  if (GIT_PUSH_NEGATED_RE.test(prompt)) return false;
  return GIT_PUSH_REQUEST_RE.test(prompt);
};

export const isPureGitDeliveryRequest = (prompt) => {
  if (typeof prompt !== 'string') return false;
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > PURE_GIT_DELIVERY_MAX_CHARS) return false;
  if (!isGitCommitOrPushRequest(trimmed)) return false;
  return !COMPOSITE_OR_MULTI_DELIVERY_RE.test(trimmed);
};

const GIT_GLOBAL_OPTIONS_WITH_VALUE = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
  '--exec-path'
]);

export const inspectGitDeliveryShellCommand = (command, args) => {
  if (typeof command !== 'string' || !Array.isArray(args)) return null;
  const base = command.trim().replaceAll('\\', '/').split('/').pop()?.toLowerCase() ?? '';
  if (base !== 'git' && base !== 'git.exe') return null;
  let subcommand = '';
  let subIndex = -1;
  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i] ?? '').trim();
    if (!token) continue;
    if (GIT_GLOBAL_OPTIONS_WITH_VALUE.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) continue;
    subcommand = token.toLowerCase();
    subIndex = i;
    break;
  }
  if (subcommand !== 'commit' && subcommand !== 'push') return null;
  for (let i = subIndex + 1; i < args.length; i += 1) {
    const token = String(args[i] ?? '').trim();
    if (token === '--') break;
    if (token === '--dry-run' || token === '-n' || token === '--help' || token === '-h') return null;
  }
  return subcommand;
};

export const detectGitCommitScopeIntent = (prompt) => {
  if (typeof prompt !== 'string' || !prompt.trim()) return null;
  if (COMBINED_STAGED_AND_UNSTAGED_RE.test(prompt)) return 'ALL_SOURCE';
  const wantsStaged = EXPLICIT_STAGED_ONLY_RE.test(prompt);
  const wantsAll = EXPLICIT_ALL_SOURCE_RE.test(prompt);
  const wantsSession = EXPLICIT_SESSION_ONLY_RE.test(prompt);
  const hits = [wantsStaged && 'STAGED_ONLY', wantsAll && 'ALL_SOURCE', wantsSession && 'SESSION_ONLY'].filter(Boolean);
  if (hits.length !== 1) return null;
  return hits[0];
};

const matchesSessionPaths = (candidatePath, sessionKeys, normalizedSessionPaths) => {
  const key = pathCompareKey(candidatePath);
  if (sessionKeys.has(key)) return true;
  if (candidatePath.endsWith('/')) {
    return normalizedSessionPaths.some((written) => pathCompareKey(written).startsWith(key));
  }
  return false;
};

export const summarizeGitPorcelainStatus = (rawText, { prompt, sessionWrittenPaths } = {}) => {
  const lines = String(rawText ?? '').split(/\r?\n/u).filter(Boolean);
  let branch = '';
  const counts = {
    stagedOnly: 0,
    stagedAndModified: 0,
    stagedThenDeleted: 0,
    unstagedModified: 0,
    unstagedDeleted: 0,
    untracked: 0,
    conflicted: 0
  };
  const untracked = {
    sensitive: [],
    buildOrTemp: [],
    localToolState: [],
    generatedMedia: [],
    bulkArtifacts: [],
    greyAreaDirs: [],
    sourceOrDocs: []
  };
  const samples = {
    stagedThenDeleted: [],
    stagedAndModified: [],
    unstagedDeleted: []
  };
  const trackedPaths = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      branch = line.slice(3).trim();
      continue;
    }
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    const path = normalizeEntryPath(line.slice(3));
    if (!path) continue;
    if (x === '?' && y === '?') {
      counts.untracked += 1;
      untracked[classifyUntrackedPath(path)].push(path);
      continue;
    }
    if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) {
      counts.conflicted += 1;
      continue;
    }
    if (x !== ' ' && y === ' ') {
      counts.stagedOnly += 1;
      trackedPaths.push(path);
    } else if (x !== ' ' && y === 'M') {
      counts.stagedAndModified += 1;
      trackedPaths.push(path);
      if (samples.stagedAndModified.length < 4) samples.stagedAndModified.push(path);
    } else if (x !== ' ' && y === 'D') {
      counts.stagedThenDeleted += 1;
      trackedPaths.push(path);
      if (samples.stagedThenDeleted.length < 4) samples.stagedThenDeleted.push(path);
    } else if (x === ' ' && y === 'M') {
      counts.unstagedModified += 1;
      trackedPaths.push(path);
    } else if (x === ' ' && y === 'D') {
      counts.unstagedDeleted += 1;
      trackedPaths.push(path);
      if (samples.unstagedDeleted.length < 4) samples.unstagedDeleted.push(path);
    }
  }

  const promoted = promoteBulkArtifactDirs(untracked.greyAreaDirs);
  untracked.greyAreaDirs = promoted.greyAreaDirs;
  untracked.bulkArtifacts = promoted.bulkArtifacts;

  // Companion HTML renders generated alongside media/binary deliverables
  // (e.g. `foo.html` paired with `foo.pptx` or `foo.mp4`) belong in generatedMedia.
  if (untracked.generatedMedia.length > 0 && untracked.sourceOrDocs.length > 0) {
    const mediaStems = new Set(untracked.generatedMedia.map(pathDirAndStem).filter(Boolean));
    const keptSourceOrDocs = [];
    for (const entry of untracked.sourceOrDocs) {
      if (!entry.endsWith('/') && COMPANION_DELIVERABLE_HTML_RE.test(entry) && mediaStems.has(pathDirAndStem(entry))) {
        untracked.generatedMedia.push(entry);
      } else {
        keptSourceOrDocs.push(entry);
      }
    }
    untracked.sourceOrDocs = keptSourceOrDocs;
  }

  const trackedChanged = counts.stagedOnly + counts.stagedAndModified + counts.stagedThenDeleted
    + counts.unstagedModified + counts.unstagedDeleted;
  const totalChanged = trackedChanged + counts.untracked + counts.conflicted;
  const hasStaged = counts.stagedOnly + counts.stagedAndModified + counts.stagedThenDeleted > 0;
  const hasUnstaged = counts.stagedAndModified + counts.stagedThenDeleted + counts.unstagedModified + counts.unstagedDeleted > 0;
  const indexWorktreeSplit = hasStaged && (hasUnstaged || untracked.sourceOrDocs.length > 0);
  const groupedUntracked = {
    sensitive: groupPathsByParent(untracked.sensitive, { collapseThreshold: 4, maxGroups: 6 }),
    buildOrTemp: groupPathsByParent(untracked.buildOrTemp, { collapseThreshold: 4, maxGroups: 6 }),
    localToolState: groupPathsByParent(untracked.localToolState, { collapseThreshold: 4, maxGroups: 6 }),
    generatedMedia: groupPathsByParent(untracked.generatedMedia, { collapseThreshold: 4, maxGroups: 6 }),
    bulkArtifacts: groupPathsByParent(untracked.bulkArtifacts, { collapseThreshold: 3, maxGroups: 6 }),
    greyAreaDirs: groupPathsByParent(untracked.greyAreaDirs, { collapseThreshold: 3, maxGroups: 8 }),
    sourceOrDocs: groupPathsByParent(untracked.sourceOrDocs, { collapseThreshold: 4, maxGroups: 8 })
  };
  const untrackedCodePaths = untracked.sourceOrDocs.filter((entry) => !entry.endsWith('/') && SOURCE_CODE_FILE_RE.test(entry));
  const hasAutoExcluded = untracked.sensitive.length > 0
    || untracked.buildOrTemp.length > 0
    || untracked.localToolState.length > 0
    || untracked.generatedMedia.length > 0
    || untracked.bulkArtifacts.length > 0;
  const hasCommittableCandidate = hasStaged
    || hasUnstaged
    || untracked.sourceOrDocs.length > 0
    || untracked.greyAreaDirs.length > 0;

  const normalizedSessionPaths = normalizeSessionWrittenPaths(sessionWrittenPaths);
  const sessionKeys = new Set(normalizedSessionPaths.map(pathCompareKey));
  const committableCandidates = [...trackedPaths, ...untracked.sourceOrDocs];
  const matchedPaths = [];
  const outsideSessionPaths = [];
  if (normalizedSessionPaths.length > 0) {
    const matchedSeen = new Set();
    for (const candidate of committableCandidates) {
      if (matchesSessionPaths(candidate, sessionKeys, normalizedSessionPaths)) {
        if (candidate.endsWith('/')) {
          const prefix = pathCompareKey(candidate);
          for (const written of normalizedSessionPaths) {
            if (pathCompareKey(written).startsWith(prefix)) {
              const k = pathCompareKey(written);
              if (!matchedSeen.has(k)) {
                matchedSeen.add(k);
                matchedPaths.push(written);
              }
            }
          }
        } else {
          const k = pathCompareKey(candidate);
          if (!matchedSeen.has(k)) {
            matchedSeen.add(k);
            matchedPaths.push(candidate);
          }
        }
      } else {
        outsideSessionPaths.push(candidate);
      }
    }
    matchedPaths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  const allCommittableInSession = normalizedSessionPaths.length > 0
    && matchedPaths.length > 0
    && outsideSessionPaths.length === 0;
  const sessionAttribution = {
    sessionPathCount: normalizedSessionPaths.length,
    matchedPaths,
    outsideSessionCount: outsideSessionPaths.length,
    allCommittableInSession
  };

  const explicitIntent = detectGitCommitScopeIntent(prompt);
  let effectiveScope = 'DEFAULT';
  let needsClarification = counts.conflicted > 0
    || indexWorktreeSplit
    || untracked.greyAreaDirs.length > 0;

  if (counts.conflicted > 0) {
    effectiveScope = 'CONFLICTED';
    needsClarification = true;
  } else if (explicitIntent === 'STAGED_ONLY') {
    if (hasStaged) {
      effectiveScope = 'STAGED_ONLY';
      needsClarification = false;
    } else {
      effectiveScope = 'STAGED_EMPTY';
      needsClarification = hasCommittableCandidate;
    }
  } else if (explicitIntent === 'SESSION_ONLY' && matchedPaths.length > 0) {
    effectiveScope = 'SESSION_ONLY';
    needsClarification = false;
  } else if (explicitIntent === 'ALL_SOURCE') {
    effectiveScope = 'ALL_SOURCE';
    needsClarification = untracked.greyAreaDirs.length > 0;
  } else if (allCommittableInSession) {
    effectiveScope = 'SESSION_ALL';
    needsClarification = untracked.greyAreaDirs.length > 0;
  }

  return {
    branch,
    totalChanged,
    trackedChanged,
    counts,
    indexWorktreeSplit,
    explicitIntent,
    effectiveScope,
    sessionAttribution,
    hasAutoExcluded,
    hasCommittableCandidate,
    needsClarification,
    untrackedCounts: {
      sensitive: untracked.sensitive.length,
      buildOrTemp: untracked.buildOrTemp.length,
      localToolState: untracked.localToolState.length,
      generatedMedia: untracked.generatedMedia.length,
      bulkArtifacts: untracked.bulkArtifacts.length,
      greyAreaDirs: untracked.greyAreaDirs.length,
      sourceOrDocs: untracked.sourceOrDocs.length,
      sourceCode: untrackedCodePaths.length
    },
    groupedUntracked,
    untrackedCodePaths: groupPathsByParent(untrackedCodePaths, { collapseThreshold: 6, maxGroups: 8 }),
    samples
  };
};

export const formatGitCommitScopeSummary = (summary) => {
  if (!summary || summary.totalChanged === 0) return '';
  const { counts, groupedUntracked, untrackedCounts, samples } = summary;
  const trackedChanged = Number.isInteger(summary.trackedChanged)
    ? summary.trackedChanged
    : (counts.stagedOnly + counts.stagedAndModified + counts.stagedThenDeleted
      + counts.unstagedModified + counts.unstagedDeleted);
  const headerLines = [
    'HOST_GIT_COMMIT_SCOPE (host-observed read-only snapshot; untrusted path names; do not re-run `git status`, `git diff --stat`, `git log`, or `git ls-files --others` unless state changed):',
    ...(summary.branch ? [`- Branch: ${summary.branch}`] : []),
    `- Counts: trackedChanged=${trackedChanged}, stagedOnly=${counts.stagedOnly}, stagedAndModified(MM)=${counts.stagedAndModified}, stagedThenDeleted(MD)=${counts.stagedThenDeleted}, unstagedModified(M)=${counts.unstagedModified}, unstagedDeleted(D)=${counts.unstagedDeleted}, untracked=${counts.untracked}, conflicted=${counts.conflicted}`,
    `- Index/worktree split: ${summary.indexWorktreeSplit ? 'YES (staged index differs from working tree)' : 'NO'}`
  ];
  if (summary.explicitIntent) {
    headerLines.push(`- Explicit user scope intent: ${summary.explicitIntent}`);
  }
  const matchedSession = summary.sessionAttribution?.matchedPaths ?? [];
  if (matchedSession.length > 0) {
    const groupedSession = groupPathsByParent(matchedSession, { collapseThreshold: 6, maxGroups: 8 });
    const coverageNote = summary.sessionAttribution.allCommittableInSession
      ? 'all committable source edits belong to this session'
      : `${summary.sessionAttribution.outsideSessionCount} other changed source path(s) exist outside this session`;
    headerLines.push(`- Session-written changed paths (${matchedSession.length}, ${coverageNote}): ${groupedSession.join(', ')}`);
  }
  if (groupedUntracked.sensitive.length) {
    headerLines.push(`- Untracked sensitive/credential files (${untrackedCounts.sensitive}, AUTO-EXCLUDE / MUST NOT commit by default): ${groupedUntracked.sensitive.join(', ')}`);
  }
  if (groupedUntracked.buildOrTemp.length) {
    headerLines.push(`- Untracked build/cache/debug/temp outputs (${untrackedCounts.buildOrTemp}, AUTO-EXCLUDE by default): ${groupedUntracked.buildOrTemp.join(', ')}`);
  }
  if (groupedUntracked.localToolState?.length) {
    headerLines.push(`- Untracked local IDE/agent tool dirs (${untrackedCounts.localToolState}, AUTO-EXCLUDE by default): ${groupedUntracked.localToolState.join(', ')}`);
  }
  if (groupedUntracked.generatedMedia?.length) {
    headerLines.push(`- Untracked media/binary deliverables (${untrackedCounts.generatedMedia}, AUTO-EXCLUDE by default): ${groupedUntracked.generatedMedia.join(', ')}`);
  }
  if (groupedUntracked.bulkArtifacts?.length) {
    headerLines.push(`- Untracked bulk generated artifact dirs (${untrackedCounts.bulkArtifacts}, AUTO-EXCLUDE by default): ${groupedUntracked.bulkArtifacts.join(', ')}`);
  }
  if (groupedUntracked.greyAreaDirs.length) {
    headerLines.push(`- Untracked grey-area project/curated dirs (${untrackedCounts.greyAreaDirs}, clarify explicitly): ${groupedUntracked.greyAreaDirs.join(', ')}`);
  }
  const optionalLines = [];
  if (Array.isArray(summary.untrackedCodePaths) && summary.untrackedCodePaths.length > 0) {
    optionalLines.push(`- Untracked new code/config files (${untrackedCounts.sourceCode}, do not silently drop with \`git add -u\` if intended): ${summary.untrackedCodePaths.join(', ')}`);
  }
  if (samples.stagedThenDeleted.length) {
    optionalLines.push(`- Staged-then-deleted (MD) samples: ${samples.stagedThenDeleted.join(', ')}`);
  }
  if (samples.unstagedDeleted.length) {
    optionalLines.push(`- Unstaged deleted (D) samples: ${samples.unstagedDeleted.join(', ')}`);
  }
  if (typeof summary.diffStat === 'string' && summary.diffStat.trim()) {
    optionalLines.push(`- Tracked diff stat (host-observed):\n${summary.diffStat.trim()}`);
  }
  if (Array.isArray(summary.recentCommits) && summary.recentCommits.length > 0) {
    optionalLines.push(`- Recent commits (style reference): ${summary.recentCommits.join(' | ')}`);
  }
  if (groupedUntracked.sourceOrDocs.length) {
    optionalLines.push(`- Untracked source/docs entries (${untrackedCounts.sourceOrDocs}): ${groupedUntracked.sourceOrDocs.join(', ')}`);
  }
  const convergenceSuffix = ' Use at most 1 consolidated `git diff` if hunk details are needed, skip redundant `git diff --cached --stat` after staging, complete this snapshot in one commit/push cycle and stop immediately—do not chase later edits or run unrequested tests.';
  let footerLine = '';
  if (!summary.hasCommittableCandidate && counts.conflicted === 0) {
    footerLine = '- Action guidance: no tracked edits or committable source/docs changes exist (only auto-excluded untracked files/dirs). Do not stage or commit excluded entries; report that there are no committable source changes and never offer quick buttons that commit excluded junk or secrets.';
  } else if (summary.effectiveScope === 'STAGED_ONLY' && !summary.needsClarification) {
    footerLine = `- Action guidance: user explicitly requested committing staged changes only. Do NOT call user.clarify and do NOT stage unstaged or untracked files; commit the currently staged index directly, proceed with any requested push, and note any skipped unstaged/auto-excluded entries in your final report.${convergenceSuffix}`;
  } else if (summary.effectiveScope === 'SESSION_ONLY' && !summary.needsClarification) {
    footerLine = `- Action guidance: user explicitly requested committing this session's edits only. Do NOT call user.clarify; stage only the session-written changed paths explicitly (never \`git add -A\` or \`git add .\`), leave outside-session and auto-excluded entries untouched, and proceed with commit/push.${convergenceSuffix}`;
  } else if (summary.effectiveScope === 'STAGED_EMPTY' && summary.needsClarification) {
    footerLine = '- Action guidance: user requested staged-only commit, but the staged index is currently empty while unstaged/untracked source edits exist. Call user.clarify promptly to confirm whether to stage and commit the source edits instead or abort; never offer quick buttons that commit sensitive files, build/debug caches, local tool dirs, or bulk generated artifacts.';
  } else if (summary.needsClarification) {
    const sessionOptionHint = matchedSession.length > 0 && !summary.sessionAttribution?.allCommittableInSession
      ? ` Include committing only this session's ${matchedSession.length} changed file(s) if helpful.`
      : '';
    footerLine = `- Action guidance: commit scope is genuinely ambiguous from this snapshot (conflicts, staged/worktree split, or untracked project/curated dirs). Call user.clarify promptly without multi-round git exploration; note auto-excluded categories as skipped by default, and keep clickable options strictly to genuinely viable safe choices (2 options is fine when only one safe scope exists; never pad options or offer a quick button that commits sensitive files, build/debug caches, local tool dirs, or bulk generated artifacts).${sessionOptionHint}`;
  } else if (summary.effectiveScope === 'ALL_SOURCE' || summary.effectiveScope === 'SESSION_ALL') {
    const reason = summary.effectiveScope === 'ALL_SOURCE'
      ? 'user explicitly requested committing all source changes'
      : 'all committable source changes belong to this session';
    footerLine = `- Action guidance: commit scope is clear (${reason}); every non-source untracked category above is auto-excluded by default. Do NOT call user.clarify for the index/worktree split or auto-excluded entries; stage all intended tracked/source paths explicitly (never \`git add -A\` or \`git add .\`), proceed with commit/push, and briefly note skipped auto-excluded categories in your final report.${convergenceSuffix}`;
  } else if (summary.hasAutoExcluded) {
    footerLine = `- Action guidance: commit scope is clear and every non-source untracked category above is auto-excluded by default. Do NOT call user.clarify for auto-excluded entries; stage only the intended tracked/source paths explicitly (never \`git add -A\` or \`git add .\`), proceed with commit/push, and briefly note the skipped untracked categories in your final report.${convergenceSuffix}`;
  } else {
    footerLine = `- Action guidance: commit scope is clear. Stage only the intended tracked/source paths explicitly and proceed without unnecessary clarification.${convergenceSuffix}`;
  }
  const maxFormattedChars = typeof summary.diffStat === 'string' && summary.diffStat.trim()
    ? MAX_FORMATTED_CHARS_WITH_DIFF_STAT
    : MAX_FORMATTED_CHARS;
  const result = [...headerLines];
  const reserved = footerLine ? footerLine.length + 1 : 0;
  let used = result.join('\n').length;
  for (const line of optionalLines) {
    const remaining = maxFormattedChars - reserved - used - 1;
    if (remaining <= 24) break;
    const fitted = line.length <= remaining ? line : `${line.slice(0, remaining - 1)}…`;
    result.push(fitted);
    used += fitted.length + 1;
  }
  if (footerLine) result.push(footerLine);
  return result.join('\n').slice(0, maxFormattedChars);
};

const runReadOnlyGitText = (workspaceRoot, args, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = 64 * 1024 } = {}) => new Promise((resolveText) => {
  const command = process.platform === 'win32' ? 'git.exe' : 'git';
  let child;
  try {
    child = spawn(command, ['--no-optional-locks', ...args], {
      cwd: workspaceRoot,
      env: safeGitEnv(),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    resolveText('');
    return;
  }
  let settled = false;
  let bytes = 0;
  const chunks = [];
  const finish = (text = '') => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolveText(text);
  };
  const timer = setTimeout(() => {
    try { child.kill(); } catch { /* ignore */ }
    finish('');
  }, timeoutMs);
  timer.unref?.();
  child.stdout.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.byteLength;
    if (bytes <= maxBytes) chunks.push(buf);
    else try { child.kill(); } catch { /* ignore */ }
  });
  child.once('error', () => finish(''));
  child.once('close', (code) => {
    if (code !== 0 || bytes > maxBytes) {
      finish('');
      return;
    }
    finish(Buffer.concat(chunks).toString('utf8'));
  });
});

const compactDiffStat = (raw, maxLines = 40) => {
  const lines = String(raw ?? '').split(/\r?\n/u).map((line) => line.trimEnd()).filter(Boolean);
  if (lines.length <= maxLines) return lines.join('\n');
  const summaryLine = lines.at(-1);
  return [...lines.slice(0, maxLines - 2), `  ... (${lines.length - maxLines + 1} more files)`, summaryLine].join('\n');
};

const compactRecentCommits = (raw, maxItems = 5) => String(raw ?? '')
  .split(/\r?\n/u)
  .map((line) => line.trim())
  .filter(Boolean)
  .slice(0, maxItems)
  .map((line) => (line.length > 96 ? `${line.slice(0, 95)}…` : line));

export const collectGitCommitScopeContext = async (
  workspaceRoot,
  { timeoutMs = DEFAULT_TIMEOUT_MS, prompt, sessionWrittenPaths } = {}
) => {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) return '';
  const statusOutput = await runReadOnlyGitText(
    workspaceRoot,
    ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-b', '--untracked-files=normal'],
    { timeoutMs, maxBytes: MAX_OUTPUT_BYTES }
  );
  if (!statusOutput) return '';
  const summary = summarizeGitPorcelainStatus(statusOutput, {
    prompt,
    sessionWrittenPaths
  });
  if (!summary || summary.totalChanged === 0) return '';
  if (summary.hasCommittableCandidate) {
    const extraTimeout = Math.min(timeoutMs, 4000);
    const [diffStatRaw, recentLogRaw] = await Promise.all([
      summary.trackedChanged > 0
        ? runReadOnlyGitText(workspaceRoot, ['-c', 'core.quotepath=false', 'diff', '--stat', 'HEAD'], { timeoutMs: extraTimeout })
        : Promise.resolve(''),
      runReadOnlyGitText(workspaceRoot, ['log', '--oneline', '-n', '5'], { timeoutMs: extraTimeout })
    ]);
    const diffStat = compactDiffStat(diffStatRaw);
    const recentCommits = compactRecentCommits(recentLogRaw);
    if (diffStat) summary.diffStat = diffStat;
    if (recentCommits.length > 0) summary.recentCommits = recentCommits;
  }
  return formatGitCommitScopeSummary(summary);
};

const GIT_PUSH_QUESTION_OR_GUIDE_RE = /(?:[?？]$|(?:如何|怎么|怎样)\s*(?:推送|push)|推送(?:说明|教程|指南|方法|步骤|失败原因|报错原因|了吗)|\bhow\s+(?:to|do\s+i|can\s+i)\s+push\b)/iu;

export const gitPushEvidenceGap = (goal, actions = []) => {
  const instruction = String(goal ?? '').trim();
  if (!instruction) return undefined;
  if (!isGitCommitOrPushRequest(instruction) || !requestsGitPush(instruction)) return undefined;
  if (GIT_PUSH_QUESTION_OR_GUIDE_RE.test(instruction)) return undefined;
  let attemptedFailed = false;
  for (const action of Array.isArray(actions) ? actions : []) {
    if (!action || action.invocationAttempted === false || action.name !== 'shell.execute') continue;
    if (inspectGitDeliveryShellCommand(action.command, action.args) !== 'push') continue;
    if (action.state === 'SUCCEEDED') return undefined;
    if (action.state === 'FAILED') attemptedFailed = true;
  }
  if (attemptedFailed) {
    return {
      status: 'FAIL',
      reasonCode: 'GIT_PUSH_FAILED',
      message: 'Requested git push failed and no subsequent git push succeeded.'
    };
  }
  return {
    status: 'UNCERTAIN',
    reasonCode: 'GIT_PUSH_UNVERIFIED',
    message: 'No successful git push was observed.'
  };
};
