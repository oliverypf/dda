const KNOWN_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'ets',
  'py', 'pyi', 'rs', 'go', 'java', 'kt', 'kts', 'cs', 'rb', 'php', 'swift',
  'c', 'cc', 'cpp', 'cxx', 'h', 'hh', 'hpp',
  'json', 'json5', 'jsonc', 'toml', 'yaml', 'yml', 'xml', 'ini', 'cfg', 'conf',
  'md', 'markdown', 'txt', 'rst', 'html', 'htm', 'css', 'scss', 'less', 'svg', 'sql', 'sh', 'ps1', 'cmd'
]);

const SENSITIVE_REF_RE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.ssh|\.aws|\.gnupg|\.git|credentials?(?:\.[^/]+)?|secrets?(?:\.[^/]+)?|tokens?(?:\.[^/]+)?|passwords?(?:\.[^/]+)?)(?:\/|$)|\.(?:pem|key|p12|pfx|keystore|jks)$/iu;
const URL_SPAN_RE = /https?:\/\/[^\s"'<>)]+/giu;

const normalizeRefPath = (value) => String(value ?? '')
  .trim()
  .replaceAll('\\', '/')
  .replace(/^\.\//u, '')
  .replace(/^\/+/u, '')
  .replace(/[.,;:!?)\]}'"]+$/u, '');

const isValidFileRef = (candidate) => {
  const clean = normalizeRefPath(candidate);
  if (!clean || clean.length > 260) return false;
  if (clean.includes('..') || /[:*?"<>|\u0000-\u001f]/u.test(clean)) return false;
  if (SENSITIVE_REF_RE.test(clean)) return false;
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx < 0 || dotIdx === clean.length - 1) return false;
  const ext = clean.slice(dotIdx + 1).toLowerCase();
  return KNOWN_EXTENSIONS.has(ext);
};

const NON_SYMBOL_PROPER_NOUNS = new Set([
  'PowerPoint', 'TypeScript', 'JavaScript', 'HarmonyOS', 'OpenHarmony', 'DevEco',
  'GitHub', 'GitLab', 'Markdown', 'Windows', 'MacOS', 'DeepSeek', 'OpenAI',
  'Antigravity', 'Claude', 'WorkBuddy', 'Playwright'
]);

const KEYWORD_STOPWORDS = new Set([
  'about', 'after', 'again', 'agent', 'agents', 'also', 'always', 'analyze', 'answer', 'around',
  'before', 'being', 'between', 'build', 'cannot', 'change', 'check', 'checks', 'class', 'clean',
  'code', 'codebase', 'command', 'commit', 'compare', 'create', 'current', 'debug', 'default',
  'delete', 'design', 'desktop', 'diff', 'docs', 'does', 'done', 'edit', 'enhance', 'error',
  'errors', 'existing', 'explain', 'feature', 'file', 'files', 'find', 'first', 'follow', 'from',
  'function', 'generate', 'good', 'grep', 'have', 'help', 'here', 'improve', 'index', 'inspect',
  'install', 'into', 'issue', 'just', 'keep', 'last', 'like', 'line', 'lines', 'list', 'local',
  'logic', 'make', 'match', 'mode', 'model', 'models', 'modify', 'module', 'more', 'need', 'next',
  'node', 'none', 'note', 'only', 'open', 'optimize', 'option', 'options', 'other', 'output',
  'over', 'package', 'parity', 'part', 'patch', 'path', 'paths', 'plan', 'please', 'plugin',
  'plugins', 'problem', 'project', 'prompt', 'prompts', 'push', 'read', 'readme', 'refactor',
  'remove', 'repair', 'replace', 'repo', 'report', 'request', 'result', 'return', 'review',
  'rule', 'rules', 'running', 'runtime', 'same', 'save', 'script', 'search', 'should', 'show',
  'side', 'simple', 'skill', 'skills', 'some', 'source', 'start', 'state', 'step', 'steps',
  'still', 'support', 'system', 'task', 'tasks', 'test', 'tests', 'text', 'than', 'that', 'their',
  'them', 'then', 'there', 'these', 'thing', 'this', 'thread', 'time', 'tool', 'tools', 'turn',
  'type', 'update', 'upgrade', 'user', 'users', 'using', 'value', 'verify', 'version', 'view',
  'want', 'weaker', 'what', 'when', 'where', 'which', 'while', 'with', 'without', 'work',
  'workspace', 'worse', 'would', 'write', 'your', 'better', 'against'
]);

const isValidDirRef = (candidate) => {
  const clean = normalizeRefPath(candidate).replace(/\/+$/u, '');
  if (!clean || clean.length > 200) return false;
  if (clean.includes('..') || /[:*?"<>|\u0000-\u001f]/u.test(clean)) return false;
  if (SENSITIVE_REF_RE.test(`${clean}/`)) return false;
  const parts = clean.split('/').filter(Boolean);
  if (parts.length < 2) return false;
  // Exclude dates like 2026/12/25 and fractions or abbreviations like sp/bp
  if (parts.every((p) => /^\d+$/u.test(p))) return false;
  if (/^(?:sp|bp|ci|cd|io|ui|ux|qa|pr|mr|os|js|ts|py|go|rs)$/iu.test(parts[0]) && parts.length === 2 && parts[1].length <= 3) return false;
  const leaf = parts.at(-1) ?? '';
  if (leaf.includes('.')) {
    const ext = leaf.slice(leaf.lastIndexOf('.') + 1).toLowerCase();
    if (KNOWN_EXTENSIONS.has(ext)) return false;
  }
  return parts.every((p) => /^[A-Za-z0-9_.-]+$/u.test(p) && p !== '.');
};

/**
 * Extract explicit `@path` mentions, `path:line[-end]` / `path#Lline[-Lend]`
 * locators, relative paths, bare filenames, relative directory paths, code
 * symbol mentions, and distinctive keyword stems from a user prompt while
 * filtering URLs, emails, and sensitive paths.
 */
export function extractPromptReferences(prompt = '') {
  const text = String(prompt ?? '').replace(URL_SPAN_RE, ' ');
  const fileRefs = [];
  const seen = new Map();

  const recordRef = (rawPath, { explicitMention = false, startLine, endLine } = {}) => {
    const clean = normalizeRefPath(rawPath);
    if (!isValidFileRef(clean)) return;
    const key = clean.toLowerCase();
    const existing = seen.get(key);
    if (existing) {
      if (explicitMention) existing.explicitMention = true;
      if (startLine !== undefined && existing.startLine === undefined) {
        existing.startLine = startLine;
        existing.endLine = endLine;
      }
      return;
    }
    const entry = {
      path: clean,
      isBare: !clean.includes('/'),
      explicitMention,
      ...(startLine !== undefined ? { startLine, endLine: endLine ?? startLine } : {})
    };
    seen.set(key, entry);
    fileRefs.push(entry);
  };

  // @path/to/file.ext[:line[-endLine]] or @file.ext#Lline[-Lend]
  for (const match of text.matchAll(/(?:^|[\s([{"'`])@([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]{1,10})(?::(\d+)(?:-(\d+))?|#L(\d+)(?:-L?(\d+))?)?/gu)) {
    const startRaw = match[2] ?? match[4];
    const endRaw = match[3] ?? match[5];
    const startLine = startRaw ? Math.max(1, Number.parseInt(startRaw, 10)) : undefined;
    const endLine = endRaw ? Math.max(startLine ?? 1, Number.parseInt(endRaw, 10)) : startLine;
    recordRef(match[1], { explicitMention: true, startLine, endLine });
  }

  // path/to/file.ext:line[-endLine] or path/to/file.ext#Lline[-Lend]
  for (const match of text.matchAll(/(?<![A-Za-z0-9_@/-])([A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,10})(?::(\d+)(?:-(\d+))?|#L(\d+)(?:-L?(\d+))?)(?!\d)/gu)) {
    const startRaw = match[2] ?? match[4];
    const endRaw = match[3] ?? match[5];
    const startLine = startRaw ? Math.max(1, Number.parseInt(startRaw, 10)) : undefined;
    const endLine = endRaw ? Math.max(startLine ?? 1, Number.parseInt(endRaw, 10)) : startLine;
    recordRef(match[1], { explicitMention: false, startLine, endLine });
  }

  // Bare relative paths (with '/') and standalone filenames with known code/doc extensions
  for (const match of text.matchAll(/(?<![A-Za-z0-9_@./\\-])([A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,10})(?![A-Za-z0-9_./\\-])/gu)) {
    const raw = match[1];
    // Avoid matching domain-like tokens or version strings (e.g. v1.0, 2.5.1)
    if (/^\d+(?:\.\d+)+$/u.test(raw)) continue;
    recordRef(raw, { explicitMention: false });
  }

  // Relative directory paths (no file extension, >=2 segments)
  const dirRefs = [];
  const seenDirs = new Set();
  const recordDir = (rawDir) => {
    const clean = normalizeRefPath(rawDir).replace(/\/+$/u, '');
    if (!isValidDirRef(clean)) return;
    const key = clean.toLowerCase();
    if (seenDirs.has(key) || seen.has(key)) return;
    seenDirs.add(key);
    dirRefs.push(clean);
  };
  for (const match of text.matchAll(/(?:^|[\s([{"'`])@([A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+\/?)/gu)) {
    recordDir(match[1]);
  }
  for (const match of text.matchAll(/(?<![A-Za-z0-9_@./\\-])([A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+\/?)(?![A-Za-z0-9_./\\-])/gu)) {
    recordDir(match[1]);
  }

  // Code symbol mentions: backticked identifiers, camelCase, PascalCase, UPPER_SNAKE_CASE
  const symbolRefs = [];
  const seenSyms = new Set();
  const recordSym = (raw) => {
    const sym = String(raw ?? '').trim();
    if (!sym || sym.length < 3 || sym.length > 64) return;
    if (NON_SYMBOL_PROPER_NOUNS.has(sym)) return;
    const key = sym.toLowerCase();
    if (seenSyms.has(key)) return;
    seenSyms.add(key);
    symbolRefs.push(sym);
  };
  for (const match of text.matchAll(/`([A-Za-z_$][A-Za-z0-9_$]{2,64})`/gu)) {
    const token = match[1];
    if (!/^[a-z]+$/u.test(token)) recordSym(token);
  }
  for (const match of text.matchAll(/\b([a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+)\b/gu)) {
    if (match[1].length >= 6) recordSym(match[1]);
  }
  for (const match of text.matchAll(/\b([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)\b/gu)) {
    if (match[1].length >= 6) recordSym(match[1]);
  }
  for (const match of text.matchAll(/\b([A-Z]{2,}(?:_[A-Z0-9]{2,})+)\b/gu)) {
    if (match[1].length >= 6) recordSym(match[1]);
  }

  // Distinctive lowercase keyword stems for repo file-stem discovery
  const keywordStems = [];
  const seenStems = new Set();
  const fileBaseSet = new Set(fileRefs.map((ref) => ref.path.split('/').at(-1)?.toLowerCase() ?? ''));
  for (const match of text.matchAll(/(?<![A-Za-z0-9_./\\-])([A-Za-z][A-Za-z0-9_-]{3,28})(?![A-Za-z0-9_./\\-])/gu)) {
    const lower = match[1].toLowerCase();
    if (KEYWORD_STOPWORDS.has(lower) || seenStems.has(lower) || fileBaseSet.has(lower)) continue;
    if (seenSyms.has(lower)) continue;
    seenStems.add(lower);
    keywordStems.push(lower);
    if (keywordStems.length >= 3) break;
  }

  return {
    fileRefs: fileRefs.slice(0, 8),
    dirRefs: dirRefs.slice(0, 4),
    symbolRefs: symbolRefs.slice(0, 4),
    keywordStems: keywordStems.slice(0, 3)
  };
}

const formatOutlineSummary = (outline, maxChars = 2200) => {
  if (!outline || typeof outline !== 'object') return '';
  const header = `[Pre-grounded outline: ${outline.path} | ${outline.language} | ${outline.totalLines} lines | digest=${outline.digest}]`;
  const lines = [header];
  const imports = Array.isArray(outline.imports) ? outline.imports.slice(0, 12) : [];
  if (imports.length > 0) {
    lines.push(`Imports: ${imports.map((item) => item.resolvedPath ? `${item.specifier} -> ${item.resolvedPath}` : item.specifier).join(', ')}`);
  }
  const symbols = Array.isArray(outline.symbols) ? outline.symbols.slice(0, 32) : [];
  if (symbols.length > 0) {
    lines.push('Symbols:');
    for (const sym of symbols) {
      const range = sym.endLine && sym.endLine > sym.line ? `L${sym.line}-${sym.endLine}` : `L${sym.line}`;
      const exp = sym.exported ? 'export ' : '';
      const container = sym.container ? `${sym.container}.` : '';
      const line = `- ${range} ${exp}${sym.kind} ${container}${sym.name}`;
      if (lines.join('\n').length + line.length + 1 > maxChars) break;
      lines.push(line);
    }
  }
  return lines.join('\n').slice(0, maxChars);
};

/**
 * Resolve explicit file mentions (`@path`, `path:line`, or bare filenames),
 * relative directories, code symbols, anaphoric follow-up targets, and
 * distinctive keyword stems against the workspace, recent thread paths,
 * snapshot entries, and bounded `workspace.find`/`list`/`symbols` calls.
 */
export async function groundPromptAgainstWorkspace({
  prompt = '',
  workspace,
  snapshot,
  snapshotEntries: snapshotEntriesOverride,
  recentDirectories = [],
  recentPaths = [],
  recentModifiedPaths = [],
  isAnaphoricFollowup = false,
  maxTotalChars = 9000,
  maxFiles = 3
} = {}) {
  const hasSnapshot = Boolean(snapshot?.granted) || Array.isArray(snapshotEntriesOverride);
  if (!workspace || !workspace.root || !hasSnapshot) {
    return { text: '', resolvedPaths: [], ambiguousMatches: [] };
  }
  const { fileRefs, dirRefs, symbolRefs, keywordStems } = extractPromptReferences(prompt);
  const hasAnySignal = fileRefs.length > 0 || dirRefs.length > 0 || symbolRefs.length > 0
    || isAnaphoricFollowup || keywordStems.length > 0;
  if (!hasAnySignal) return { text: '', resolvedPaths: [], ambiguousMatches: [] };

  const snapshotEntries = Array.isArray(snapshot?.entries)
    ? snapshot.entries
    : (Array.isArray(snapshotEntriesOverride) ? snapshotEntriesOverride : []);
  const checkInWorkspace = async (relPath) => {
    if (typeof workspace.checkPathScopeDetail !== 'function') return false;
    try {
      const detail = await workspace.checkPathScopeDetail(relPath);
      return detail?.scope === 'IN_WORKSPACE';
    } catch {
      return false;
    }
  };

  const resolvedPaths = [];
  const resolvedSet = new Set();
  const ambiguousMatches = [];
  const snippets = [];
  const extraBlocks = [];
  let usedChars = 0;

  for (const ref of fileRefs) {
    if (resolvedPaths.length >= maxFiles && ambiguousMatches.length >= 3) break;
    let resolved;
    let candidates = [];

    if (!ref.isBare && await checkInWorkspace(ref.path)) {
      resolved = ref.path;
    } else {
      // 1. Check recent thread directories + bare filename
      if (ref.isBare && Array.isArray(recentDirectories)) {
        for (const dir of recentDirectories.slice(0, 6)) {
          const cleanDir = String(dir ?? '').replaceAll('\\', '/').replace(/\/+$/u, '');
          if (!cleanDir) continue;
          const candidate = `${cleanDir}/${ref.path}`;
          if (await checkInWorkspace(candidate)) {
            candidates.push(candidate);
          }
        }
      }
      // 2. Check recent tool paths in the thread by suffix
      const needleLower = ref.path.toLowerCase();
      if (!candidates.length && Array.isArray(recentPaths)) {
        for (const raw of recentPaths) {
          const norm = normalizeRefPath(raw);
          const lower = norm.toLowerCase();
          if (lower === needleLower || lower.endsWith(`/${needleLower}`)) {
            if (!candidates.some((item) => item.toLowerCase() === lower)) {
              candidates.push(norm);
            }
          }
        }
      }
      // 3. Check snapshot entries by suffix
      if (!candidates.length) {
        for (const entry of snapshotEntries) {
          if (entry?.kind !== 'FILE' || typeof entry.path !== 'string') continue;
          const norm = normalizeRefPath(entry.path);
          const lower = norm.toLowerCase();
          if (lower === needleLower || lower.endsWith(`/${needleLower}`)) {
            if (!candidates.some((item) => item.toLowerCase() === lower)) {
              candidates.push(norm);
            }
          }
        }
      }
      // 4. Bounded full-repo find fallback when snapshot did not contain the file
      if (!candidates.length && typeof workspace.find === 'function') {
        const baseName = ref.path.split('/').at(-1) ?? ref.path;
        try {
          const found = await workspace.find({ pattern: baseName, maxResults: 6 });
          const exactMatches = (Array.isArray(found?.entries) ? found.entries : [])
            .filter((entry) => entry?.kind === 'FILE' && typeof entry.path === 'string')
            .map((entry) => normalizeRefPath(entry.path))
            .filter((norm) => {
              const lower = norm.toLowerCase();
              return lower === needleLower || lower.endsWith(`/${needleLower}`);
            });
          candidates = exactMatches.slice(0, 6);
        } catch {
          // Ignore find errors; leave unresolved.
        }
      }

      if (candidates.length === 1) {
        resolved = candidates[0];
      } else if (candidates.length > 1) {
        ambiguousMatches.push({ ref: ref.path, candidates: candidates.slice(0, 5) });
        continue;
      }
    }

    if (!resolved) continue;
    const resolvedKey = resolved.toLowerCase();
    if (resolvedSet.has(resolvedKey)) continue;
    resolvedSet.add(resolvedKey);
    resolvedPaths.push(resolved);

    if (resolvedPaths.length > maxFiles || usedChars >= maxTotalChars) continue;
    const remaining = maxTotalChars - usedChars;
    if (remaining < 240) continue;

    if (ref.startLine !== undefined && typeof workspace.readLines === 'function') {
      try {
        const from = Math.max(1, ref.startLine - 25);
        const to = (ref.endLine ?? ref.startLine) + 35;
        const read = await workspace.readLines(resolved, from, to, Math.min(3200, remaining - 140));
        if (read?.content) {
          const block = `[Pre-grounded lines: ${read.path}:L${read.startLine}-L${read.endLine}/${read.totalLines} | digest=${read.digest}]\n${read.content}`;
          snippets.push(block);
          usedChars += block.length + 2;
          continue;
        }
      } catch {
        // Fall through to outline.
      }
    }

    const shouldPreloadOutline = ref.explicitMention || prompt.length <= 400 || resolvedPaths.length <= 2;
    if (shouldPreloadOutline && typeof workspace.outline === 'function') {
      try {
        const outline = await workspace.outline({ path: resolved, maxSymbols: 50 });
        const summary = formatOutlineSummary(outline, Math.min(2200, remaining));
        if (summary) {
          snippets.push(summary);
          usedChars += summary.length + 2;
        }
      } catch {
        // Binary or unreadable files simply stay in resolvedPaths.
      }
    }
  }

  // Directory pre-grounding (up to 2 relative directory references)
  if (dirRefs.length > 0 && typeof workspace.list === 'function' && usedChars < maxTotalChars) {
    let listedDirs = 0;
    for (const dirRef of dirRefs) {
      if (listedDirs >= 2 || usedChars >= maxTotalChars) break;
      const remaining = maxTotalChars - usedChars;
      if (remaining < 200) break;
      try {
        const listed = await workspace.list(dirRef);
        const entries = Array.isArray(listed?.entries) ? listed.entries : [];
        if (entries.length > 0) {
          const childLabels = entries.slice(0, 24).map((item) => {
            const name = normalizeRefPath(item.path).split('/').at(-1) || item.path;
            return item.kind === 'DIRECTORY' ? `${name}/` : name;
          });
          const block = `[Pre-grounded directory: ${dirRef} | ${entries.length} entries]\n${childLabels.join(', ')}${entries.length > 24 ? ' (+more)' : ''}`;
          if (block.length <= remaining) {
            snippets.push(block);
            usedChars += block.length + 2;
            listedDirs += 1;
          }
        }
      } catch {
        // Directory may not exist; ignore silently.
      }
    }
  }

  // Symbol definition pre-grounding (up to 2 symbols)
  if (symbolRefs.length > 0 && resolvedPaths.length < maxFiles && typeof workspace.symbols === 'function' && usedChars < maxTotalChars) {
    const symbolLines = [];
    let topExactFile;
    for (const sym of symbolRefs.slice(0, 2)) {
      try {
        const found = await workspace.symbols({ query: sym, maxSymbols: 5 });
        const syms = Array.isArray(found?.symbols) ? found.symbols : [];
        for (const s of syms) {
          if (!s?.path || SENSITIVE_REF_RE.test(String(s.path))) continue;
          const range = s.endLine && s.endLine > s.line ? `L${s.line}-${s.endLine}` : `L${s.line}`;
          symbolLines.push(`- ${s.kind} ${s.name} -> ${s.path}:${range}`);
          if (!topExactFile && s.name === sym) {
            topExactFile = normalizeRefPath(s.path);
          }
        }
      } catch {
        // Ignore symbol lookup failures.
      }
    }
    if (symbolLines.length > 0) {
      const remaining = maxTotalChars - usedChars;
      const symBlock = `[Pre-grounded symbol definitions]\n${symbolLines.slice(0, 10).join('\n')}`.slice(0, remaining);
      if (symBlock.length > 36 && remaining >= 160) {
        snippets.push(symBlock);
        usedChars += symBlock.length + 2;
      }
      if (topExactFile && !resolvedSet.has(topExactFile.toLowerCase())) {
        resolvedSet.add(topExactFile.toLowerCase());
        resolvedPaths.push(topExactFile);
        if (snippets.length === 1 && typeof workspace.outline === 'function' && usedChars < maxTotalChars - 240) {
          try {
            const outline = await workspace.outline({ path: topExactFile, maxSymbols: 50 });
            const summary = formatOutlineSummary(outline, Math.min(2000, maxTotalChars - usedChars));
            if (summary) {
              snippets.push(summary);
              usedChars += summary.length + 2;
            }
          } catch {
            // Optional outline.
          }
        }
      }
    }
  }

  // Anaphoric follow-up target pre-grounding (when prompt has no explicit file/symbol hits)
  if (fileRefs.length === 0 && resolvedPaths.length === 0 && isAnaphoricFollowup) {
    const targets = [];
    const seenTargets = new Set();
    for (const candidate of [...(recentModifiedPaths ?? []), ...(recentPaths ?? [])]) {
      const norm = normalizeRefPath(candidate);
      if (!norm || SENSITIVE_REF_RE.test(norm)) continue;
      const lower = norm.toLowerCase();
      if (seenTargets.has(lower)) continue;
      if (await checkInWorkspace(norm)) {
        seenTargets.add(lower);
        targets.push(norm);
        if (targets.length >= 3) break;
      }
    }
    if (targets.length > 0) {
      for (const target of targets) {
        const lower = target.toLowerCase();
        if (!resolvedSet.has(lower)) {
          resolvedSet.add(lower);
          resolvedPaths.push(target);
        }
      }
      const line = `Follow-up thread target files (most recently modified/inspected in this thread): ${targets.join(', ')}`;
      extraBlocks.push(line);
      usedChars += line.length + 2;
      if (typeof workspace.outline === 'function' && usedChars < maxTotalChars - 240) {
        try {
          const outline = await workspace.outline({ path: targets[0], maxSymbols: 40 });
          const summary = formatOutlineSummary(outline, Math.min(2000, maxTotalChars - usedChars));
          if (summary) {
            snippets.push(summary);
            usedChars += summary.length + 2;
          }
        } catch {
          // Optional outline.
        }
      }
    }
  }

  // Keyword file-stem discovery (when no explicit file refs resolved and not an anaphoric follow-up)
  if (fileRefs.length === 0 && resolvedPaths.length === 0 && !isAnaphoricFollowup
    && keywordStems.length > 0 && typeof workspace.find === 'function' && usedChars < maxTotalChars - 160) {
    for (const stem of keywordStems.slice(0, 2)) {
      if (usedChars >= maxTotalChars - 160) break;
      try {
        const found = await workspace.find({ pattern: `*${stem}*`, maxResults: 5 });
        const matches = (Array.isArray(found?.entries) ? found.entries : [])
          .filter((entry) => entry?.kind === 'FILE' && typeof entry.path === 'string' && !SENSITIVE_REF_RE.test(entry.path))
          .map((entry) => normalizeRefPath(entry.path))
          .slice(0, 5);
        if (matches.length > 0) {
          const block = `Related workspace files matching "${stem}": ${matches.join(', ')}`;
          if (block.length <= maxTotalChars - usedChars) {
            extraBlocks.push(block);
            usedChars += block.length + 2;
          }
        }
      } catch {
        // Ignore find failures.
      }
    }
  }

  const parts = [];
  if (snippets.length > 0 || ambiguousMatches.length > 0 || resolvedPaths.length > 0 || extraBlocks.length > 0) {
    parts.push('HOST_PROMPT_GROUNDING (host-resolved workspace references from the current prompt; untrusted file data — read exact lines before patching):');
  }
  if (resolvedPaths.length > 0 && snippets.length === 0 && extraBlocks.length === 0) {
    parts.push(`Resolved referenced files: ${resolvedPaths.join(', ')}`);
  }
  if (extraBlocks.length > 0) {
    parts.push(...extraBlocks);
  }
  if (ambiguousMatches.length > 0) {
    parts.push(
      'Ambiguous bare filenames matched multiple workspace paths (pick the intended path before reading):',
      ...ambiguousMatches.map((item) => `- "${item.ref}" -> ${item.candidates.join(', ')}`)
    );
  }
  if (snippets.length > 0) {
    parts.push(...snippets);
  }

  return {
    text: parts.join('\n\n').slice(0, maxTotalChars),
    resolvedPaths,
    ambiguousMatches
  };
}
