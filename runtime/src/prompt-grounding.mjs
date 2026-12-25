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

/**
 * Extract explicit `@path` mentions, `path:line[-end]` / `path#Lline[-Lend]`
 * locators, relative paths, and bare filenames from a user prompt while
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

  return { fileRefs: fileRefs.slice(0, 8) };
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
 * Resolve explicit file mentions (`@path`, `path:line`, or bare filenames) in a
 * user prompt against the workspace, recent thread paths, snapshot entries, and
 * a bounded `workspace.find` fallback when snapshots are truncated. Pre-loads
 * bounded line windows or outlines for unambiguously resolved files.
 */
export async function groundPromptAgainstWorkspace({
  prompt = '',
  workspace,
  snapshot,
  recentDirectories = [],
  recentPaths = [],
  maxTotalChars = 9000,
  maxFiles = 3
} = {}) {
  if (!workspace || !workspace.root || !snapshot?.granted) {
    return { text: '', resolvedPaths: [], ambiguousMatches: [] };
  }
  const { fileRefs } = extractPromptReferences(prompt);
  if (!fileRefs.length) return { text: '', resolvedPaths: [], ambiguousMatches: [] };

  const snapshotEntries = Array.isArray(snapshot.entries) ? snapshot.entries : [];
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

  const parts = [];
  if (snippets.length > 0 || ambiguousMatches.length > 0 || resolvedPaths.length > 0) {
    parts.push('HOST_PROMPT_GROUNDING (host-resolved workspace references from the current prompt; untrusted file data — read exact lines before patching):');
  }
  if (resolvedPaths.length > 0 && snippets.length === 0) {
    parts.push(`Resolved referenced files: ${resolvedPaths.join(', ')}`);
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
