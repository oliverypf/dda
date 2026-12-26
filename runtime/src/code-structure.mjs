import { parse as parseJs } from 'acorn';
import { extname } from 'node:path';

const DEFAULT_MAX_SYMBOLS = 120;
const DEFAULT_MAX_IMPORTS = 40;
const MAX_SIGNATURE_CHARS = 140;

const cleanInline = (value, max = MAX_SIGNATURE_CHARS) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ')
  .replace(/\s+/gu, ' ')
  .trim()
  .slice(0, max);

const detectLanguage = (filePath = '') => {
  const ext = extname(String(filePath ?? '')).toLowerCase();
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.jsx') return 'javascript';
  if (ext === '.ts' || ext === '.mts' || ext === '.cts' || ext === '.tsx') return 'typescript';
  if (ext === '.ets') return 'arkts';
  if (ext === '.py' || ext === '.pyi') return 'python';
  if (ext === '.rs') return 'rust';
  if (ext === '.go') return 'go';
  if (ext === '.java') return 'java';
  if (ext === '.kt' || ext === '.kts') return 'kotlin';
  if (ext === '.cs') return 'csharp';
  if (ext === '.c' || ext === '.h') return 'c';
  if (ext === '.cc' || ext === '.cpp' || ext === '.cxx' || ext === '.hpp' || ext === '.hh') return 'cpp';
  if (ext === '.json' || ext === '.json5' || ext === '.jsonc') return 'json';
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  if (ext === '.css' || ext === '.scss' || ext === '.less') return 'css';
  if (ext === '.html' || ext === '.htm') return 'html';
  return 'text';
};

const signatureAtLine = (lines, lineNum, max = MAX_SIGNATURE_CHARS) => {
  const raw = lines[Math.max(0, lineNum - 1)] ?? '';
  const trimmed = raw.trim();
  const bodyIdx = trimmed.indexOf('{');
  const head = bodyIdx > 0 && trimmed.length > max ? trimmed.slice(0, bodyIdx).trim() : trimmed;
  return cleanInline(head, max);
};

const extractAcornJsStructure = (content, lines, { maxSymbols, maxImports }) => {
  const isModuleHint = /^\s*(?:import|export)\s/mu.test(content);
  const attempts = isModuleHint ? ['module', 'script'] : ['script', 'module'];
  let ast = null;
  for (const sourceType of attempts) {
    try {
      ast = parseJs(content, {
        ecmaVersion: 'latest',
        sourceType,
        locations: true,
        allowHashBang: true,
        allowReturnOutsideFunction: sourceType === 'script',
        allowAwaitOutsideFunction: sourceType === 'module'
      });
      break;
    } catch {
      ast = null;
    }
  }
  if (!ast || !Array.isArray(ast.body)) return null;

  const symbols = [];
  const imports = [];
  const importSeen = new Set();

  const pushImport = (specifier, kind, line) => {
    const clean = cleanInline(specifier, 240);
    if (!clean || importSeen.has(`${kind}:${clean}`)) return;
    importSeen.add(`${kind}:${clean}`);
    if (imports.length < maxImports) {
      imports.push({ specifier: clean, kind, line });
    }
  };

  const pushSymbol = (name, kind, node, { exported = false, container } = {}) => {
    if (!name || symbols.length >= maxSymbols) return;
    const line = Number.isInteger(node?.loc?.start?.line) ? node.loc.start.line : 1;
    const endLine = Number.isInteger(node?.loc?.end?.line) ? node.loc.end.line : line;
    const entry = {
      name,
      kind,
      line,
      ...(endLine > line ? { endLine } : {}),
      ...(exported ? { exported: true } : {}),
      ...(container ? { container } : {}),
      signature: signatureAtLine(lines, line)
    };
    symbols.push(entry);
  };

  const extractClassMembers = (classNode, className, exported) => {
    const body = classNode?.body?.body;
    if (!Array.isArray(body)) return;
    for (const member of body) {
      if (symbols.length >= maxSymbols) break;
      if (member.type === 'MethodDefinition' || member.type === 'PropertyDefinition') {
        const keyName = member.key?.type === 'Identifier'
          ? member.key.name
          : member.key?.type === 'PrivateIdentifier'
            ? `#${member.key.name}`
            : member.key?.type === 'Literal'
              ? String(member.key.value ?? '')
              : '';
        if (!keyName) continue;
        const kind = member.type === 'MethodDefinition' ? (member.kind === 'constructor' ? 'constructor' : 'method') : 'field';
        pushSymbol(keyName, kind, member, { exported: false, container: className });
      }
    }
    void exported;
  };

  const visitDeclaration = (decl, exported = false) => {
    if (!decl || typeof decl !== 'object') return;
    if (decl.type === 'FunctionDeclaration') {
      const name = decl.id?.name || (exported ? 'default' : '');
      pushSymbol(name, 'function', decl, { exported });
    } else if (decl.type === 'ClassDeclaration') {
      const name = decl.id?.name || (exported ? 'default' : '');
      pushSymbol(name, 'class', decl, { exported });
      if (name) extractClassMembers(decl, name, exported);
    } else if (decl.type === 'VariableDeclaration' && Array.isArray(decl.declarations)) {
      for (const declarator of decl.declarations) {
        if (symbols.length >= maxSymbols) break;
        const name = declarator.id?.type === 'Identifier' ? declarator.id.name : '';
        if (!name) continue;
        const init = declarator.init;
        const isFn = init && (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression');
        const isClass = init && init.type === 'ClassExpression';
        const kind = isFn ? 'function' : isClass ? 'class' : (decl.kind === 'const' ? 'const' : 'var');
        pushSymbol(name, kind, declarator, { exported });
        if (isClass) extractClassMembers(init, name, exported);
        if (init?.type === 'CallExpression'
          && init.callee?.type === 'Identifier'
          && init.callee.name === 'require'
          && init.arguments?.[0]?.type === 'Literal'
          && typeof init.arguments[0].value === 'string') {
          pushImport(init.arguments[0].value, 'require', declarator.loc?.start?.line ?? 1);
        }
      }
    }
  };

  for (const node of ast.body) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'ImportDeclaration' && typeof node.source?.value === 'string') {
      pushImport(node.source.value, 'import', node.loc?.start?.line ?? 1);
    } else if (node.type === 'ExportNamedDeclaration') {
      if (typeof node.source?.value === 'string') {
        pushImport(node.source.value, 'reexport', node.loc?.start?.line ?? 1);
      }
      if (node.declaration) {
        visitDeclaration(node.declaration, true);
      } else if (Array.isArray(node.specifiers)) {
        for (const spec of node.specifiers) {
          const exportedName = spec.exported?.name ?? spec.exported?.value;
          if (exportedName && !node.source) {
            pushSymbol(String(exportedName), 'export', spec, { exported: true });
          }
        }
      }
    } else if (node.type === 'ExportAllDeclaration' && typeof node.source?.value === 'string') {
      pushImport(node.source.value, 'reexport', node.loc?.start?.line ?? 1);
    } else if (node.type === 'ExportDefaultDeclaration') {
      if (node.declaration?.type === 'FunctionDeclaration' || node.declaration?.type === 'ClassDeclaration') {
        visitDeclaration(node.declaration, true);
      } else {
        pushSymbol('default', 'export', node, { exported: true });
      }
    } else if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration' || node.type === 'VariableDeclaration') {
      visitDeclaration(node, false);
    } else if (node.type === 'ExpressionStatement'
      && node.expression?.type === 'AssignmentExpression'
      && node.expression.left?.type === 'MemberExpression'
      && node.expression.left.object?.type === 'Identifier'
      && (node.expression.left.object.name === 'module' || node.expression.left.object.name === 'exports')) {
      const prop = node.expression.left.property;
      const name = prop?.type === 'Identifier' ? prop.name : '';
      if (name && name !== 'exports') {
        pushSymbol(name, 'export', node, { exported: true });
      }
    }
  }

  return { symbols, imports };
};

const estimateBraceEndLine = (lines, startIdx) => {
  let depth = 0;
  let opened = false;
  const limit = Math.min(lines.length, startIdx + 260);
  for (let i = startIdx; i < limit; i += 1) {
    const line = lines[i];
    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j];
      if (ch === '{') {
        depth += 1;
        opened = true;
      } else if (ch === '}') {
        depth -= 1;
        if (opened && depth <= 0) return i + 1;
      }
    }
  }
  return startIdx + 1;
};

const estimateIndentEndLine = (lines, startIdx) => {
  const header = lines[startIdx] ?? '';
  const baseIndent = header.match(/^\s*/u)?.[0]?.length ?? 0;
  let endLine = startIdx + 1;
  const limit = Math.min(lines.length, startIdx + 220);
  for (let i = startIdx + 1; i < limit; i += 1) {
    const raw = lines[i];
    if (!raw.trim() || /^\s*#/u.test(raw)) continue;
    const indent = raw.match(/^\s*/u)?.[0]?.length ?? 0;
    if (indent <= baseIndent) break;
    endLine = i + 1;
  }
  return endLine;
};

const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'try', 'finally', 'new', 'throw', 'super', 'do']);

const extractRegexStructure = (lines, language, { maxSymbols, maxImports }) => {
  const symbols = [];
  const imports = [];
  const importSeen = new Set();

  const pushImport = (specifier, kind, line) => {
    const clean = cleanInline(specifier, 240);
    if (!clean || importSeen.has(`${kind}:${clean}`)) return;
    importSeen.add(`${kind}:${clean}`);
    if (imports.length < maxImports) {
      imports.push({ specifier: clean, kind, line });
    }
  };

  const pushSymbol = (name, kind, lineIdx, { exported = false, endLine } = {}) => {
    if (!name || CONTROL_KEYWORDS.has(name) || symbols.length >= maxSymbols) return;
    const line = lineIdx + 1;
    const resolvedEnd = endLine && endLine > line ? endLine : undefined;
    symbols.push({
      name,
      kind,
      line,
      ...(resolvedEnd ? { endLine: resolvedEnd } : {}),
      ...(exported ? { exported: true } : {}),
      signature: signatureAtLine(lines, line)
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

    if (language === 'python') {
      if (trimmed.startsWith('#')) continue;
      const fromImport = /^from\s+([A-Za-z0-9_.]+)\s+import\s+/u.exec(trimmed);
      if (fromImport) {
        pushImport(fromImport[1], 'import', i + 1);
        continue;
      }
      const pyImport = /^import\s+([A-Za-z0-9_.,\s]+)/u.exec(trimmed);
      if (pyImport) {
        for (const item of pyImport[1].split(',')) {
          const mod = item.trim().split(/\s+as\s+/iu)[0]?.trim();
          if (mod) pushImport(mod, 'import', i + 1);
        }
        continue;
      }
      const pyDef = /^(async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/u.exec(trimmed);
      if (pyDef) {
        const isTop = !/^\s/u.test(line);
        pushSymbol(pyDef[2], isTop ? 'function' : 'method', i, { exported: isTop && !pyDef[2].startsWith('_'), endLine: estimateIndentEndLine(lines, i) });
        continue;
      }
      const pyClass = /^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/u.exec(trimmed);
      if (pyClass) {
        pushSymbol(pyClass[1], 'class', i, { exported: !pyClass[1].startsWith('_'), endLine: estimateIndentEndLine(lines, i) });
      }
      continue;
    }

    if (language === 'rust') {
      const rsUse = /^(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/u.exec(trimmed);
      if (rsUse) {
        pushImport(rsUse[1], 'use', i + 1);
        continue;
      }
      const rsMod = /^(pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*[{;]/u.exec(trimmed);
      if (rsMod) {
        pushSymbol(rsMod[2], 'mod', i, { exported: Boolean(rsMod[1]), endLine: trimmed.includes('{') ? estimateBraceEndLine(lines, i) : undefined });
        continue;
      }
      const rsFn = /^(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b/u.exec(trimmed);
      if (rsFn) {
        pushSymbol(rsFn[2], 'function', i, { exported: Boolean(rsFn[1]), endLine: estimateBraceEndLine(lines, i) });
        continue;
      }
      const rsType = /^(pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)\b/u.exec(trimmed);
      if (rsType) {
        pushSymbol(rsType[3], rsType[2], i, { exported: Boolean(rsType[1]), endLine: estimateBraceEndLine(lines, i) });
        continue;
      }
      const rsImpl = /^impl(?:<[^>]*>)?\s+(?:[A-Za-z0-9_:]+\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)\b/u.exec(trimmed);
      if (rsImpl) {
        pushSymbol(rsImpl[1], 'impl', i, { exported: false, endLine: estimateBraceEndLine(lines, i) });
      }
      continue;
    }

    if (language === 'go') {
      const goImportSingle = /^import\s+(?:[A-Za-z_][A-Za-z0-9_]*\s+)?"([^"]+)"/u.exec(trimmed);
      if (goImportSingle) {
        pushImport(goImportSingle[1], 'import', i + 1);
        continue;
      }
      const goFunc = /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/u.exec(trimmed);
      if (goFunc) {
        pushSymbol(goFunc[1], 'function', i, { exported: /^[A-Z]/u.test(goFunc[1]), endLine: estimateBraceEndLine(lines, i) });
        continue;
      }
      const goType = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/u.exec(trimmed);
      if (goType) {
        pushSymbol(goType[1], goType[2], i, { exported: /^[A-Z]/u.test(goType[1]), endLine: estimateBraceEndLine(lines, i) });
      }
      continue;
    }

    if (language === 'markdown') {
      const heading = /^(#{1,4})\s+(.+?)\s*#*$/u.exec(trimmed);
      if (heading) {
        pushSymbol(cleanInline(heading[2], 120), `h${heading[1].length}`, i);
      }
      continue;
    }

    // JS / TS / ArkTS / Java / Kotlin / C# / C-like fallback
    const esImport = /^(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\sfrom\s+)?['"]([^'"]+)['"]/u.exec(trimmed);
    if (esImport && /^(?:import|export)\b/u.test(trimmed)) {
      pushImport(esImport[1], trimmed.startsWith('export') ? 'reexport' : 'import', i + 1);
      continue;
    }
    const reqImport = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/u.exec(trimmed);
    if (reqImport) {
      pushImport(reqImport[1], 'require', i + 1);
    }

    const typeMatch = /^(export\s+)?(?:default\s+)?(?:abstract\s+|declare\s+|public\s+|private\s+|protected\s+)?(class|interface|enum|struct|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/u.exec(trimmed);
    if (typeMatch) {
      const kind = typeMatch[2];
      if (kind !== 'type' || /=|\{/u.test(trimmed)) {
        pushSymbol(typeMatch[3], kind, i, {
          exported: Boolean(typeMatch[1]),
          endLine: trimmed.includes('{') ? estimateBraceEndLine(lines, i) : undefined
        });
        continue;
      }
    }

    const fnMatch = /^(export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\(/u.exec(trimmed);
    if (fnMatch) {
      pushSymbol(fnMatch[2], 'function', i, {
        exported: Boolean(fnMatch[1]),
        endLine: trimmed.includes('{') ? estimateBraceEndLine(lines, i) : undefined
      });
      continue;
    }

    const varMatch = /^(export\s+)?(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(.*)$/u.exec(trimmed);
    if (varMatch && !/^\s{4,}/u.test(line)) {
      const rhs = varMatch[4];
      const isFn = /^(?:async\s+)?(?:<[^>]*>\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/u.test(rhs)
        || /^(?:async\s+)?function\b/u.test(rhs);
      pushSymbol(varMatch[3], isFn ? 'function' : varMatch[2], i, {
        exported: Boolean(varMatch[1]),
        endLine: isFn && trimmed.includes('{') ? estimateBraceEndLine(lines, i) : undefined
      });
      continue;
    }

    const methodMatch = /^(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^{;=]+)?\{/u.exec(trimmed);
    if (methodMatch && /^\s{2,8}/u.test(line) && !CONTROL_KEYWORDS.has(methodMatch[1])) {
      pushSymbol(methodMatch[1], 'method', i, {
        exported: false,
        endLine: estimateBraceEndLine(lines, i)
      });
    }
  }

  return { symbols, imports };
};

export function extractCodeStructure(content, filePath = '', {
  maxSymbols = DEFAULT_MAX_SYMBOLS,
  maxImports = DEFAULT_MAX_IMPORTS
} = {}) {
  const text = String(content ?? '');
  const lines = text.split(/\r?\n/u);
  const language = detectLanguage(filePath);
  const safeMaxSymbols = Math.max(1, Math.min(200, Math.trunc(maxSymbols) || DEFAULT_MAX_SYMBOLS));
  const safeMaxImports = Math.max(0, Math.min(100, Math.trunc(maxImports) || DEFAULT_MAX_IMPORTS));

  if (language === 'javascript') {
    const astResult = extractAcornJsStructure(text, lines, {
      maxSymbols: safeMaxSymbols,
      maxImports: safeMaxImports
    });
    if (astResult) {
      return {
        language,
        totalLines: lines.length,
        symbols: astResult.symbols,
        imports: astResult.imports
      };
    }
  }

  const regexResult = extractRegexStructure(lines, language, {
    maxSymbols: safeMaxSymbols,
    maxImports: safeMaxImports
  });
  return {
    language,
    totalLines: lines.length,
    symbols: regexResult.symbols,
    imports: regexResult.imports
  };
}

export function findSymbolDefinitions(structure, symbolQuery) {
  const symbols = Array.isArray(structure?.symbols) ? structure.symbols : [];
  const raw = String(symbolQuery ?? '').trim();
  if (!raw || !symbols.length) return [];
  const lower = raw.toLowerCase();
  const isDeclaration = (sym) => sym.kind !== 'export';

  const exact = [];
  const exactInsensitive = [];
  const prefix = [];
  const substring = [];

  for (const sym of symbols) {
    const name = String(sym?.name ?? '');
    const nameLower = name.toLowerCase();
    if (name === raw) exact.push(sym);
    else if (nameLower === lower) exactInsensitive.push(sym);
    else if (nameLower.startsWith(lower)) prefix.push(sym);
    else if (nameLower.includes(lower)) substring.push(sym);
  }

  const sortBucket = (bucket) => bucket.sort((a, b) =>
    Number(isDeclaration(b)) - Number(isDeclaration(a)) || (a.line - b.line));

  return [
    ...sortBucket(exact),
    ...sortBucket(exactInsensitive),
    ...sortBucket(prefix),
    ...sortBucket(substring)
  ];
}

const WORKSPACE_IMPORT_EXTENSIONS = Object.freeze([
  '.ts', '.tsx', '.mts', '.cts', '.ets', '.mjs', '.js', '.cjs', '.jsx', '.py', '.rs', '.go', '.json', '.json5'
]);
const WORKSPACE_INDEX_FILES = Object.freeze([
  '/index.ts', '/index.tsx', '/index.ets', '/index.mjs', '/index.js'
]);

const normalizePosixSegments = (parts) => {
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join('/');
};

/**
 * Resolve a relative import specifier (JS/TS/ArkTS `./` or `../`, or Python
 * dotted relative module like `.utils` / `..core.helpers`) against a set of
 * authorized workspace-relative POSIX paths. Returns undefined for external
 * packages or paths escaping the workspace root.
 */
export function resolveWorkspaceImportPath(fromPath, specifier, candidatePathsSet) {
  if (!candidatePathsSet || typeof candidatePathsSet.has !== 'function') return undefined;
  const spec = String(specifier ?? '').trim().replaceAll('\\', '/');
  if (!spec) return undefined;
  const fromClean = String(fromPath ?? '').replaceAll('\\', '/').replace(/^\.\//u, '');
  const slashIdx = fromClean.lastIndexOf('/');
  const baseDir = slashIdx >= 0 ? fromClean.slice(0, slashIdx) : '';
  const baseParts = baseDir ? baseDir.split('/').filter(Boolean) : [];

  let normalized;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    normalized = normalizePosixSegments(baseParts.concat(spec.split('/')));
  } else if (spec.startsWith('.') && /\.pyi?$/iu.test(fromClean)) {
    const dotMatch = /^(\.+)(.*)$/u.exec(spec);
    if (!dotMatch) return undefined;
    const upLevels = Math.max(0, dotMatch[1].length - 1);
    if (upLevels > baseParts.length) return undefined;
    const targetParts = baseParts.slice(0, baseParts.length - upLevels);
    const modTail = dotMatch[2] ? dotMatch[2].split('.').filter(Boolean) : [];
    normalized = normalizePosixSegments(targetParts.concat(modTail));
  } else {
    return undefined;
  }
  if (!normalized) return undefined;

  const probes = [normalized];
  if (/\.(?:js|jsx|mjs|cjs)$/iu.test(normalized)) {
    const stem = normalized.replace(/\.(?:js|jsx|mjs|cjs)$/iu, '');
    for (const ext of ['.ts', '.tsx', '.mts', '.cts', '.ets']) probes.push(`${stem}${ext}`);
  }
  for (const ext of WORKSPACE_IMPORT_EXTENSIONS) {
    probes.push(`${normalized}${ext}`);
  }
  for (const idxFile of WORKSPACE_INDEX_FILES) {
    probes.push(`${normalized}${idxFile}`);
  }
  if (/\.pyi?$/iu.test(fromClean)) {
    probes.push(`${normalized}/__init__.py`);
  }

  for (const probe of probes) {
    if (candidatePathsSet.has(probe)) return probe;
  }
  return undefined;
}

const escapeRegexLocal = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const PURE_COMMENT_LINE_RE = /^(?:\/\/|#(?![\[!])|\/\*|\*(?:\s|$|\/)|<!--)/u;

/**
 * Locate identifier-bounded occurrences of `symbolName` in a single source
 * file, skipping pure comment lines and classifying each 1-based line as
 * `definition`, `import`, or `call_or_ref` via extractCodeStructure().
 */
export function classifySymbolOccurrencesInContent(content, symbolName, filePath = '', { maxHits = 20 } = {}) {
  const symbol = String(symbolName ?? '').trim();
  const text = String(content ?? '');
  if (!symbol || !text || !/^[A-Za-z0-9_$.]+$/u.test(symbol)) return [];
  const safeMax = Math.max(1, Math.min(100, Math.trunc(maxHits) || 20));
  const needleRe = new RegExp(`(?<![A-Za-z0-9_$])${escapeRegexLocal(symbol)}(?![A-Za-z0-9_$])`, 'u');
  if (!needleRe.test(text)) return [];

  const structure = extractCodeStructure(text, filePath, { maxSymbols: 200, maxImports: 80 });
  const defLines = new Set();
  for (const sym of structure.symbols) {
    if (sym?.name === symbol && sym.kind !== 'export' && Number.isInteger(sym.line)) {
      defLines.add(sym.line);
    }
  }
  const importLines = new Set();
  for (const imp of structure.imports) {
    if (Number.isInteger(imp?.line)) importLines.add(imp.line);
  }

  const lines = text.split(/\r?\n/u);
  const hits = [];
  for (let i = 0; i < lines.length && hits.length < safeMax; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || PURE_COMMENT_LINE_RE.test(trimmed)) continue;
    if (!needleRe.test(raw)) continue;
    const lineNum = i + 1;
    let kind = 'call_or_ref';
    if (defLines.has(lineNum)) {
      kind = 'definition';
    } else if (importLines.has(lineNum) || /^(?:import|export\s+(?:type\s+)?\{[^}]*\}\s+from|from\s+\S+\s+import|use\s+)/u.test(trimmed)) {
      kind = 'import';
    }
    hits.push({
      line: lineNum,
      kind,
      preview: cleanInline(trimmed, 160)
    });
  }
  return hits;
}
