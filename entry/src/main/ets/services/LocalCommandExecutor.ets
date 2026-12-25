import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { encodeUtf8 } from './LocalFileIO';
import { LocalWorkspace, workspaceParts } from './LocalWorkspace';
import { PackageChecks, readPackageChecks } from './LocalPackageChecks';
import {
  checkProjectJavaScript,
  isJavaScriptCheckUnsupportedDiagnostic,
  isSupportedJavaScriptPath
} from './LocalJavaScriptCheck';
import { WorkspaceEntry } from '../models/CodexTypes';

export interface LocalCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface ProjectCommand {
  command: string;
  args: string[];
}

interface ParsedLsOptions {
  longFormat: boolean;
  showAll: boolean;
  recursive: boolean;
  paths: string[];
  error: string;
}

interface ParsedFindOptions {
  roots: string[];
  namePattern: string;
  nameCaseInsensitive: boolean;
  typeFilter: string;
  maxDepth: number;
  error: string;
}

interface ParsedGrepOptions {
  ignoreCase: boolean;
  lineNumber: boolean;
  filesOnly: boolean;
  countOnly: boolean;
  invertMatch: boolean;
  fixedStrings: boolean;
  wordMatch: boolean;
  maxCount: number;
  pattern: string;
  paths: string[];
  error: string;
}

interface ParsedHeadTailOptions {
  count: number;
  paths: string[];
  error: string;
}

interface ParsedWcOptions {
  lines: boolean;
  words: boolean;
  bytes: boolean;
  paths: string[];
  error: string;
}

interface ParsedSedOptions {
  startLine: number;
  endLine: number;
  paths: string[];
  error: string;
}

interface ParsedSortOptions {
  reverse: boolean;
  unique: boolean;
  ignoreCase: boolean;
  numeric: boolean;
  paths: string[];
  error: string;
}

interface ParsedUniqOptions {
  count: boolean;
  ignoreCase: boolean;
  path: string;
  error: string;
}

interface ParsedDiffOptions {
  brief: boolean;
  ignoreCase: boolean;
  left: string;
  right: string;
  error: string;
}

interface ParsedTreeOptions {
  maxDepth: number;
  root: string;
  error: string;
}

interface ParsedMultiFileArgs {
  flags: string[];
  paths: string[];
  error: string;
}

interface GitRemoteEntry {
  name: string;
  url: string;
}

interface SimpleDiffResult {
  equal: boolean;
  output: string;
}

const OUTPUT_LIMIT: number = 49152;
const MAX_ARGS: number = 32;
const MAX_HEAD_TAIL_LINES: number = 2000;

const HOST_ONLY_COMMANDS: string[] = [
  'node', 'npx', 'pnpm', 'yarn', 'hvigorw', 'ohpm', 'hdc', 'python', 'python3', 'pip', 'pip3',
  'cargo', 'rustc', 'go', 'java', 'javac', 'gradle', 'mvn', 'gcc', 'g++', 'clang', 'make', 'cmake',
  'sh', 'bash', 'zsh', 'dash', 'ash', 'cmd', 'powershell', 'pwsh', 'curl', 'wget', 'ssh', 'scp', 'docker'
];

export const LOCAL_COMMAND_HELP: string =
  'pwd, ls [-laR] [path...], tree [-L N] [path], find [path] [-name glob] [-type f|d] [-maxdepth N], ' +
  'grep/rg [-inrlcvwF] [-m N] pattern [path...], cat [-n] file..., head/tail [-n N] file..., ' +
  'wc [-lwc] file..., stat path..., diff [-uq] file1 file2, sed -n start[,end]p file..., ' +
  'sort [-rufn] file..., uniq [-ci] file, echo text..., mkdir [-p] dir..., touch file..., ' +
  'cp [-f] src dst, mv src dst, rm [-f] file..., check-json file..., check-js <.js|.cjs|.mjs>..., ' +
  'git <status|branch|remote|rev-parse|config|hash-object>, npm test (root /package.json check scripts only)';

// The manual input accepts quoted arguments. Expansion, escapes, redirection
// and command separators have no interpretation here.
export function parseProjectCommand(line: string): ProjectCommand {
  if (!line.trim() || line.length > 8192 || /[\u0000-\u001F\u007F]/.test(line)) {
    throw new Error('请输入一行项目命令');
  }
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote = '';
  for (const c of line) {
    if (quote) {
      if (c === quote) { quote = ''; }
      else { word += c; }
    } else if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === ' ') {
      if (inWord) { words.push(word); word = ''; inWord = false; }
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote) { throw new Error('请补全参数的引号'); }
  if (inWord) { words.push(word); }
  const command = words[0];
  const args = words.slice(1);
  const error = validateProjectCommand(command, args);
  if (error) { throw new Error(error); }
  return { command: command, args: args };
}

function normalizeCommandPath(argument: string): string {
  if (!argument || argument.startsWith('-') || argument.startsWith('~') ||
    /[;|&<>:$`\u0000-\u001F\u007F]/.test(argument)) {
    throw new Error('请输入项目路径，命令参数不支持 shell 表达式');
  }
  const relative = argument.startsWith('./') ? argument.substring(2) : argument;
  const path = argument === '.' || relative === '' ? '/' : argument.startsWith('/') ? argument : '/' + relative;
  workspaceParts(path);
  return path;
}

function parsePositiveInt(value: string, max: number): number {
  if (!/^[1-9]\d*$/.test(value)) { return 0; }
  const count = Number(value);
  return Number.isSafeInteger(count) && count <= max ? count : 0;
}

function parseNonNegativeInt(value: string, max: number): number {
  if (!/^\d+$/.test(value)) { return -1; }
  const count = Number(value);
  return Number.isSafeInteger(count) && count <= max ? count : -1;
}

function parseLsArgs(args: string[]): ParsedLsOptions {
  const result: ParsedLsOptions = { longFormat: false, showAll: false, recursive: false, paths: [], error: '' };
  let afterDashDash = false;
  for (const arg of args) {
    if (!afterDashDash && arg === '--') { afterDashDash = true; continue; }
    if (!afterDashDash && arg.startsWith('-') && arg.length > 1) {
      for (let i = 1; i < arg.length; i++) {
        const ch = arg[i];
        if (ch === 'l') { result.longFormat = true; }
        else if (ch === 'a' || ch === 'A') { result.showAll = true; }
        else if (ch === 'R') { result.recursive = true; }
        else if (ch === '1' || ch === 'h' || ch === 'F' || ch === 't' || ch === 'r') { /* accepted */ }
        else { result.error = 'ls 不支持选项：-' + ch; return result; }
      }
      continue;
    }
    try {
      result.paths.push(normalizeCommandPath(arg));
    } catch (err) {
      result.error = (err as Error).message;
      return result;
    }
  }
  if (!result.paths.length) { result.paths.push('/'); }
  return result;
}

function parseTreeArgs(args: string[]): ParsedTreeOptions {
  const result: ParsedTreeOptions = { maxDepth: 4, root: '/', error: '' };
  let sawRoot = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-L') {
      if (i + 1 >= args.length) { result.error = '用法：tree [-L 深度(1-16)] [项目目录]'; return result; }
      const depth = parsePositiveInt(args[++i], 16);
      if (!depth) { result.error = 'tree -L 需要 1-16 的整数深度'; return result; }
      result.maxDepth = depth;
    } else if (arg.startsWith('-L') && arg.length > 2) {
      const depth = parsePositiveInt(arg.substring(2), 16);
      if (!depth) { result.error = 'tree -L 需要 1-16 的整数深度'; return result; }
      result.maxDepth = depth;
    } else if (arg.startsWith('-')) {
      result.error = 'tree 不支持选项：' + arg;
      return result;
    } else if (!sawRoot) {
      try {
        result.root = normalizeCommandPath(arg);
        sawRoot = true;
      } catch (err) {
        result.error = (err as Error).message;
        return result;
      }
    } else {
      result.error = '用法：tree [-L 深度(1-16)] [项目目录]';
      return result;
    }
  }
  return result;
}

function parseFindArgs(args: string[]): ParsedFindOptions {
  const result: ParsedFindOptions = {
    roots: [], namePattern: '', nameCaseInsensitive: false, typeFilter: '', maxDepth: 16, error: ''
  };
  let inOptions = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-name' || arg === '-iname') {
      inOptions = true;
      if (i + 1 >= args.length || !args[i + 1]) { result.error = '用法：find [目录] [-name 模式] [-type f|d] [-maxdepth N]'; return result; }
      result.namePattern = args[++i];
      result.nameCaseInsensitive = arg === '-iname';
    } else if (arg === '-type') {
      inOptions = true;
      if (i + 1 >= args.length || (args[i + 1] !== 'f' && args[i + 1] !== 'd')) {
        result.error = 'find -type 仅支持 f 或 d';
        return result;
      }
      result.typeFilter = args[++i];
    } else if (arg === '-maxdepth') {
      inOptions = true;
      if (i + 1 >= args.length) { result.error = 'find -maxdepth 需要非负整数'; return result; }
      const depth = parseNonNegativeInt(args[++i], 16);
      if (depth < 0) { result.error = 'find -maxdepth 需要 0-16 的整数'; return result; }
      result.maxDepth = depth;
    } else if (arg.startsWith('-')) {
      result.error = 'find 不支持选项：' + arg;
      return result;
    } else if (!inOptions) {
      try {
        result.roots.push(normalizeCommandPath(arg));
      } catch (err) {
        result.error = (err as Error).message;
        return result;
      }
    } else {
      result.error = 'find 路径参数应放在选项之前';
      return result;
    }
  }
  if (!result.roots.length) { result.roots.push('/'); }
  return result;
}

function parseGrepArgs(args: string[]): ParsedGrepOptions {
  const result: ParsedGrepOptions = {
    ignoreCase: false, lineNumber: true, filesOnly: false, countOnly: false,
    invertMatch: false, fixedStrings: false, wordMatch: false, maxCount: 200,
    pattern: '', paths: [], error: ''
  };
  let afterDashDash = false;
  let patternSet = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!afterDashDash && arg === '--') { afterDashDash = true; continue; }
    if (!afterDashDash && arg === '-e') {
      if (i + 1 >= args.length) { result.error = 'grep -e 需要搜索模式'; return result; }
      result.pattern = args[++i];
      patternSet = true;
      continue;
    }
    if (!afterDashDash && arg === '-m') {
      if (i + 1 >= args.length) { result.error = 'grep -m 需要正整数上限'; return result; }
      const max = parsePositiveInt(args[++i], 1000);
      if (!max) { result.error = 'grep -m 需要 1-1000 的整数'; return result; }
      result.maxCount = max;
      continue;
    }
    if (!afterDashDash && arg.startsWith('-') && arg.length > 1) {
      if (arg === '--ignore-case') { result.ignoreCase = true; continue; }
      if (arg === '--line-number') { result.lineNumber = true; continue; }
      if (arg === '--files-with-matches') { result.filesOnly = true; continue; }
      if (arg === '--count') { result.countOnly = true; continue; }
      if (arg === '--invert-match') { result.invertMatch = true; continue; }
      if (arg === '--fixed-strings') { result.fixedStrings = true; continue; }
      if (arg === '--word-regexp') { result.wordMatch = true; continue; }
      for (let j = 1; j < arg.length; j++) {
        const ch = arg[j];
        if (ch === 'i') { result.ignoreCase = true; }
        else if (ch === 'n') { result.lineNumber = true; }
        else if (ch === 'l') { result.filesOnly = true; }
        else if (ch === 'c') { result.countOnly = true; }
        else if (ch === 'v') { result.invertMatch = true; }
        else if (ch === 'F') { result.fixedStrings = true; }
        else if (ch === 'w') { result.wordMatch = true; }
        else if (ch === 'r' || ch === 'R' || ch === 'E' || ch === 'H' || ch === 'h' || ch === 's') { /* accepted */ }
        else { result.error = 'grep 不支持选项：-' + ch; return result; }
      }
      continue;
    }
    if (!patternSet) {
      result.pattern = arg;
      patternSet = true;
    } else {
      try {
        result.paths.push(normalizeCommandPath(arg));
      } catch (err) {
        result.error = (err as Error).message;
        return result;
      }
    }
  }
  if (!patternSet || !result.pattern.trim() || result.pattern.length > 512) {
    result.error = '请输入有效的搜索关键词';
    return result;
  }
  if (!result.paths.length) { result.paths.push('/'); }
  return result;
}

function parseHeadTailArgs(command: string, args: string[]): ParsedHeadTailOptions {
  const result: ParsedHeadTailOptions = { count: 20, paths: [], error: '' };
  let afterDashDash = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!afterDashDash && arg === '--') { afterDashDash = true; continue; }
    if (!afterDashDash && arg === '-n') {
      if (i + 1 >= args.length) {
        result.error = '用法：' + command + ' [-n 行数(1-' + MAX_HEAD_TAIL_LINES + ')] 项目文件...';
        return result;
      }
      const count = parsePositiveInt(args[++i], MAX_HEAD_TAIL_LINES);
      if (!count) {
        result.error = '用法：' + command + ' [-n 行数(1-' + MAX_HEAD_TAIL_LINES + ')] 项目文件...';
        return result;
      }
      result.count = count;
      continue;
    }
    if (!afterDashDash && arg.startsWith('-n') && arg.length > 2) {
      const count = parsePositiveInt(arg.substring(2), MAX_HEAD_TAIL_LINES);
      if (!count) {
        result.error = '用法：' + command + ' [-n 行数(1-' + MAX_HEAD_TAIL_LINES + ')] 项目文件...';
        return result;
      }
      result.count = count;
      continue;
    }
    if (!afterDashDash && /^-\d+$/.test(arg)) {
      const count = parsePositiveInt(arg.substring(1), MAX_HEAD_TAIL_LINES);
      if (!count) {
        result.error = '用法：' + command + ' [-n 行数(1-' + MAX_HEAD_TAIL_LINES + ')] 项目文件...';
        return result;
      }
      result.count = count;
      continue;
    }
    if (!afterDashDash && arg.startsWith('-')) {
      result.error = command + ' 不支持选项：' + arg;
      return result;
    }
    try {
      const normalized = normalizeCommandPath(arg);
      if (normalized === '/') { result.error = '请指定项目文件'; return result; }
      result.paths.push(normalized);
    } catch (err) {
      result.error = (err as Error).message;
      return result;
    }
  }
  if (!result.paths.length) {
    result.error = '用法：' + command + ' [-n 行数(1-' + MAX_HEAD_TAIL_LINES + ')] 项目文件...';
  }
  return result;
}

function parseWcArgs(args: string[]): ParsedWcOptions {
  const result: ParsedWcOptions = { lines: false, words: false, bytes: false, paths: [], error: '' };
  let sawFlag = false;
  for (const arg of args) {
    if (arg.startsWith('-') && arg.length > 1) {
      for (let i = 1; i < arg.length; i++) {
        const ch = arg[i];
        if (ch === 'l') { result.lines = true; sawFlag = true; }
        else if (ch === 'w') { result.words = true; sawFlag = true; }
        else if (ch === 'c' || ch === 'm') { result.bytes = true; sawFlag = true; }
        else { result.error = '用法：wc [-l|-w|-c] 项目文件...'; return result; }
      }
      continue;
    }
    try {
      const normalized = normalizeCommandPath(arg);
      if (normalized === '/') { result.error = '请指定项目文件'; return result; }
      result.paths.push(normalized);
    } catch (err) {
      result.error = (err as Error).message;
      return result;
    }
  }
  if (!sawFlag) { result.lines = true; result.words = true; result.bytes = true; }
  if (!result.paths.length) { result.error = '用法：wc [-l|-w|-c] 项目文件...'; }
  return result;
}

function parseSedArgs(args: string[]): ParsedSedOptions {
  const result: ParsedSedOptions = { startLine: 1, endLine: 1, paths: [], error: '' };
  let expr = '';
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-n') { continue; }
    if (arg === '-e') {
      if (i + 1 >= args.length) { result.error = '用法：sed -n 起始行[,结束行]p 项目文件'; return result; }
      expr = args[++i];
      continue;
    }
    if (arg.startsWith('-')) { result.error = 'sed 不支持选项：' + arg; return result; }
    if (!expr) { expr = arg; continue; }
    try {
      const normalized = normalizeCommandPath(arg);
      if (normalized === '/') { result.error = '请指定项目文件'; return result; }
      result.paths.push(normalized);
    } catch (err) {
      result.error = (err as Error).message;
      return result;
    }
  }
  const rangeMatch = /^(\d+)(?:,(\d+|\$))?p$/.exec(expr.trim());
  if (!rangeMatch || !result.paths.length) {
    result.error = '用法：sed -n 起始行[,结束行]p 项目文件（例如 sed -n 1,50p /file）';
    return result;
  }
  const start = parsePositiveInt(rangeMatch[1], 1000000);
  if (!start) { result.error = 'sed 行号必须是正整数'; return result; }
  let end = start;
  if (rangeMatch[2] === '$') {
    end = 1000000;
  } else if (rangeMatch[2]) {
    end = parsePositiveInt(rangeMatch[2], 1000000);
    if (!end || end < start) { result.error = 'sed 结束行不能小于起始行'; return result; }
  }
  result.startLine = start;
  result.endLine = end;
  return result;
}

function parseSortArgs(args: string[]): ParsedSortOptions {
  const result: ParsedSortOptions = { reverse: false, unique: false, ignoreCase: false, numeric: false, paths: [], error: '' };
  for (const arg of args) {
    if (arg.startsWith('-') && arg.length > 1) {
      for (let i = 1; i < arg.length; i++) {
        const ch = arg[i];
        if (ch === 'r') { result.reverse = true; }
        else if (ch === 'u') { result.unique = true; }
        else if (ch === 'f') { result.ignoreCase = true; }
        else if (ch === 'n') { result.numeric = true; }
        else { result.error = 'sort 不支持选项：-' + ch; return result; }
      }
      continue;
    }
    try {
      const normalized = normalizeCommandPath(arg);
      if (normalized === '/') { result.error = '请指定项目文件'; return result; }
      result.paths.push(normalized);
    } catch (err) {
      result.error = (err as Error).message;
      return result;
    }
  }
  if (!result.paths.length) { result.error = '用法：sort [-r|-u|-f|-n] 项目文件...'; }
  return result;
}

function parseUniqArgs(args: string[]): ParsedUniqOptions {
  const result: ParsedUniqOptions = { count: false, ignoreCase: false, path: '', error: '' };
  for (const arg of args) {
    if (arg.startsWith('-') && arg.length > 1) {
      for (let i = 1; i < arg.length; i++) {
        const ch = arg[i];
        if (ch === 'c') { result.count = true; }
        else if (ch === 'i') { result.ignoreCase = true; }
        else { result.error = 'uniq 不支持选项：-' + ch; return result; }
      }
      continue;
    }
    if (result.path) { result.error = '用法：uniq [-c|-i] 项目文件'; return result; }
    try {
      const normalized = normalizeCommandPath(arg);
      if (normalized === '/') { result.error = '请指定项目文件'; return result; }
      result.path = normalized;
    } catch (err) {
      result.error = (err as Error).message;
      return result;
    }
  }
  if (!result.path) { result.error = '用法：uniq [-c|-i] 项目文件'; }
  return result;
}

function parseDiffArgs(args: string[]): ParsedDiffOptions {
  const result: ParsedDiffOptions = { brief: false, ignoreCase: false, left: '', right: '', error: '' };
  const paths: string[] = [];
  for (const arg of args) {
    if (arg.startsWith('-') && arg.length > 1) {
      for (let i = 1; i < arg.length; i++) {
        const ch = arg[i];
        if (ch === 'q') { result.brief = true; }
        else if (ch === 'i') { result.ignoreCase = true; }
        else if (ch === 'u' || ch === 'U') { /* default unified */ }
        else { result.error = 'diff 不支持选项：-' + ch; return result; }
      }
      continue;
    }
    try {
      const normalized = normalizeCommandPath(arg);
      if (normalized === '/') { result.error = '请指定项目文件'; return result; }
      paths.push(normalized);
    } catch (err) {
      result.error = (err as Error).message;
      return result;
    }
  }
  if (paths.length !== 2) { result.error = '用法：diff [-u|-q|-i] 文件1 文件2'; return result; }
  result.left = paths[0];
  result.right = paths[1];
  return result;
}

function parseMultiFileArgs(command: string, args: string[], allowedFlags: string[], allowRoot: boolean = false):
  ParsedMultiFileArgs {
  const flags: string[] = [];
  const paths: string[] = [];
  let afterDashDash = false;
  for (const arg of args) {
    if (!afterDashDash && arg === '--') { afterDashDash = true; continue; }
    if (!afterDashDash && arg.startsWith('-') && arg.length > 1) {
      for (let i = 1; i < arg.length; i++) {
        const ch = arg[i];
        if (!allowedFlags.includes(ch)) {
          return { flags: [], paths: [], error: command + ' 不支持选项：-' + ch };
        }
        if (!flags.includes(ch)) { flags.push(ch); }
      }
      continue;
    }
    try {
      const normalized = normalizeCommandPath(arg);
      if (normalized === '/' && !allowRoot) {
        return { flags: [], paths: [], error: '请指定项目文件' };
      }
      paths.push(normalized);
    } catch (err) {
      return { flags: [], paths: [], error: (err as Error).message };
    }
  }
  if (!paths.length) {
    return { flags: [], paths: [], error: '用法：' + command + ' 项目路径...' };
  }
  return { flags: flags, paths: paths, error: '' };
}

function validateGitArgs(args: string[]): string {
  if (!args.length) { return '用法：git <status|branch|remote|rev-parse|config|hash-object>'; }
  const sub = args[0];
  if (sub === 'hash-object') {
    if (args.length < 2) { return '用法：git hash-object 项目文件...'; }
    for (let i = 1; i < args.length; i++) {
      try {
        const path = normalizeCommandPath(args[i]);
        if (path === '/') { return '请指定项目文件'; }
      } catch (err) {
        return (err as Error).message;
      }
    }
    return '';
  }
  if (sub === 'status') {
    for (let i = 1; i < args.length; i++) {
      if (!['-s', '--short', '-b', '--branch', '--porcelain'].includes(args[i])) {
        return 'git status 仅支持 -s / -b / --porcelain';
      }
    }
    return '';
  }
  if (sub === 'branch') {
    for (let i = 1; i < args.length; i++) {
      if (!['-a', '-l', '--list', '--show-current'].includes(args[i])) {
        return 'git branch 仅支持只读查看（-a / -l / --show-current）';
      }
    }
    return '';
  }
  if (sub === 'remote') {
    if (args.length === 1 || (args.length === 2 && (args[1] === '-v' || args[1] === '--verbose'))) { return ''; }
    if (args.length === 3 && args[1] === 'get-url' && !args[2].startsWith('-')) { return ''; }
    return '用法：git remote [-v] 或 git remote get-url origin';
  }
  if (sub === 'rev-parse') {
    if (args.length === 2 && (args[1] === '--show-toplevel' || args[1] === '--is-inside-work-tree' || args[1] === 'HEAD')) { return ''; }
    if (args.length === 3 && (args[1] === '--abbrev-ref' || args[1] === '--short') && args[2] === 'HEAD') { return ''; }
    return '用法：git rev-parse HEAD | --short HEAD | --abbrev-ref HEAD | --show-toplevel';
  }
  if (sub === 'config') {
    if (args.length === 2 && (args[1] === '-l' || args[1] === '--list')) { return ''; }
    if (args.length === 3 && args[1] === '--get' && !args[2].startsWith('-')) { return ''; }
    return '用法：git config --list 或 git config --get remote.origin.url';
  }
  return '当前未连接本机命令桥，鸿蒙内置沙箱仅支持只读 git 元数据命令（status / branch / remote / rev-parse / config / hash-object）；远端对比、拉取或提交推送请调用 sync_repo 工具（mode: "status" | "pull" | "push"），或连接本机命令桥执行完整宿主 git 命令。';
}

export function projectCommandPath(args: string[], command: string = ''): string {
  if (command === 'npm') { return '/package.json'; }
  if (command === 'pwd' || command === 'echo') { return '/'; }
  if (command === 'ls') {
    const parsed = parseLsArgs(args);
    return parsed.paths.length ? parsed.paths[0] : '/';
  }
  if (command === 'tree') {
    const parsed = parseTreeArgs(args);
    return parsed.root;
  }
  if (command === 'find') {
    const parsed = parseFindArgs(args);
    return parsed.roots.length ? parsed.roots[0] : '/';
  }
  if (command === 'grep' || command === 'rg') {
    const parsed = parseGrepArgs(args);
    return parsed.paths.length ? parsed.paths[0] : '/';
  }
  if (command === 'head' || command === 'tail') {
    const parsed = parseHeadTailArgs(command, args);
    return parsed.paths.length ? parsed.paths[0] : '/';
  }
  if (command === 'wc') {
    const parsed = parseWcArgs(args);
    return parsed.paths.length ? parsed.paths[0] : '/';
  }
  if (command === 'sed') {
    const parsed = parseSedArgs(args);
    return parsed.paths.length ? parsed.paths[0] : '/';
  }
  if (command === 'sort') {
    const parsed = parseSortArgs(args);
    return parsed.paths.length ? parsed.paths[0] : '/';
  }
  if (command === 'uniq') {
    const parsed = parseUniqArgs(args);
    return parsed.path || '/';
  }
  if (command === 'diff') {
    const parsed = parseDiffArgs(args);
    return parsed.left || '/';
  }
  if (command === 'git') {
    if (args.length >= 2 && args[0] === 'hash-object') {
      return normalizeCommandPath(args[1]);
    }
    return '/';
  }
  for (let i = args.length - 1; i >= 0; i--) {
    if (!args[i].startsWith('-')) {
      return normalizeCommandPath(args[i]);
    }
  }
  return '/';
}

export function validateProjectCommand(command: string, args: string[]): string {
  if (!command || typeof command !== 'string' || /[\u0000-\u001F\u007F;|&<>:$`]/.test(command)) {
    return '请输入有效的命令名称';
  }
  if (!Array.isArray(args) || args.length > MAX_ARGS ||
    args.some((arg: string) => typeof arg !== 'string' || /[\u0000-\u001F\u007F]/.test(arg))) {
    return '命令参数应为独立的字符串数组（最多 ' + MAX_ARGS + ' 个参数，不含控制字符）';
  }
  switch (command) {
    case 'pwd':
      return args.length === 0 || (args.length === 1 && (args[0] === '-P' || args[0] === '-L')) ? '' : '用法：pwd';
    case 'echo':
      return '';
    case 'npm':
      return args.length === 1 && args[0] === 'test' ? '' :
        '鸿蒙本机沙箱不含 Node/npm 外部运行时，仅内置支持 npm test（执行 package.json 中的语法/哈希检查脚本）。';
    case 'ls':
      return parseLsArgs(args).error;
    case 'tree':
      return parseTreeArgs(args).error;
    case 'find':
      return parseFindArgs(args).error;
    case 'grep':
    case 'rg':
      return parseGrepArgs(args).error;
    case 'cat':
      return parseMultiFileArgs('cat', args, ['n', 'A', 'b']).error;
    case 'head':
    case 'tail':
      return parseHeadTailArgs(command, args).error;
    case 'wc':
      return parseWcArgs(args).error;
    case 'stat':
      return parseMultiFileArgs('stat', args, [], true).error;
    case 'diff':
      return parseDiffArgs(args).error;
    case 'sed':
      return parseSedArgs(args).error;
    case 'sort':
      return parseSortArgs(args).error;
    case 'uniq':
      return parseUniqArgs(args).error;
    case 'mkdir':
      return parseMultiFileArgs('mkdir', args, ['p'], false).error;
    case 'touch':
      return parseMultiFileArgs('touch', args, [], false).error;
    case 'rm':
      return parseMultiFileArgs('rm', args, ['f'], false).error;
    case 'cp': {
      const parsed = parseMultiFileArgs('cp', args, ['f', 'r', 'R'], false);
      if (parsed.error) { return parsed.error; }
      return parsed.paths.length === 2 ? '' : '用法：cp [-f] 源文件 目标文件';
    }
    case 'mv': {
      const parsed = parseMultiFileArgs('mv', args, ['f'], false);
      if (parsed.error) { return parsed.error; }
      return parsed.paths.length === 2 ? '' : '用法：mv 源文件 目标文件';
    }
    case 'check-json':
    case 'check-js':
      return parseMultiFileArgs(command, args, [], false).error;
    case 'git':
      return validateGitArgs(args);
    default:
      if (HOST_ONLY_COMMANDS.includes(command)) {
        return '鸿蒙本机沙箱不支持直接运行外部宿主程序「' + command + '」（无系统 shell）。' +
          '如需编译或运行宿主工具链，请在设置中切换至 App Server 远端模式；当前可用本机内置命令：' + LOCAL_COMMAND_HELP;
      }
      return '鸿蒙本机内置命令不支持「' + command + '」。可用内置命令：' + LOCAL_COMMAND_HELP;
  }
}

function commandResult(exitCode: number, output: string, truncated: boolean = false): LocalCommandResult {
  const bytes = encodeUtf8(output);
  if (bytes.length > OUTPUT_LIMIT) {
    let end = OUTPUT_LIMIT;
    while ((bytes[end] & 0xC0) === 0x80) { end--; }
    output = util.TextDecoder.create('utf-8', { ignoreBOM: true }).decodeToString(bytes.subarray(0, end));
    truncated = true;
  }
  return { exitCode: exitCode, stdout: exitCode === 0 ? output : '', stderr: exitCode === 0 ? '' : output,
    truncated: truncated };
}

function globToRegExp(glob: string, caseInsensitive: boolean): RegExp {
  let escaped = '^';
  for (const ch of glob) {
    if (ch === '*') { escaped += '.*'; }
    else if (ch === '?') { escaped += '.'; }
    else if (/[.+^${}()|[\]\\]/.test(ch)) { escaped += '\\' + ch; }
    else { escaped += ch; }
  }
  escaped += '$';
  return new RegExp(escaped, caseInsensitive ? 'i' : '');
}

function pathDepth(root: string, path: string): number {
  const rootTrim = root === '/' ? '' : root.replace(/\/+$/, '');
  const rel = rootTrim && path.startsWith(rootTrim + '/') ? path.substring(rootTrim.length + 1) :
    path.replace(/^\/+/, '');
  if (!rel) { return 0; }
  return rel.split('/').length;
}

async function listRecursive(workspace: LocalWorkspace, dirPath: string, showAll: boolean, longFormat: boolean,
  lines: string[], limit: number): Promise<boolean> {
  if (lines.length >= limit) { return true; }
  const entries = await workspace.list(dirPath);
  const visible = entries.filter((e: WorkspaceEntry) => showAll || !e.fileName.startsWith('.'));
  lines.push(dirPath + ':');
  for (const entry of visible) {
    if (lines.length >= limit) { return true; }
    lines.push((longFormat ? (entry.isDirectory ? 'drwxr-xr-x  ' : '-rw-r--r--  ') : '') +
      entry.fileName + (entry.isDirectory ? '/' : ''));
  }
  lines.push('');
  for (const entry of visible) {
    if (entry.isDirectory) {
      const truncated = await listRecursive(workspace, entry.path, showAll, longFormat, lines, limit);
      if (truncated) { return true; }
    }
  }
  return false;
}

async function buildTree(workspace: LocalWorkspace, dirPath: string, prefix: string, depth: number, maxDepth: number,
  lines: string[], limit: number): Promise<boolean> {
  if (depth >= maxDepth || lines.length >= limit) { return lines.length >= limit; }
  const entries = await workspace.list(dirPath);
  const visible = entries.filter((e: WorkspaceEntry) => !e.fileName.startsWith('.'));
  for (let i = 0; i < visible.length; i++) {
    if (lines.length >= limit) { return true; }
    const entry = visible[i];
    const isLast = i === visible.length - 1;
    const branch = isLast ? '└── ' : '├── ';
    lines.push(prefix + branch + entry.fileName + (entry.isDirectory ? '/' : ''));
    if (entry.isDirectory && depth + 1 < maxDepth) {
      const nextPrefix = prefix + (isLast ? '    ' : '│   ');
      const truncated = await buildTree(workspace, entry.path, nextPrefix, depth + 1, maxDepth, lines, limit);
      if (truncated) { return true; }
    }
  }
  return false;
}

async function collectFindEntries(workspace: LocalWorkspace, dirPath: string, root: string, options: ParsedFindOptions,
  results: string[], limit: number): Promise<boolean> {
  if (results.length >= limit) { return true; }
  const depth = pathDepth(root, dirPath);
  if (depth >= options.maxDepth) { return false; }
  const entries = await workspace.list(dirPath);
  const matcher = options.namePattern ? globToRegExp(options.namePattern, options.nameCaseInsensitive) : undefined;
  for (const entry of entries) {
    if (results.length >= limit) { return true; }
    const typeOk = !options.typeFilter ||
      (options.typeFilter === 'f' && entry.isFile) ||
      (options.typeFilter === 'd' && entry.isDirectory);
    const nameOk = !matcher || matcher.test(entry.fileName);
    if (typeOk && nameOk) {
      results.push(entry.path + (entry.isDirectory ? '/' : ''));
    }
    if (entry.isDirectory && depth + 1 < options.maxDepth) {
      const truncated = await collectFindEntries(workspace, entry.path, root, options, results, limit);
      if (truncated) { return true; }
    }
  }
  return false;
}

function buildLineMatcher(options: ParsedGrepOptions): (line: string) => boolean {
  if (options.fixedStrings) {
    const needle = options.ignoreCase ? options.pattern.toLowerCase() : options.pattern;
    return (line: string): boolean => {
      const hay = options.ignoreCase ? line.toLowerCase() : line;
      return hay.includes(needle);
    };
  }
  let source = options.pattern;
  if (options.wordMatch) { source = '\\b(?:' + source + ')\\b'; }
  try {
    const re = new RegExp(source, options.ignoreCase ? 'i' : '');
    return (line: string): boolean => re.test(line);
  } catch (_) {
    const needle = options.ignoreCase ? options.pattern.toLowerCase() : options.pattern;
    return (line: string): boolean => {
      const hay = options.ignoreCase ? line.toLowerCase() : line;
      return hay.includes(needle);
    };
  }
}

async function readGitMetaFile(workspace: LocalWorkspace, name: string): Promise<string> {
  try {
    if (typeof workspace.readWorkspaceGitMetadata === 'function') {
      const text = await workspace.readWorkspaceGitMetadata(name);
      if (text !== undefined) { return text; }
    }
  } catch (_) {}
  try {
    if (typeof workspace.readSourceGitFile === 'function') {
      const text = await workspace.readSourceGitFile(name);
      if (text !== undefined) { return text; }
    }
  } catch (_) {}
  // Worktree fallback: when /.git is a pointer file (`gitdir: <path>`), resolve commondir/packed-refs within workspace.
  try {
    const dotGit = (await workspace.read('/.git')).trim();
    const gitDirMatch = /^gitdir:\s*(.+)$/i.exec(dotGit);
    if (gitDirMatch) {
      let gitDir = gitDirMatch[1].trim().split('\\').join('/');
      if (!gitDir.startsWith('/')) {
        gitDir = '/' + gitDir.replace(/^\.\//, '');
      }
      gitDir = gitDir.replace(/\/+$/, '');
      try {
        return await workspace.read(gitDir + '/' + name);
      } catch (_) {
        const commondir = (await workspace.read(gitDir + '/commondir')).trim().split('\\').join('/');
        if (commondir) {
          const baseParts = gitDir.split('/').filter((s: string) => s.length > 0);
          const relParts = commondir.split('/').filter((s: string) => s.length > 0);
          for (let i = 0; i < relParts.length; i += 1) {
            if (relParts[i] === '..') {
              baseParts.pop();
            } else if (relParts[i] !== '.') {
              baseParts.push(relParts[i]);
            }
          }
          const commonPath = '/' + baseParts.join('/');
          return await workspace.read(commonPath + '/' + name);
        }
      }
    }
  } catch (_) {}
  return '';
}

async function resolveGitPackedRef(workspace: LocalWorkspace, refName: string): Promise<string> {
  const packed = await readGitMetaFile(workspace, 'packed-refs');
  if (!packed) {
    return '';
  }
  const lines = packed.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('^')) {
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length >= 2 && parts[1] === refName) {
      return parts[0];
    }
  }
  return '';
}

function parseBranchFromHead(headText: string): string {
  const trimmed = headText.trim();
  const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(trimmed);
  if (refMatch) { return refMatch[1].trim(); }
  return trimmed ? trimmed.substring(0, 12) : '';
}

function parseRemotesFromConfig(configText: string): GitRemoteEntry[] {
  const remotes: GitRemoteEntry[] = [];
  let currentRemote = '';
  for (const raw of configText.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[remote\s+"([^"]+)"\]$/.exec(line);
    if (section) { currentRemote = section[1]; continue; }
    if (line.startsWith('[')) { currentRemote = ''; continue; }
    if (currentRemote && /^url\s*=/i.test(line)) {
      const url = line.substring(line.indexOf('=') + 1).trim();
      if (url) { remotes.push({ name: currentRemote, url: url }); }
    }
  }
  return remotes;
}

function computeSimpleDiff(leftPath: string, rightPath: string, leftText: string, rightText: string,
  ignoreCase: boolean, brief: boolean): SimpleDiffResult {
  const norm = (s: string): string => ignoreCase ? s.toLowerCase() : s;
  if (norm(leftText) === norm(rightText)) {
    return { equal: true, output: '' };
  }
  if (brief) {
    return { equal: false, output: 'Files ' + leftPath + ' and ' + rightPath + ' differ\n' };
  }
  const a = leftText.split('\n');
  const b = rightText.split('\n');
  const out: string[] = ['--- ' + leftPath, '+++ ' + rightPath];
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const hasA = i < a.length;
    const hasB = i < b.length;
    if (hasA && hasB && norm(a[i]) === norm(b[i])) { continue; }
    out.push('@@ -' + (i + 1) + ' +' + (i + 1) + ' @@');
    if (hasA) { out.push('-' + a[i]); }
    if (hasB) { out.push('+' + b[i]); }
  }
  return { equal: false, output: out.join('\n') + '\n' };
}

// Project commands are native application tools. No command line, child-process
// entry point, physical path or executable is ever resolved from model input.
export async function runProjectCommand(workspace: LocalWorkspace, command: string, args: string[], approvedPlan?: PackageChecks):
  Promise<LocalCommandResult> {
  const error = validateProjectCommand(command, args);
  if (error) { return commandResult(2, error); }
  if (command === 'pwd') { return commandResult(0, '/\n'); }
  if (command === 'echo') { return commandResult(0, args.join(' ') + '\n'); }
  if (command === 'npm') {
    try {
      const plan = await readPackageChecks(workspace, parseProjectCommand);
      if (approvedPlan && approvedPlan.manifest !== plan.manifest) { return commandResult(1, '审批后 package.json 已变化，请重新核对脚本'); }
      let stdout = '';
      for (const step of plan.steps) {
        const result = await runProjectCommand(workspace, step.command, step.args);
        stdout += '> ' + step.stage + ': ' + step.display + '\n' + result.stdout;
        const bounded = commandResult(0, stdout);
        if (result.exitCode !== 0) {
          return { exitCode: result.exitCode, stdout: bounded.stdout, stderr: result.stderr,
            truncated: bounded.truncated || result.truncated };
        }
      }
      return commandResult(0, stdout);
    } catch (err) {
      return commandResult(2, (err as Error).message);
    }
  }
  let currentPath = projectCommandPath(args, command);
  try {
    if (command === 'ls') {
      const opts = parseLsArgs(args);
      const lines: string[] = [];
      let truncated = false;
      for (const target of opts.paths) {
        currentPath = target;
        if (opts.recursive) {
          if (await listRecursive(workspace, target, opts.showAll, opts.longFormat, lines, 500)) {
            truncated = true;
            break;
          }
          continue;
        }
        if (opts.paths.length > 1) { lines.push(target + ':'); }
        const entries = await workspace.list(target);
        for (const entry of entries) {
          if (!opts.showAll && entry.fileName.startsWith('.')) { continue; }
          const prefix = opts.longFormat ? (entry.isDirectory ? 'drwxr-xr-x  ' : '-rw-r--r--  ') : '';
          lines.push(prefix + entry.fileName + (entry.isDirectory ? '/' : ''));
        }
        if (opts.paths.length > 1) { lines.push(''); }
      }
      const output = lines.length ? lines.join('\n') + '\n' : '';
      return commandResult(0, output, truncated);
    }

    if (command === 'tree') {
      const opts = parseTreeArgs(args);
      currentPath = opts.root;
      const lines: string[] = [opts.root];
      const truncated = await buildTree(workspace, opts.root, '', 0, opts.maxDepth, lines, 400);
      return commandResult(0, lines.join('\n') + '\n', truncated);
    }

    if (command === 'find') {
      const opts = parseFindArgs(args);
      const all: string[] = [];
      let truncated = false;
      if (!opts.namePattern && !opts.typeFilter && opts.maxDepth === 16 && opts.roots.length === 1) {
        currentPath = opts.roots[0];
        const files = await workspace.findFiles(opts.roots[0], '', 400);
        const output = files.length ? files.join('\n') + '\n' : '';
        return commandResult(0, output, files.length >= 400);
      }
      for (const root of opts.roots) {
        currentPath = root;
        if (await collectFindEntries(workspace, root, root, opts, all, 400)) {
          truncated = true;
          break;
        }
      }
      const output = all.length ? all.join('\n') + '\n' : '';
      return commandResult(0, output, truncated);
    }

    if (command === 'grep' || command === 'rg') {
      const opts = parseGrepArgs(args);
      const matcher = buildLineMatcher(opts);
      const filesToScan: string[] = [];
      for (const target of opts.paths) {
        currentPath = target;
        let isFile = false;
        if (target !== '/') {
          try {
            const info = await workspace.stat(target);
            isFile = info.isFile && !info.isSymbolicLink;
          } catch (_) {
            isFile = false;
          }
        }
        if (isFile) {
          filesToScan.push(target);
        } else {
          const found = await workspace.findFiles(target, '', 400);
          for (const f of found) { filesToScan.push(f); }
        }
      }
      const outLines: string[] = [];
      let matchTotal = 0;
      let truncated = false;
      for (const filePath of filesToScan) {
        let text = '';
        try { text = await workspace.read(filePath); } catch (_) { continue; }
        const lines = text.split('\n');
        let fileMatches = 0;
        for (let idx = 0; idx < lines.length; idx++) {
          const hit = matcher(lines[idx]);
          const matched = opts.invertMatch ? !hit : hit;
          if (!matched) { continue; }
          fileMatches++;
          matchTotal++;
          if (opts.filesOnly) {
            outLines.push(filePath);
            break;
          }
          if (!opts.countOnly) {
            const loc = opts.lineNumber ? filePath + ':' + (idx + 1) + ':' : filePath + ':';
            outLines.push(loc + lines[idx]);
          }
          if (matchTotal >= opts.maxCount) {
            truncated = true;
            break;
          }
        }
        if (opts.countOnly && fileMatches > 0) {
          outLines.push(filePath + ':' + fileMatches);
        }
        if (truncated) { break; }
      }
      if (!outLines.length) {
        return commandResult(1, '未找到匹配内容：' + opts.pattern);
      }
      return commandResult(0, outLines.join('\n') + '\n', truncated);
    }

    if (command === 'cat') {
      const parsed = parseMultiFileArgs('cat', args, ['n', 'A', 'b']);
      const numbered = parsed.flags.includes('n') || parsed.flags.includes('b');
      let output = '';
      for (const target of parsed.paths) {
        currentPath = target;
        const text = await workspace.read(target);
        if (numbered) {
          const lines = text.split('\n');
          output += lines.map((line: string, i: number) => String(i + 1).padStart(6, ' ') + '\t' + line).join('\n');
          if (!text.endsWith('\n')) { output += '\n'; }
        } else {
          output += text;
        }
      }
      return commandResult(0, output);
    }

    if (command === 'head' || command === 'tail') {
      const opts = parseHeadTailArgs(command, args);
      const sections: string[] = [];
      for (const target of opts.paths) {
        currentPath = target;
        const text = await workspace.read(target);
        const lines = text.split('\n');
        const selected = command === 'head' ? lines.slice(0, opts.count) :
          lines.slice(Math.max(0, lines.length - opts.count));
        const body = selected.join('\n') + '\n';
        sections.push(opts.paths.length > 1 ? '==> ' + target + ' <==\n' + body : body);
      }
      return commandResult(0, sections.join('\n'));
    }

    if (command === 'wc') {
      const opts = parseWcArgs(args);
      const outLines: string[] = [];
      let totalL = 0;
      let totalW = 0;
      let totalC = 0;
      for (const target of opts.paths) {
        currentPath = target;
        const text = await workspace.read(target);
        const l = text.split('\n').length - 1;
        const w = (text.match(/\S+/g) ?? []).length;
        const c = encodeUtf8(text).length;
        totalL += l; totalW += w; totalC += c;
        const counts: number[] = [];
        if (opts.lines) { counts.push(l); }
        if (opts.words) { counts.push(w); }
        if (opts.bytes) { counts.push(c); }
        outLines.push(counts.join(' ') + ' ' + target);
      }
      if (opts.paths.length > 1) {
        const totals: number[] = [];
        if (opts.lines) { totals.push(totalL); }
        if (opts.words) { totals.push(totalW); }
        if (opts.bytes) { totals.push(totalC); }
        outLines.push(totals.join(' ') + ' total');
      }
      return commandResult(0, outLines.join('\n') + '\n');
    }

    if (command === 'stat') {
      const parsed = parseMultiFileArgs('stat', args, [], true);
      const outLines: string[] = [];
      for (const target of parsed.paths) {
        currentPath = target;
        const info = await workspace.stat(target);
        if (info.isDirectory) {
          const entries = await workspace.list(target);
          outLines.push('File: ' + target + '\nType: directory\nEntries: ' + entries.length);
        } else if (info.isFile) {
          let lineSuffix = '';
          try {
            const text = await workspace.read(target);
            const lineCount = text.length === 0 ? 0 : text.split('\n').length;
            lineSuffix = '\nLines: ' + lineCount;
          } catch (_) {
            // Binary or oversized file: still report exact byte size from lstat.
          }
          outLines.push('File: ' + target + '\nType: file\nSize: ' + info.size + ' bytes' + lineSuffix);
        } else {
          outLines.push('File: ' + target + '\nType: other\nSize: ' + info.size + ' bytes');
        }
      }
      return commandResult(0, outLines.join('\n\n') + '\n');
    }

    if (command === 'diff') {
      const opts = parseDiffArgs(args);
      currentPath = opts.left;
      const leftText = await workspace.read(opts.left);
      currentPath = opts.right;
      const rightText = await workspace.read(opts.right);
      const diff = computeSimpleDiff(opts.left, opts.right, leftText, rightText, opts.ignoreCase, opts.brief);
      if (diff.equal) { return commandResult(0, ''); }
      const boundedDiff = commandResult(0, diff.output);
      return { exitCode: 1, stdout: boundedDiff.stdout, stderr: '', truncated: boundedDiff.truncated };
    }

    if (command === 'sed') {
      const opts = parseSedArgs(args);
      let output = '';
      for (const target of opts.paths) {
        currentPath = target;
        const text = await workspace.read(target);
        const lines = text.split('\n');
        const end = Math.min(lines.length, opts.endLine);
        if (opts.startLine <= lines.length) {
          output += lines.slice(opts.startLine - 1, end).join('\n') + '\n';
        }
      }
      return commandResult(0, output);
    }

    if (command === 'sort') {
      const opts = parseSortArgs(args);
      let allLines: string[] = [];
      for (const target of opts.paths) {
        currentPath = target;
        const text = await workspace.read(target);
        const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
        if (trimmed) { allLines = allLines.concat(trimmed.split('\n')); }
      }
      allLines.sort((a: string, b: string) => {
        let cmp = 0;
        if (opts.numeric) {
          cmp = (parseFloat(a) || 0) - (parseFloat(b) || 0);
        } else if (opts.ignoreCase) {
          cmp = a.toLowerCase().localeCompare(b.toLowerCase());
        } else {
          cmp = a < b ? -1 : a > b ? 1 : 0;
        }
        return opts.reverse ? -cmp : cmp;
      });
      if (opts.unique) {
        const deduped: string[] = [];
        for (const line of allLines) {
          const prev = deduped.length ? deduped[deduped.length - 1] : undefined;
          const same = prev !== undefined && (opts.ignoreCase ? prev.toLowerCase() === line.toLowerCase() : prev === line);
          if (!same) { deduped.push(line); }
        }
        allLines = deduped;
      }
      return commandResult(0, allLines.length ? allLines.join('\n') + '\n' : '');
    }

    if (command === 'uniq') {
      const opts = parseUniqArgs(args);
      currentPath = opts.path;
      const text = await workspace.read(opts.path);
      const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
      if (!trimmed) { return commandResult(0, ''); }
      const lines = trimmed.split('\n');
      const out: string[] = [];
      let prev = lines[0];
      let count = 1;
      for (let i = 1; i <= lines.length; i++) {
        const cur = i < lines.length ? lines[i] : undefined;
        const same = cur !== undefined && (opts.ignoreCase ? prev.toLowerCase() === cur.toLowerCase() : prev === cur);
        if (same) {
          count++;
        } else {
          out.push(opts.count ? String(count).padStart(7, ' ') + ' ' + prev : prev);
          if (cur !== undefined) { prev = cur; count = 1; }
        }
      }
      return commandResult(0, out.join('\n') + '\n');
    }

    if (command === 'mkdir') {
      const parsed = parseMultiFileArgs('mkdir', args, ['p'], false);
      for (const target of parsed.paths) {
        currentPath = target;
        await workspace.createDirectory(target);
      }
      return commandResult(0, '');
    }

    if (command === 'touch') {
      const parsed = parseMultiFileArgs('touch', args, [], false);
      for (const target of parsed.paths) {
        currentPath = target;
        try {
          await workspace.stat(target);
        } catch (_) {
          await workspace.createFile(target, '');
        }
      }
      return commandResult(0, '');
    }

    if (command === 'cp') {
      const parsed = parseMultiFileArgs('cp', args, ['f', 'r', 'R'], false);
      const force = parsed.flags.includes('f');
      const src = parsed.paths[0];
      const dst = parsed.paths[1];
      currentPath = src;
      const content = await workspace.read(src);
      currentPath = dst;
      let existing: string | undefined = undefined;
      try { existing = await workspace.read(dst); } catch (_) { existing = undefined; }
      if (existing !== undefined) {
        if (!force) { return commandResult(1, '目标文件已存在（可用 cp -f 覆盖）：' + dst); }
        await workspace.replaceFile(dst, existing, content);
      } else {
        await workspace.createFile(dst, content);
      }
      return commandResult(0, '');
    }

    if (command === 'mv') {
      const parsed = parseMultiFileArgs('mv', args, ['f'], false);
      currentPath = parsed.paths[0];
      await workspace.renameFile(parsed.paths[0], parsed.paths[1]);
      return commandResult(0, '');
    }

    if (command === 'rm') {
      const parsed = parseMultiFileArgs('rm', args, ['f'], false);
      const force = parsed.flags.includes('f');
      for (const target of parsed.paths) {
        currentPath = target;
        try {
          await workspace.deleteFile(target);
        } catch (err) {
          if (!force) {
            throw err instanceof Error ? err : new Error((err as BusinessError).message ?? '删除文件失败');
          }
        }
      }
      return commandResult(0, '');
    }

    if (command === 'check-js') {
      const parsed = parseMultiFileArgs('check-js', args, [], false);
      const outLines: string[] = [];
      for (const target of parsed.paths) {
        currentPath = target;
        if (!isSupportedJavaScriptPath(target)) {
          return commandResult(2, target + ': 请指定 .js、.cjs 或 .mjs 文件\n');
        }
        const text = await workspace.read(target);
        const diagnostic = await checkProjectJavaScript(workspace, target, text);
        if (diagnostic) {
          const exitCode = isJavaScriptCheckUnsupportedDiagnostic(diagnostic) ? 2 : 1;
          return commandResult(exitCode, diagnostic);
        }
        outLines.push(target + ': JavaScript syntax OK');
      }
      return commandResult(0, outLines.join('\n') + '\n');
    }

    if (command === 'check-json') {
      const parsed = parseMultiFileArgs('check-json', args, [], false);
      const outLines: string[] = [];
      for (const target of parsed.paths) {
        currentPath = target;
        const text = await workspace.read(target);
        try {
          JSON.parse(text);
          outLines.push(target + '：JSON 有效');
        } catch {
          return commandResult(1, target + '：JSON 语法无效');
        }
      }
      return commandResult(0, outLines.join('\n') + '\n');
    }

    if (command === 'git') {
      const sub = args[0];
      if (sub === 'hash-object') {
        const hashes: string[] = [];
        for (let i = 1; i < args.length; i++) {
          const target = normalizeCommandPath(args[i]);
          currentPath = target;
          const text = await workspace.read(target);
          // Git's unfiltered SHA-1 object format includes the byte count and NUL.
          const bytes = encodeUtf8(text);
          const hash = cryptoFramework.createMd('SHA1');
          await hash.update({ data: encodeUtf8('blob ' + bytes.length + '\x00') });
          if (bytes.length) { await hash.update({ data: bytes }); }
          const digest = await hash.digest();
          let hex = '';
          for (const byte of digest.data) { hex += byte.toString(16).padStart(2, '0'); }
          hashes.push(hex);
        }
        return commandResult(0, hashes.join('\n') + '\n');
      }
      const headText = await readGitMetaFile(workspace, 'HEAD');
      const configText = await readGitMetaFile(workspace, 'config');
      const savedRemote = typeof workspace.readSavedGitRemote === 'function' ?
        await workspace.readSavedGitRemote() : undefined;
      const branch = parseBranchFromHead(headText) || savedRemote?.branch || 'main';
      const remotes = parseRemotesFromConfig(configText);
      if (!remotes.length && savedRemote?.repoUrl) {
        remotes.push({ name: 'origin', url: savedRemote.repoUrl });
      }
      if (sub === 'branch') {
        if (args.includes('--show-current')) { return commandResult(0, branch + '\n'); }
        return commandResult(0, '* ' + branch + '\n');
      }
      if (sub === 'rev-parse') {
        if (args[1] === '--show-toplevel') { return commandResult(0, '/\n'); }
        if (args[1] === '--is-inside-work-tree') { return commandResult(0, (headText || configText || savedRemote ? 'true' : 'false') + '\n'); }
        if (args[1] === 'HEAD' || (args[1] === '--short' && args[2] === 'HEAD')) {
          const isShort = args[1] === '--short';
          const trimmedHead = headText.trim();
          const refMatch = /^ref:\s*(.+)$/.exec(trimmedHead);
          if (refMatch) {
            const refName = refMatch[1].trim();
            let sha = (await readGitMetaFile(workspace, refName)).trim();
            if (!sha) {
              sha = await resolveGitPackedRef(workspace, refName);
            }
            if (sha) {
              return commandResult(0, (isShort ? sha.slice(0, 8) : sha) + '\n');
            }
          } else if (/^[0-9a-f]{7,40}$/i.test(trimmedHead)) {
            return commandResult(0, (isShort ? trimmedHead.slice(0, 8) : trimmedHead) + '\n');
          }
        }
        return commandResult(0, branch + '\n');
      }
      if (sub === 'remote') {
        if (args[1] === 'get-url') {
          const found = remotes.find((r) => r.name === args[2]);
          return found ? commandResult(0, found.url + '\n') : commandResult(1, 'fatal: No such remote: ' + args[2]);
        }
        if (!remotes.length) { return commandResult(0, ''); }
        if (args.includes('-v') || args.includes('--verbose')) {
          const lines = remotes.map((r) => r.name + '\t' + r.url + ' (fetch)\n' + r.name + '\t' + r.url + ' (push)');
          return commandResult(0, lines.join('\n') + '\n');
        }
        return commandResult(0, remotes.map((r) => r.name).join('\n') + '\n');
      }
      if (sub === 'config') {
        if (args[1] === '--get') {
          if (args[2] === 'remote.origin.url') {
            const origin = remotes.find((r) => r.name === 'origin');
            return origin ? commandResult(0, origin.url + '\n') : commandResult(1, '');
          }
          return commandResult(1, '');
        }
        const lines = remotes.map((r) => 'remote.' + r.name + '.url=' + r.url);
        return commandResult(0, lines.length ? lines.join('\n') + '\n' : '');
      }
      // git status
      const shortMode = args.includes('-s') || args.includes('--short') || args.includes('--porcelain');
      if (shortMode) {
        const header = args.includes('-b') || args.includes('--branch') ? '## ' + branch + '\n' : '';
        return commandResult(0, header);
      }
      const originUrl = remotes.find((r) => r.name === 'origin')?.url ?? '(未配置远端)';
      return commandResult(0,
        'On branch ' + branch + '\n' +
        'Remote origin: ' + originUrl + '\n' +
        '（当前未连接本机命令桥，内置沙箱仅读取分支与远端元数据；远端对比、拉取或提交推送请调用 sync_repo 工具（mode: "status" | "pull" | "push"），或连接本机命令桥执行完整宿主 git 命令。）\n');
    }

    return commandResult(2, '鸿蒙本机内置命令不支持「' + command + '」。可用内置命令：' + LOCAL_COMMAND_HELP);
  } catch (err) {
    const code = (err as BusinessError).code;
    const rawMsg = err instanceof Error ? err.message : '';
    const reason = code === 13900002 ? '项目路径不存在' : code === 13900013 || code === 201 ?
      '没有读取权限' : (!code && rawMsg ? rawMsg : '无法访问项目路径');
    return commandResult(1, reason + '：' + currentPath);
  }
}
