import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { NetworkTargetOption, PUBLIC_NETWORK_TARGET } from '@dda/workbench-shared';
import * as acorn from '../vendor/acorn/acorn.js';
import { LocalWorkspace } from './LocalWorkspace';
import { runWebFetch } from './LocalNetworkTools';
import { encodeUtf8 } from './LocalFileIO';

export interface ReadManyItemResult {
  path: string;
  ok: boolean;
  totalLines?: number;
  content?: string;
  truncated?: boolean;
  error?: string;
}

export interface ReadManyFilesResult {
  ok: boolean;
  files: ReadManyItemResult[];
  totalChars: number;
}

export interface SymbolOutlineItem {
  name: string;
  kind: string;
  line: number;
}

export interface FocusFileResult {
  ok: boolean;
  path: string;
  totalLines: number;
  symbols: SymbolOutlineItem[];
  matchedLine?: number;
  startLine?: number;
  endLine?: number;
  excerpt?: string;
  message?: string;
}

export interface FileDiffResult {
  ok: boolean;
  path: string;
  compareLabel: string;
  changed: boolean;
  addedLines: number;
  removedLines: number;
  diffText: string;
  message?: string;
}

interface ExtCountEntry {
  ext: string;
  count: number;
}

export interface RepoOverviewResult {
  ok: boolean;
  rootEntries: string[];
  totalFiles: number;
  extensionCounts: ExtCountEntry[];
  manifests: string[];
  gitBranch: string;
  gitRemote: string;
  summary: string;
}

export interface InspectBinaryResult {
  ok: boolean;
  path: string;
  sizeBytes: number;
  format: string;
  sha256: string;
  width?: number;
  height?: number;
  zipEntries?: string[];
  pdfVersion?: string;
  summary: string;
}

export interface KernelExecResult {
  ok: boolean;
  output: string;
  errorCode?: string;
  message?: string;
}

export interface BrowserInteractiveItem {
  kind: string; // 'link' | 'button' | 'input'
  label: string;
  target: string;
}

export interface BrowserToolResult {
  ok: boolean;
  url: string;
  title: string;
  headings: string[];
  interactiveItems: BrowserInteractiveItem[];
  textPreview: string;
  networkTarget: string;
  errorCode?: string;
  message?: string;
}

interface AcornNodeShape {
  type: string;
  name?: string;
  value?: Object | null;
  raw?: string;
  operator?: string;
  prefix?: boolean;
  argument?: AcornNodeShape;
  left?: AcornNodeShape;
  right?: AcornNodeShape;
  test?: AcornNodeShape;
  consequent?: AcornNodeShape;
  alternate?: AcornNodeShape;
  elements?: Array<AcornNodeShape | null>;
  properties?: AcornPropertyShape[];
  object?: AcornNodeShape;
  property?: AcornNodeShape;
  computed?: boolean;
  callee?: AcornNodeShape;
  arguments?: AcornNodeShape[];
  body?: AcornNodeShape | AcornNodeShape[];
  id?: AcornNodeShape;
  key?: AcornNodeShape;
  declarations?: AcornDeclaratorShape[];
  start?: number;
  loc?: AcornLocShape;
}

interface AcornPropertyShape {
  key: AcornNodeShape;
  value: AcornNodeShape;
  computed?: boolean;
}

interface AcornDeclaratorShape {
  id: AcornNodeShape;
  init?: AcornNodeShape;
}

interface AcornExpressionStatement {
  type: string;
  expression: AcornNodeShape;
}

interface AcornPosShape {
  line: number;
}

interface AcornLocShape {
  start: AcornPosShape;
}

export async function runReadManyFiles(workspace: LocalWorkspace, paths: string[],
  startLine?: number, endLine?: number, maxTotalChars: number = 48000): Promise<ReadManyFilesResult> {
  const capped = paths.slice(0, 12);
  const results: ReadManyItemResult[] = [];
  let totalChars = 0;
  for (let i = 0; i < capped.length; i += 1) {
    const rawPath = (capped[i] ?? '').trim();
    const normPath = rawPath.startsWith('/') ? rawPath : '/' + rawPath;
    if (!rawPath) { continue; }
    if (totalChars >= maxTotalChars) {
      results.push({ path: normPath, ok: false, error: '已达到批量读取字符上限，请分批读取。' });
      continue;
    }
    try {
      const content = await workspace.read(normPath);
      const lines = content.split('\n');
      const s = startLine && startLine >= 1 ? Math.min(lines.length, startLine) : 1;
      const e = endLine && endLine >= s ? Math.min(lines.length, endLine) : lines.length;
      const numbered: string[] = [];
      for (let ln = s; ln <= e; ln += 1) {
        numbered.push(ln + '| ' + lines[ln - 1]);
      }
      const joined = numbered.join('\n');
      const remaining = Math.max(200, maxTotalChars - totalChars);
      const truncated = joined.length > remaining;
      const slice = truncated ? joined.slice(0, remaining) + '\n…[truncated]' : joined;
      totalChars += slice.length;
      results.push({
        path: normPath,
        ok: true,
        totalLines: lines.length,
        content: slice,
        truncated: truncated
      });
    } catch (err) {
      results.push({ path: normPath, ok: false, error: (err as Error).message ?? '读取失败' });
    }
  }
  return { ok: results.some((r: ReadManyItemResult) => r.ok), files: results, totalChars: totalChars };
}

function collectRegexSymbols(lines: string[]): SymbolOutlineItem[] {
  const out: SymbolOutlineItem[] = [];
  const patterns: RegExp[] = [
    /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(class|interface|enum|struct)\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
    /^\s*(?:export\s+)?(?:async\s+)?(function)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/,
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/,
    /^\s*(?:private|public|protected|static|async|\s)*([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^;]*\)\s*(?::\s*[^{]+)?\{/
  ];
  for (let i = 0; i < lines.length && out.length < 160; i += 1) {
    const line = lines[i];
    for (let p = 0; p < patterns.length; p += 1) {
      const m = patterns[p].exec(line);
      if (!m) { continue; }
      const kind = p < 2 ? m[1] : (p === 2 ? 'const' : 'method');
      const name = p < 2 ? m[2] : m[1];
      if (name === 'if' || name === 'for' || name === 'while' || name === 'switch' || name === 'catch') { continue; }
      out.push({ name: name, kind: kind, line: i + 1 });
      break;
    }
  }
  return out;
}

function lineNumberAt(source: string, offset: number): number {
  let line = 1;
  const limit = Math.min(Math.max(0, offset), source.length);
  for (let i = 0; i < limit; i += 1) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

export async function runFocusFile(workspace: LocalWorkspace, path: string, symbolQuery: string,
  contextLines: number = 25): Promise<FocusFileResult> {
  const normPath = path.startsWith('/') ? path : '/' + path;
  let content: string;
  try {
    content = await workspace.read(normPath);
  } catch (err) {
    return {
      ok: false,
      path: normPath,
      totalLines: 0,
      symbols: [],
      message: (err as Error).message ?? '无法读取文件'
    };
  }
  const lines = content.split('\n');
  let symbols: SymbolOutlineItem[] = [];
  if (/\.(?:js|mjs|cjs)$/i.test(normPath)) {
    try {
      const ast = acorn.parse(content, {
        ecmaVersion: 2024,
        sourceType: 'module'
      }) as AcornNodeShape;
      const body = Array.isArray(ast.body) ? ast.body : [];
      for (let i = 0; i < body.length; i += 1) {
        const node = body[i];
        const line = node.start !== undefined ? lineNumberAt(content, node.start) : (node.loc ? node.loc.start.line : 1);
        if ((node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') && node.id?.name) {
          symbols.push({ name: node.id.name, kind: node.type === 'ClassDeclaration' ? 'class' : 'function', line: line });
        } else if (node.type === 'ExportNamedDeclaration' && node.body) {
          // Handled via fallback below if needed
        } else if (node.type === 'VariableDeclaration' && node.declarations) {
          for (let d = 0; d < node.declarations.length; d += 1) {
            if (node.declarations[d].id?.name) {
              symbols.push({ name: node.declarations[d].id.name!, kind: 'var', line: line });
            }
          }
        }
      }
    } catch (_) {
      symbols = [];
    }
  }
  if (symbols.length === 0) {
    symbols = collectRegexSymbols(lines);
  }
  const needle = (symbolQuery ?? '').trim();
  if (!needle) {
    return {
      ok: true,
      path: normPath,
      totalLines: lines.length,
      symbols: symbols.slice(0, 80),
      message: '已提取 ' + symbols.length + ' 个符号索引。'
    };
  }
  let matchedLine = -1;
  const lowerNeedle = needle.toLowerCase();
  for (let i = 0; i < symbols.length; i += 1) {
    if (symbols[i].name.toLowerCase() === lowerNeedle) {
      matchedLine = symbols[i].line;
      break;
    }
  }
  if (matchedLine < 0) {
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].toLowerCase().indexOf(lowerNeedle) >= 0) {
        matchedLine = i + 1;
        break;
      }
    }
  }
  if (matchedLine < 0) {
    return {
      ok: false,
      path: normPath,
      totalLines: lines.length,
      symbols: symbols.slice(0, 40),
      message: '未在文件中定位到符号或关键词：' + needle
    };
  }
  const radius = Math.max(5, Math.min(120, contextLines));
  const startLine = Math.max(1, matchedLine - Math.floor(radius / 3));
  const endLine = Math.min(lines.length, matchedLine + radius);
  const excerptLines: string[] = [];
  for (let ln = startLine; ln <= endLine; ln += 1) {
    excerptLines.push(ln + '| ' + lines[ln - 1]);
  }
  return {
    ok: true,
    path: normPath,
    totalLines: lines.length,
    symbols: symbols.slice(0, 60),
    matchedLine: matchedLine,
    startLine: startLine,
    endLine: endLine,
    excerpt: excerptLines.join('\n')
  };
}

export function buildUnifiedDiff(beforeText: string, afterText: string, labelA: string, labelB: string): FileDiffResult {
  if (beforeText === afterText) {
    return {
      ok: true,
      path: labelB,
      compareLabel: labelA,
      changed: false,
      addedLines: 0,
      removedLines: 0,
      diffText: '（无差异）'
    };
  }
  const a = beforeText.split('\n');
  const b = afterText.split('\n');
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix += 1;
  }
  const out: string[] = ['--- ' + labelA, '+++ ' + labelB];
  const ctxStart = Math.max(0, prefix - 3);
  const aEnd = a.length - suffix;
  const bEnd = b.length - suffix;
  const ctxEnd = Math.min(a.length, aEnd + 3);
  out.push('@@ -' + (ctxStart + 1) + ',' + Math.max(0, ctxEnd - ctxStart) +
    ' +' + (ctxStart + 1) + ',' + Math.max(0, (bEnd - ctxStart) + (ctxEnd - aEnd)) + ' @@');
  for (let i = ctxStart; i < prefix; i += 1) {
    out.push(' ' + a[i]);
  }
  let removed = 0;
  for (let i = prefix; i < aEnd && out.length < 220; i += 1) {
    out.push('-' + a[i]);
    removed += 1;
  }
  let added = 0;
  for (let i = prefix; i < bEnd && out.length < 220; i += 1) {
    out.push('+' + b[i]);
    added += 1;
  }
  for (let i = aEnd; i < ctxEnd && out.length < 240; i += 1) {
    out.push(' ' + a[i]);
  }
  return {
    ok: true,
    path: labelB,
    compareLabel: labelA,
    changed: true,
    addedLines: added,
    removedLines: removed,
    diffText: out.join('\n').slice(0, 24000)
  };
}

export async function runFileDiff(workspace: LocalWorkspace, path: string, comparePath?: string,
  baselineSnapshot?: string): Promise<FileDiffResult> {
  const normPath = path.startsWith('/') ? path : '/' + path;
  let currentText: string;
  try {
    currentText = await workspace.read(normPath);
  } catch (err) {
    return {
      ok: false,
      path: normPath,
      compareLabel: comparePath || 'baseline',
      changed: false,
      addedLines: 0,
      removedLines: 0,
      diffText: '',
      message: (err as Error).message ?? '无法读取当前文件'
    };
  }
  if (comparePath && comparePath.trim()) {
    const normCmp = comparePath.startsWith('/') ? comparePath.trim() : '/' + comparePath.trim();
    try {
      const cmpText = await workspace.read(normCmp);
      return buildUnifiedDiff(cmpText, currentText, normCmp, normPath);
    } catch (err) {
      return {
        ok: false,
        path: normPath,
        compareLabel: normCmp,
        changed: false,
        addedLines: 0,
        removedLines: 0,
        diffText: '',
        message: (err as Error).message ?? '无法读取对比文件'
      };
    }
  }
  if (baselineSnapshot !== undefined) {
    return buildUnifiedDiff(baselineSnapshot, currentText, 'baseline:' + normPath, normPath);
  }
  return {
    ok: true,
    path: normPath,
    compareLabel: 'none',
    changed: false,
    addedLines: 0,
    removedLines: 0,
    diffText: '当前会话尚无该文件的编辑前快照；可传入 comparePath 进行双文件对比，或通过命令桥运行 git diff。'
  };
}

export async function runRepoOverview(workspace: LocalWorkspace): Promise<RepoOverviewResult> {
  const rootEntriesRaw = await workspace.list('/');
  const rootEntries: string[] = [];
  for (let i = 0; i < rootEntriesRaw.length; i += 1) {
    const e = rootEntriesRaw[i];
    rootEntries.push(e.isDirectory ? e.fileName + '/' : e.fileName);
  }
  const allFiles = await workspace.findFiles('/', '');
  const extMap: Map<string, number> = new Map<string, number>();
  const manifests: string[] = [];
  const manifestNames: string[] = [
    'package.json', 'oh-package.json5', 'build-profile.json5', 'Cargo.toml', 'pyproject.toml', 'README.md'
  ];
  for (let i = 0; i < allFiles.length; i += 1) {
    const fp = allFiles[i];
    const base = fp.slice(fp.lastIndexOf('/') + 1);
    if (manifestNames.indexOf(base) >= 0 && manifests.length < 24) {
      manifests.push(fp);
    }
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot).toLowerCase() : '(no ext)';
    extMap.set(ext, (extMap.get(ext) ?? 0) + 1);
  }
  const extCounts: ExtCountEntry[] = [];
  extMap.forEach((count: number, ext: string) => {
    extCounts.push({ ext: ext, count: count });
  });
  extCounts.sort((a: ExtCountEntry, b: ExtCountEntry) => b.count - a.count);
  let gitBranch = '';
  let gitRemote = '';
  try {
    const head = await workspace.readWorkspaceGitMetadata('HEAD');
    if (head) {
      const m = /^ref:\s*refs\/heads\/(.+)$/m.exec(head.trim());
      gitBranch = m ? m[1].trim() : head.trim().slice(0, 12);
    }
    const cfg = await workspace.readWorkspaceGitMetadata('config');
    if (cfg) {
      const u = /^\s*url\s*=\s*(.+)$/m.exec(cfg);
      if (u) { gitRemote = u[1].trim(); }
    }
  } catch (_) {}
  const topExts = extCounts.slice(0, 6).map((c: ExtCountEntry): string => c.ext + ':' + c.count).join(', ');
  const summary = '顶层 ' + rootEntries.length + ' 项，共 ' + allFiles.length + ' 个文件' +
    (gitBranch ? ' · 分支 ' + gitBranch : '') + (topExts ? ' · ' + topExts : '');
  return {
    ok: true,
    rootEntries: rootEntries.slice(0, 40),
    totalFiles: allFiles.length,
    extensionCounts: extCounts.slice(0, 16),
    manifests: manifests,
    gitBranch: gitBranch,
    gitRemote: gitRemote,
    summary: summary
  };
}

function bytesToHex(bytes: Uint8Array): string {
  const hex: string[] = [];
  for (let i = 0; i < bytes.length; i += 1) {
    const v = bytes[i].toString(16);
    hex.push(v.length === 1 ? '0' + v : v);
  }
  return hex.join('');
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) >>> 0) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3];
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function parseZipEntryNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  const decoder = util.TextDecoder.create('utf-8');
  let pos = 0;
  while (pos + 30 < bytes.length && names.length < 40) {
    const sig = readU32LE(bytes, pos);
    if (sig !== 0x04034b50) { break; }
    const compSize = readU32LE(bytes, pos + 18);
    const nameLen = readU16LE(bytes, pos + 26);
    const extraLen = readU16LE(bytes, pos + 28);
    if (pos + 30 + nameLen > bytes.length) { break; }
    const name = decoder.decodeToString(bytes.subarray(pos + 30, pos + 30 + nameLen));
    names.push(name);
    pos = pos + 30 + nameLen + extraLen + compSize;
    if (compSize === 0 && names.length > 0 && !name.endsWith('/')) {
      break;
    }
  }
  return names;
}

export async function runInspectBinary(workspace: LocalWorkspace, path: string): Promise<InspectBinaryResult> {
  const normPath = path.startsWith('/') ? path : '/' + path;
  const stat = await workspace.stat(normPath);
  const head = await workspace.readBytes(normPath, 65536);
  const md = cryptoFramework.createMd('SHA256');
  await md.update({ data: head });
  const digest = await md.digest();
  const sha = bytesToHex(digest.data);
  let format = 'binary/unknown';
  let width: number | undefined = undefined;
  let height: number | undefined = undefined;
  let zipEntries: string[] | undefined = undefined;
  let pdfVersion: string | undefined = undefined;

  if (head.length >= 24 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47) {
    format = 'image/png';
    width = readU32BE(head, 16);
    height = readU32BE(head, 20);
  } else if (head.length >= 4 && head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF) {
    format = 'image/jpeg';
  } else if (head.length >= 10 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46) {
    format = 'image/gif';
    width = readU16LE(head, 6);
    height = readU16LE(head, 8);
  } else if (head.length >= 8 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) {
    format = 'application/pdf';
    pdfVersion = util.TextDecoder.create('utf-8').decodeToString(head.subarray(0, 8));
  } else if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4B && head[2] === 0x03 && head[3] === 0x04) {
    const lower = normPath.toLowerCase();
    format = lower.endsWith('.pptx') ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      : lower.endsWith('.hap') ? 'application/vnd.harmonyos.hap'
      : lower.endsWith('.jar') ? 'application/java-archive'
      : 'application/zip';
    zipEntries = parseZipEntryNames(head);
  } else if (head.length >= 4 && head[0] === 0x7F && head[1] === 0x45 && head[2] === 0x4C && head[3] === 0x46) {
    format = 'application/x-elf';
  } else if (head.length >= 2 && head[0] === 0x4D && head[1] === 0x5A) {
    format = 'application/vnd.microsoft.portable-executable';
  } else if (head.length >= 4 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46) {
    format = 'image/webp-or-riff';
  }
  const summary = normPath + ' · ' + format + ' · ' + stat.size + ' B' +
    (width && height ? (' · ' + width + '×' + height) : '') +
    (zipEntries ? (' · ' + zipEntries.length + ' 个归档条目') : '') +
    ' · sha256(head):' + sha.slice(0, 12);
  return {
    ok: true,
    path: normPath,
    sizeBytes: stat.size,
    format: format,
    sha256: sha,
    width: width,
    height: height,
    zipEntries: zipEntries,
    pdfVersion: pdfVersion,
    summary: summary
  };
}

class SafeAstBudget {
  nodes: number = 0;
  readonly limit: number = 50000;
  tick(): void {
    this.nodes += 1;
    if (this.nodes > this.limit) {
      throw new Error('表达式求值超出节点预算上限（50000）');
    }
  }
}

const FORBIDDEN_IDS: string[] = ['Function', 'eval', 'globalThis', 'window', 'process', 'require', 'import', 'constructor', '__proto__', 'prototype'];

function evalAstNode(node: AcornNodeShape, env: Map<string, Object | null>, budget: SafeAstBudget): Object | null {
  budget.tick();
  switch (node.type) {
    case 'Literal':
      return node.value === undefined ? null : node.value;
    case 'Identifier': {
      const name = node.name ?? '';
      if (FORBIDDEN_IDS.indexOf(name) >= 0) {
        throw new Error('禁止访问受限标识符：' + name);
      }
      if (env.has(name)) {
        return env.get(name) ?? null;
      }
      throw new Error('未知变量：' + name);
    }
    case 'UnaryExpression': {
      const arg = evalAstNode(node.argument!, env, budget);
      if (node.operator === '-') { return -(Number(arg)); }
      if (node.operator === '+') { return +(Number(arg)); }
      if (node.operator === '!') { return !arg; }
      if (node.operator === 'typeof') { return typeof arg; }
      throw new Error('不支持的一元运算符：' + (node.operator ?? ''));
    }
    case 'BinaryExpression':
    case 'LogicalExpression': {
      const left = evalAstNode(node.left!, env, budget);
      if (node.operator === '&&') { return left ? evalAstNode(node.right!, env, budget) : left; }
      if (node.operator === '||') { return left ? left : evalAstNode(node.right!, env, budget); }
      if (node.operator === '??') { return left !== null && left !== undefined ? left : evalAstNode(node.right!, env, budget); }
      const right = evalAstNode(node.right!, env, budget);
      switch (node.operator) {
        case '+':
          if (typeof left === 'string' || typeof right === 'string') { return String(left ?? '') + String(right ?? ''); }
          return Number(left) + Number(right);
        case '-': return Number(left) - Number(right);
        case '*': return Number(left) * Number(right);
        case '/': return Number(left) / Number(right);
        case '%': return Number(left) % Number(right);
        case '**': return Math.pow(Number(left), Number(right));
        case '===': return left === right;
        case '!==': return left !== right;
        case '==': return left == right;
        case '!=': return left != right;
        case '<': return Number(left) < Number(right);
        case '<=': return Number(left) <= Number(right);
        case '>': return Number(left) > Number(right);
        case '>=': return Number(left) >= Number(right);
        default: throw new Error('不支持的运算符：' + (node.operator ?? ''));
      }
    }
    case 'ConditionalExpression':
      return evalAstNode(node.test!, env, budget)
        ? evalAstNode(node.consequent!, env, budget)
        : evalAstNode(node.alternate!, env, budget);
    case 'ArrayExpression': {
      const out: Array<Object | null> = [];
      const elems = node.elements ?? [];
      for (let i = 0; i < elems.length; i += 1) {
        out.push(elems[i] ? evalAstNode(elems[i]!, env, budget) : null);
      }
      return out;
    }
    case 'ObjectExpression': {
      const rec: Record<string, Object | null> = {};
      const props = node.properties ?? [];
      for (let i = 0; i < props.length; i += 1) {
        const prop = props[i];
        const key = prop.key.type === 'Identifier' && !prop.computed
          ? (prop.key.name ?? '')
          : String(evalAstNode(prop.key, env, budget) ?? '');
        if (FORBIDDEN_IDS.indexOf(key) >= 0) {
          throw new Error('禁止的对象键名：' + key);
        }
        rec[key] = evalAstNode(prop.value, env, budget);
      }
      return rec;
    }
    case 'MemberExpression': {
      const obj = evalAstNode(node.object!, env, budget);
      if (obj === null || obj === undefined) { return null; }
      const propName = node.computed
        ? String(evalAstNode(node.property!, env, budget) ?? '')
        : (node.property?.name ?? '');
      if (FORBIDDEN_IDS.indexOf(propName) >= 0) {
        throw new Error('禁止访问属性：' + propName);
      }
      if (Array.isArray(obj)) {
        if (propName === 'length') { return obj.length; }
        const idx = Number(propName);
        if (Number.isInteger(idx) && idx >= 0 && idx < obj.length) {
          return obj[idx] as Object | null;
        }
        return null;
      }
      if (typeof obj === 'string' && propName === 'length') {
        return obj.length;
      }
      if (typeof obj === 'object') {
        const rec = obj as Record<string, Object | null>;
        return Object.keys(rec).includes(propName) ? rec[propName] : null;
      }
      return null;
    }
    case 'CallExpression': {
      const callee = node.callee!;
      const args: Array<Object | null> = [];
      const rawArgs = node.arguments ?? [];
      for (let i = 0; i < rawArgs.length; i += 1) {
        args.push(evalAstNode(rawArgs[i], env, budget));
      }
      if (callee.type === 'MemberExpression' && callee.object?.type === 'Identifier') {
        const ns = callee.object.name ?? '';
        const method = callee.property?.name ?? '';
        if (ns === 'Math') {
          if (method === 'abs') { return Math.abs(Number(args[0])); }
          if (method === 'round') { return Math.round(Number(args[0])); }
          if (method === 'floor') { return Math.floor(Number(args[0])); }
          if (method === 'ceil') { return Math.ceil(Number(args[0])); }
          if (method === 'sqrt') { return Math.sqrt(Number(args[0])); }
          if (method === 'max') { return Math.max(...args.map((a: Object | null) => Number(a))); }
          if (method === 'min') { return Math.min(...args.map((a: Object | null) => Number(a))); }
          if (method === 'pow') { return Math.pow(Number(args[0]), Number(args[1])); }
          if (method === 'log') { return Math.log(Number(args[0])); }
        } else if (ns === 'JSON') {
          if (method === 'stringify') { return JSON.stringify(args[0], null, Number(args[2] ?? 0)); }
          if (method === 'parse') { return JSON.parse(String(args[0] ?? 'null')) as Object | null; }
        }
      }
      if (callee.type === 'MemberExpression') {
        const target = evalAstNode(callee.object!, env, budget);
        const method = callee.property?.name ?? '';
        if (typeof target === 'string') {
          if (method === 'toUpperCase') { return target.toUpperCase(); }
          if (method === 'toLowerCase') { return target.toLowerCase(); }
          if (method === 'trim') { return target.trim(); }
          if (method === 'split') { return target.split(String(args[0] ?? '')); }
          if (method === 'slice') { return target.slice(Number(args[0] ?? 0), args[1] !== undefined ? Number(args[1]) : undefined); }
          if (method === 'includes') { return target.indexOf(String(args[0] ?? '')) >= 0; }
        } else if (Array.isArray(target)) {
          if (method === 'join') { return target.join(String(args[0] ?? ',')); }
          if (method === 'slice') { return target.slice(Number(args[0] ?? 0), args[1] !== undefined ? Number(args[1]) : undefined); }
          if (method === 'reverse') { return target.slice().reverse(); }
          if (method === 'sum') {
            let s = 0;
            for (let k = 0; k < target.length; k += 1) { s += Number(target[k]); }
            return s;
          }
        }
      }
      if (callee.type === 'Identifier') {
        const fn = callee.name ?? '';
        if (fn === 'Number') { return Number(args[0]); }
        if (fn === 'String') { return String(args[0] ?? ''); }
        if (fn === 'Boolean') { return Boolean(args[0]); }
        if (fn === 'sum' && Array.isArray(args[0])) {
          const arr = args[0] as Array<Object | null>;
          let s = 0;
          for (let k = 0; k < arr.length; k += 1) { s += Number(arr[k]); }
          return s;
        }
        if (fn === 'avg' && Array.isArray(args[0])) {
          const arr = args[0] as Array<Object | null>;
          if (arr.length === 0) { return 0; }
          let s = 0;
          for (let k = 0; k < arr.length; k += 1) { s += Number(arr[k]); }
          return s / arr.length;
        }
      }
      throw new Error('沙箱计算 Cell 不支持该函数调用');
    }
    default:
      throw new Error('沙箱计算 Cell 不支持语法节点：' + node.type);
  }
}

export function runKernelExec(code: string, inputJson?: string): KernelExecResult {
  const expr = (code ?? '').trim();
  if (!expr) {
    return { ok: false, output: '', errorCode: 'KERNEL_EMPTY_CODE', message: '表达式不能为空。' };
  }
  if (expr.length > 8000) {
    return { ok: false, output: '', errorCode: 'KERNEL_CODE_TOO_LARGE', message: '代码超过 8000 字符上限。' };
  }
  const env: Map<string, Object | null> = new Map<string, Object | null>();
  env.set('PI', Math.PI);
  env.set('E', Math.E);
  if (inputJson && inputJson.trim()) {
    try {
      env.set('input', JSON.parse(inputJson) as Object | null);
    } catch (_) {
      return { ok: false, output: '', errorCode: 'KERNEL_INVALID_INPUT_JSON', message: 'inputJson 不是有效 JSON。' };
    }
  } else {
    env.set('input', null);
  }
  try {
    const ast = acorn.parse(expr, { ecmaVersion: 2024, sourceType: 'script' }) as AcornNodeShape;
    const body = Array.isArray(ast.body) ? ast.body : [];
    const budget = new SafeAstBudget();
    let lastVal: Object | null = null;
    for (let i = 0; i < body.length; i += 1) {
      const stmt = body[i];
      if (stmt.type === 'ExpressionStatement' && stmt.body === undefined) {
        const exprStmt = stmt as Object as AcornExpressionStatement;
        lastVal = evalAstNode(exprStmt.expression, env, budget);
      } else if (stmt.type === 'VariableDeclaration' && stmt.declarations) {
        for (let d = 0; d < stmt.declarations.length; d += 1) {
          const decl = stmt.declarations[d];
          if (decl.id?.name) {
            if (FORBIDDEN_IDS.indexOf(decl.id.name) >= 0) {
              throw new Error('禁止声明受限变量名：' + decl.id.name);
            }
            const val = decl.init ? evalAstNode(decl.init, env, budget) : null;
            env.set(decl.id.name, val);
            lastVal = val;
          }
        }
      } else {
        throw new Error('沙箱计算 Cell 仅支持安全表达式与 const/let 赋值语句（无 IO、无网络）。');
      }
    }
    const output = typeof lastVal === 'string' ? lastVal : JSON.stringify(lastVal, null, 2);
    return { ok: true, output: (output ?? 'null').slice(0, 16000) };
  } catch (err) {
    return {
      ok: false,
      output: '',
      errorCode: 'KERNEL_EXEC_FAILED',
      message: (err as Error).message ?? '计算失败'
    };
  }
}

export async function runBrowserTool(mode: string, targetUrl: string, selectorOrQuery: string,
  networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]): Promise<BrowserToolResult> {
  const fetched = await runWebFetch(targetUrl, networkTargets);
  if (!fetched.ok) {
    return {
      ok: false,
      url: targetUrl,
      title: '',
      headings: [],
      interactiveItems: [],
      textPreview: '',
      networkTarget: 'GET ' + targetUrl,
      errorCode: fetched.errorCode,
      message: fetched.message
    };
  }
  const text: string = fetched.text ?? '';
  const title = fetched.title || targetUrl;
  const headings: string[] = [];
  const interactiveItems: BrowserInteractiveItem[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^#{1,3}\s+/.test(trimmed) && headings.length < 16) {
      headings.push(trimmed.replace(/^#{1,3}\s+/, '').slice(0, 120));
    }
    const linkRe = /\[([^\]]{1,80})\]\((https?:\/\/[^\s)]+)\)/g;
    let m: RegExpExecArray | null = linkRe.exec(trimmed);
    while (m !== null && interactiveItems.length < 24) {
      interactiveItems.push({ kind: 'link', label: m[1], target: m[2] });
      m = linkRe.exec(trimmed);
    }
  }
  let preview = text.slice(0, 6000);
  if (mode === 'interact' && selectorOrQuery.trim()) {
    const needle = selectorOrQuery.trim().toLowerCase();
    const matchedLines: string[] = [];
    for (let i = 0; i < lines.length && matchedLines.length < 24; i += 1) {
      if (lines[i].toLowerCase().indexOf(needle) >= 0) {
        matchedLines.push((i + 1) + '| ' + lines[i].trim());
      }
    }
    preview = matchedLines.length > 0
      ? ('匹配「' + selectorOrQuery.trim() + '」的内容：\n' + matchedLines.join('\n'))
      : ('未在页面中找到与「' + selectorOrQuery.trim() + '」匹配的元素或文本。');
  }
  return {
    ok: true,
    url: fetched.finalUrl || targetUrl,
    title: title,
    headings: headings,
    interactiveItems: interactiveItems,
    textPreview: preview,
    networkTarget: 'GET ' + targetUrl
  };
}
