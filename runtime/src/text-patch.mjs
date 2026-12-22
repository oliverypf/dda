import { createHash } from 'node:crypto';

const MAX_REPLACEMENTS = 32;
export const MAX_PATCH_TEXT = 256 * 1024;
// A small replacement can target a larger file. Keep patch/diff payloads
// bounded separately from the executor's existing 1 MiB file-write ceiling.
export const MAX_PATCH_FILE_BYTES = 1024 * 1024;
export class TextPatchError extends Error {
  constructor(message, details = undefined) {
    super(message);
    this.name = 'TextPatchError';
    this.code = message.split(':', 1)[0];
    if (details !== undefined) this.details = details;
  }
}

const lineNumberAtOffset = (text, offset) => {
  let line = 1;
  for (let i = 0; i < offset; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
};

const MAX_REPORTED_MATCH_LINES = 16;
const MAX_NEAREST_SCAN_LINES = 15_000;
const MAX_NEAREST_MATCHES = 2;
const MAX_NEAREST_EXCERPT_LINES = 24;
const MAX_NEAREST_EXCERPT_CHARS = 1_200;
const MAX_NEAREST_LINE_CHARS = 200;

const digest = (value) => `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;

const splitLines = (value) => String(value).split(/(?<=\n)/u);

const compactWhitespace = (value) => String(value).trim().replace(/\s+/gu, ' ');

const extractTokens = (value, maxTokens = 64) => {
  const tokens = new Set();
  const matches = String(value).toLowerCase().match(/[a-z0-9_$]{3,}|[\u4e00-\u9fff]{2,}/gu);
  if (!matches) return tokens;
  for (const token of matches) {
    tokens.add(token);
    if (tokens.size >= maxTokens) break;
  }
  return tokens;
};

const tokenJaccard = (left, right) => {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }
  if (shared === 0) return 0;
  return shared / (left.size + right.size - shared);
};

const countExactMatches = (source, needle) => {
  let count = 0;
  const matchLines = [];
  let index = source.indexOf(needle);
  while (index >= 0) {
    count += 1;
    if (matchLines.length < MAX_REPORTED_MATCH_LINES) {
      matchLines.push(lineNumberAtOffset(source, index));
    }
    index = source.indexOf(needle, index + needle.length);
  }
  return { count, matchLines };
};

const detectUniformEol = (text) => {
  const hasCrlf = text.includes('\r\n');
  const withoutCrlf = hasCrlf ? text.replace(/\r\n/gu, '') : text;
  const hasBareLf = withoutCrlf.includes('\n');
  if (hasCrlf && !hasBareLf) return '\r\n';
  if (!hasCrlf && hasBareLf) return '\n';
  return null;
};

const convertEol = (text, targetEol) => {
  const lf = text.replace(/\r\n/gu, '\n');
  return targetEol === '\r\n' ? lf.replace(/\n/gu, '\r\n') : lf;
};

/**
 * Deterministically locate up to 2 closest line windows when an exact patch
 * fails with 0 matches, returning verbatim line-numbered excerpts so the model
 * can correct whitespace/minor drift without spending an extra read round.
 */
export const findNearestPatchMatches = (source, oldText) => {
  if (typeof source !== 'string' || typeof oldText !== 'string' || !source || !oldText) return [];
  const rawSourceLines = source.split(/\r?\n/u);
  if (rawSourceLines.length === 0 || rawSourceLines.length > MAX_NEAREST_SCAN_LINES) return [];

  const needleLines = oldText
    .split(/\r?\n/u)
    .map((line) => ({
      trim: line.trim(),
      compact: compactWhitespace(line),
      tokens: extractTokens(line, 24)
    }))
    .filter((entry) => entry.trim.length > 0);
  if (needleLines.length === 0) return [];

  const anchorCompacts = new Set(
    needleLines
      .filter((entry) => entry.compact.length >= 4)
      .slice(0, 16)
      .map((entry) => entry.compact)
  );
  const needleTokens = extractTokens(oldText, 64);
  const sourceMeta = rawSourceLines.map((line) => ({
    raw: line,
    trim: line.trim(),
    compact: compactWhitespace(line)
  }));

  const candidateHits = [];
  for (let i = 0; i < sourceMeta.length; i += 1) {
    const meta = sourceMeta[i];
    if (!meta.trim) continue;
    let hitScore = 0;
    if (anchorCompacts.has(meta.compact)) {
      hitScore = 3;
    } else if (needleTokens.size > 0) {
      const lineTokens = extractTokens(meta.raw, 24);
      let shared = 0;
      for (const token of lineTokens) {
        if (needleTokens.has(token)) shared += 1;
      }
      if (shared >= 2 || (needleTokens.size === 1 && shared === 1)) {
        hitScore = shared / Math.max(1, Math.min(needleTokens.size, 8));
      }
    }
    if (hitScore > 0) candidateHits.push({ lineIndex: i, hitScore });
  }
  if (candidateHits.length === 0) return [];

  candidateHits.sort((a, b) => b.hitScore - a.hitScore || a.lineIndex - b.lineIndex);
  const halfSpan = Math.max(2, Math.min(10, Math.ceil(needleLines.length / 2) + 1));
  const selectedCenters = [];
  for (const hit of candidateHits) {
    if (selectedCenters.some((c) => Math.abs(c - hit.lineIndex) <= halfSpan)) continue;
    selectedCenters.push(hit.lineIndex);
    if (selectedCenters.length >= 24) break;
  }

  const scoredWindows = [];
  const evalSpan = Math.min(MAX_NEAREST_EXCERPT_LINES, Math.max(needleLines.length + 4, 6));
  const beforePad = Math.floor(evalSpan / 2);
  for (const center of selectedCenters) {
    const start = Math.max(0, center - beforePad);
    const end = Math.min(sourceMeta.length - 1, start + evalSpan - 1);
    const windowLines = sourceMeta.slice(start, end + 1);
    const windowTokenCache = windowLines.map((item) => extractTokens(item.raw, 24));

    let totalLineScore = 0;
    let bestFirstIdx = end;
    let bestLastIdx = start;
    for (const needle of needleLines) {
      let best = 0;
      let bestIdx = -1;
      for (let offset = 0; offset < windowLines.length; offset += 1) {
        const candidate = windowLines[offset];
        if (!candidate.trim) continue;
        let s = 0;
        if (candidate.trim === needle.trim) s = 1;
        else if (candidate.compact === needle.compact) s = 0.9;
        else s = tokenJaccard(needle.tokens, windowTokenCache[offset]) * 0.75;
        if (s > best) {
          best = s;
          bestIdx = start + offset;
          if (best === 1) break;
        }
      }
      totalLineScore += best;
      if (best >= 0.45 && bestIdx >= 0) {
        if (bestIdx < bestFirstIdx) bestFirstIdx = bestIdx;
        if (bestIdx > bestLastIdx) bestLastIdx = bestIdx;
      }
    }
    const score = totalLineScore / needleLines.length;
    if (score < 0.4) continue;

    const clipStart = Math.max(0, (bestFirstIdx <= bestLastIdx ? bestFirstIdx : center) - 2);
    const clipEnd = Math.min(
      sourceMeta.length - 1,
      Math.max(bestFirstIdx <= bestLastIdx ? bestLastIdx : center, clipStart) + 2,
      clipStart + MAX_NEAREST_EXCERPT_LINES - 1
    );
    scoredWindows.push({ start: clipStart, end: clipEnd, score });
  }

  scoredWindows.sort((a, b) => b.score - a.score || a.start - b.start);
  const picked = [];
  for (const win of scoredWindows) {
    if (picked.some((existing) => win.start <= existing.end && win.end >= existing.start)) continue;
    const formattedLines = [];
    let chars = 0;
    let actualEnd = win.start;
    for (let idx = win.start; idx <= win.end; idx += 1) {
      const rawLine = sourceMeta[idx].raw;
      const clipped = rawLine.length > MAX_NEAREST_LINE_CHARS
        ? `${rawLine.slice(0, MAX_NEAREST_LINE_CHARS)}...`
        : rawLine;
      const rendered = `${idx + 1}| ${clipped}`;
      if (chars + rendered.length + 1 > MAX_NEAREST_EXCERPT_CHARS && formattedLines.length > 0) break;
      formattedLines.push(rendered);
      chars += rendered.length + 1;
      actualEnd = idx;
    }
    picked.push({
      startLine: win.start + 1,
      endLine: actualEnd + 1,
      score: Number(win.score.toFixed(2)),
      excerpt: formattedLines.join('\n')
    });
    if (picked.length >= MAX_NEAREST_MATCHES) break;
  }
  return picked;
};

/**
 * Apply exact, bounded replacements.  The caller supplies the current file
 * digest so a stale SWE-bench style patch cannot silently overwrite a newer
 * edit.  Replacements are intentionally sequential and exact: fuzzy hunks
 * make an agent's write non-deterministic and are difficult to audit.
 * Unambiguous CRLF/LF line-ending differences against a uniform-EOL file are
 * aligned deterministically while preserving the file's original line endings.
 */
export const applyTextPatch = (before, replacements, expectedDigest, { normalizeLineEndings = true } = {}) => {
  if (typeof before !== 'string' || !Array.isArray(replacements) || replacements.length < 1 || replacements.length > MAX_REPLACEMENTS) {
    throw new TextPatchError('PATCH_INVALID');
  }
  if (Buffer.byteLength(before, 'utf8') > MAX_PATCH_FILE_BYTES) throw new TextPatchError('PATCH_TOO_LARGE:source exceeds 1 MiB');
  const normalizedDigest = typeof expectedDigest === 'string' && /^[a-f0-9]{64}$/iu.test(expectedDigest)
    ? `sha256:${expectedDigest.toLowerCase()}` : expectedDigest;
  if (expectedDigest !== undefined && normalizedDigest !== digest(before)) throw new TextPatchError('PATCH_STALE_DIGEST');
  let current = before;
  for (let replacementIndex = 0; replacementIndex < replacements.length; replacementIndex += 1) {
    const replacement = replacements[replacementIndex];
    if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)
      || typeof replacement.oldText !== 'string' || replacement.oldText.length < 1
      || typeof replacement.newText !== 'string') throw new TextPatchError('PATCH_INVALID');
    if (Buffer.byteLength(replacement.oldText, 'utf8') > MAX_PATCH_TEXT
      || Buffer.byteLength(replacement.newText, 'utf8') > MAX_PATCH_TEXT) throw new TextPatchError('PATCH_TOO_LARGE');
    const expectedCount = replacement.expectedCount === undefined ? 1 : replacement.expectedCount;
    if (!Number.isInteger(expectedCount) || expectedCount < 1 || expectedCount > 32) throw new TextPatchError('PATCH_INVALID');
    let effectiveOld = replacement.oldText;
    let effectiveNew = replacement.newText;
    let { count, matchLines } = countExactMatches(current, effectiveOld);
    if (count === 0 && normalizeLineEndings && (current.includes('\r\n') || replacement.oldText.includes('\r\n'))) {
      const uniformEol = detectUniformEol(current);
      if (uniformEol) {
        const adaptedOld = convertEol(replacement.oldText, uniformEol);
        if (adaptedOld !== replacement.oldText) {
          const adapted = countExactMatches(current, adaptedOld);
          if (adapted.count === expectedCount) {
            effectiveOld = adaptedOld;
            effectiveNew = convertEol(replacement.newText, uniformEol);
            count = adapted.count;
            matchLines = adapted.matchLines;
          }
        }
      }
    }
    if (count !== expectedCount) {
      let lineEndingMismatch = false;
      if (count === 0 && (current.includes('\r\n') || replacement.oldText.includes('\r\n'))) {
        const normalizedCurrent = current.replace(/\r\n/gu, '\n');
        const normalizedOld = replacement.oldText.replace(/\r\n/gu, '\n');
        if (normalizedOld !== replacement.oldText || normalizedCurrent !== current) {
          lineEndingMismatch = normalizedCurrent.includes(normalizedOld);
        }
      }
      const nearestMatches = count === 0 && !lineEndingMismatch
        ? findNearestPatchMatches(current, replacement.oldText)
        : [];
      const linesSuffix = matchLines.length > 0
        ? ` (lines ${matchLines.join(', ')}${count > matchLines.length ? ', ...' : ''})`
        : '';
      const eolSuffix = lineEndingMismatch ? ' (line ending mismatch: CRLF vs LF)' : '';
      throw new TextPatchError(
        `PATCH_MATCH_COUNT:expected ${expectedCount}, found ${count}${linesSuffix}${eolSuffix}`,
        {
          replacementIndex,
          matchCount: count,
          expectedCount,
          ...(matchLines.length > 0 ? { matchLines } : {}),
          ...(lineEndingMismatch ? { lineEndingMismatch: true } : {}),
          ...(nearestMatches.length > 0 ? { nearestMatches } : {})
        }
      );
    }
    if (expectedCount === 1) {
      current = current.replace(effectiveOld, effectiveNew);
    } else {
      current = current.split(effectiveOld).join(effectiveNew);
    }
    if (Buffer.byteLength(current, 'utf8') > MAX_PATCH_FILE_BYTES) throw new TextPatchError('PATCH_TOO_LARGE:result exceeds 1 MiB');
  }
  return current;
};

/** Produce a compact unified diff with one changed hunk and bounded output. */
export const unifiedTextDiff = (before, after, path = 'file') => {
  if (typeof before !== 'string' || typeof after !== 'string') throw new TextPatchError('PATCH_INVALID');
  if (before === after) return '';
  const left = splitLines(before);
  const right = splitLines(after);
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < left.length - prefix && suffix < right.length - prefix
    && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix += 1;
  const leftEnd = left.length - suffix;
  const rightEnd = right.length - suffix;
  const lines = [`--- a/${path}`, `+++ b/${path}`, `@@ -${prefix + 1},${Math.max(0, leftEnd - prefix)} +${prefix + 1},${Math.max(0, rightEnd - prefix)} @@`];
  for (const line of left.slice(prefix, leftEnd)) lines.push(`-${line.replace(/\n$/u, '')}`);
  for (const line of right.slice(prefix, rightEnd)) lines.push(`+${line.replace(/\n$/u, '')}`);
  return lines.join('\n').slice(0, MAX_PATCH_TEXT);
};

export const textDigest = digest;
