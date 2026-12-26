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

const MAX_TRAILING_WS_SCAN_LINES = 20_000;
const PIPE_GUTTER_RE = /^\s*(\d+)\|(?: (.*)|$)/u;
const COLON_GUTTER_RE = /^\s*(\d+):(?: (.*)|$)/u;

const parseGutterLines = (text, re, { requireConsecutive, minNonEmpty }) => {
  const rawLines = text.split(/\r?\n/u);
  const stripped = [];
  let nonEmptyCount = 0;
  let prevNum = null;
  for (const rawLine of rawLines) {
    if (!rawLine.trim()) {
      stripped.push(rawLine);
      continue;
    }
    const match = re.exec(rawLine);
    if (!match) return null;
    const num = Number(match[1]);
    if (!Number.isSafeInteger(num) || num < 1) return null;
    if (prevNum !== null) {
      if (requireConsecutive ? num !== prevNum + 1 : num < prevNum) return null;
    }
    prevNum = num;
    nonEmptyCount += 1;
    stripped.push(match[2] ?? '');
  }
  if (nonEmptyCount < minNonEmpty) return null;
  return stripped.join('\n');
};

/**
 * Strip line-number gutters (e.g. `12: code` or `12| code`) accidentally copied
 * from read/focus/grounding outputs. Pipe gutters allow 1+ lines; colon gutters
 * require 2+ strictly consecutive integers so JS object keys like `1: foo` are
 * never altered.
 */
const stripCopiedLineNumberGutter = (oldText, newText) => {
  const styles = [
    { re: PIPE_GUTTER_RE, minNonEmpty: 1 },
    { re: COLON_GUTTER_RE, minNonEmpty: 2 }
  ];
  for (const style of styles) {
    const strippedOld = parseGutterLines(oldText, style.re, {
      requireConsecutive: true,
      minNonEmpty: style.minNonEmpty
    });
    if (strippedOld === null || strippedOld === oldText || !strippedOld.length) continue;
    const strippedNew = parseGutterLines(newText, style.re, {
      requireConsecutive: false,
      minNonEmpty: 1
    });
    return {
      oldText: strippedOld,
      newText: strippedNew !== null ? strippedNew : newText
    };
  }
  return null;
};

/**
 * Match a needle ignoring ONLY trailing horizontal spaces/tabs per line, while
 * preserving leading indentation and internal spaces strictly. Accepts only
 * when strictly 1 window matches across the entire file.
 */
const matchIgnoringTrailingSpaces = (source, needle) => {
  const lineSpans = [];
  let cursor = 0;
  while (cursor <= source.length) {
    const nl = source.indexOf('\n', cursor);
    if (nl === -1) {
      lineSpans.push({ start: cursor, end: source.length, raw: source.slice(cursor) });
      break;
    }
    const crlf = nl > cursor && source.charCodeAt(nl - 1) === 13;
    const contentEnd = crlf ? nl - 1 : nl;
    lineSpans.push({ start: cursor, end: contentEnd, raw: source.slice(cursor, contentEnd) });
    cursor = nl + 1;
    if (lineSpans.length > MAX_TRAILING_WS_SCAN_LINES) return null;
  }
  const needleHasTrailingNewline = needle.endsWith('\n');
  const trimmedNeedleRaw = needleHasTrailingNewline
    ? needle.replace(/\r?\n$/u, '')
    : needle;
  const needleLines = trimmedNeedleRaw.split(/\r?\n/u);
  if (needleLines.length === 0 || needleLines.length > lineSpans.length) return null;
  if (needleLines.length === 1 && !needleLines[0].trim()) return null;

  const stripTrail = (value) => value.replace(/[ \t]+$/u, '');
  const sourceTrimmed = lineSpans.map((span) => stripTrail(span.raw));
  const needleTrimmed = needleLines.map(stripTrail);

  let matchStartIdx = -1;
  const limit = lineSpans.length - needleLines.length;
  for (let i = 0; i <= limit; i += 1) {
    let allEqual = true;
    for (let j = 0; j < needleTrimmed.length; j += 1) {
      if (sourceTrimmed[i + j] !== needleTrimmed[j]) {
        allEqual = false;
        break;
      }
    }
    if (!allEqual) continue;
    if (matchStartIdx !== -1) return null; // Ambiguous: >1 match.
    matchStartIdx = i;
  }
  if (matchStartIdx === -1) return null;
  const endLineIdx = matchStartIdx + needleLines.length - 1;
  const sliceStart = lineSpans[matchStartIdx].start;
  let sliceEnd = lineSpans[endLineIdx].end;
  if (needleHasTrailingNewline) {
    if (sliceEnd < source.length && source[sliceEnd] === '\r' && source[sliceEnd + 1] === '\n') {
      sliceEnd += 2;
    } else if (sliceEnd < source.length && source[sliceEnd] === '\n') {
      sliceEnd += 1;
    } else {
      return null;
    }
  }
  return source.slice(sliceStart, sliceEnd);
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

const resolveReplacementMatch = (source, replacement, normalizeLineEndings) => {
  const expectedCount = replacement.expectedCount === undefined ? 1 : replacement.expectedCount;
  let effectiveOld = replacement.oldText;
  let effectiveNew = replacement.newText;
  let { count, matchLines } = countExactMatches(source, effectiveOld);
  if (count === 0 && normalizeLineEndings && (source.includes('\r\n') || replacement.oldText.includes('\r\n'))) {
    const uniformEol = detectUniformEol(source);
    if (uniformEol) {
      const adaptedOld = convertEol(replacement.oldText, uniformEol);
      if (adaptedOld !== replacement.oldText) {
        const adapted = countExactMatches(source, adaptedOld);
        if (adapted.count === expectedCount) {
          effectiveOld = adaptedOld;
          effectiveNew = convertEol(replacement.newText, uniformEol);
          count = adapted.count;
          matchLines = adapted.matchLines;
        }
      }
    }
  }
  if (count === 0 && normalizeLineEndings) {
    const stripped = stripCopiedLineNumberGutter(replacement.oldText, replacement.newText);
    if (stripped) {
      const uniformEol = detectUniformEol(source);
      const candidates = [{ oldCandidate: stripped.oldText, newCandidate: stripped.newText }];
      if (uniformEol) {
        const eolOld = convertEol(stripped.oldText, uniformEol);
        if (eolOld !== stripped.oldText) {
          candidates.push({ oldCandidate: eolOld, newCandidate: convertEol(stripped.newText, uniformEol) });
        }
      }
      for (const candidate of candidates) {
        const strippedMatch = countExactMatches(source, candidate.oldCandidate);
        if (strippedMatch.count === expectedCount) {
          effectiveOld = candidate.oldCandidate;
          effectiveNew = candidate.newCandidate;
          count = strippedMatch.count;
          matchLines = strippedMatch.matchLines;
          break;
        }
      }
    }
  }
  if (count === 0 && normalizeLineEndings && expectedCount === 1) {
    const matchedSlice = matchIgnoringTrailingSpaces(source, replacement.oldText);
    if (matchedSlice !== null) {
      const uniformEol = detectUniformEol(source);
      effectiveOld = matchedSlice;
      effectiveNew = uniformEol ? convertEol(replacement.newText, uniformEol) : replacement.newText;
      count = 1;
      matchLines = [lineNumberAtOffset(source, source.indexOf(matchedSlice))];
    }
  }
  if (count !== expectedCount) {
    let lineEndingMismatch = false;
    if (count === 0 && (source.includes('\r\n') || replacement.oldText.includes('\r\n'))) {
      const normalizedCurrent = source.replace(/\r\n/gu, '\n');
      const normalizedOld = replacement.oldText.replace(/\r\n/gu, '\n');
      if (normalizedOld !== replacement.oldText || normalizedCurrent !== source) {
        lineEndingMismatch = normalizedCurrent.includes(normalizedOld);
      }
    }
    const nearestMatches = count === 0 && !lineEndingMismatch
      ? findNearestPatchMatches(source, replacement.oldText)
      : [];
    return {
      ok: false,
      expectedCount,
      matchCount: count,
      matchLines,
      lineEndingMismatch,
      nearestMatches
    };
  }
  const spans = [];
  let cursor = source.indexOf(effectiveOld);
  while (cursor >= 0) {
    spans.push({ start: cursor, end: cursor + effectiveOld.length, newText: effectiveNew });
    cursor = source.indexOf(effectiveOld, cursor + effectiveOld.length);
  }
  return {
    ok: true,
    expectedCount,
    effectiveOld,
    effectiveNew,
    spans
  };
};

const MAX_LCS_DIFF_LINES = 2500;

const computeMiddleLineDiffOps = (leftSlice, rightSlice) => {
  const m = leftSlice.length;
  const n = rightSlice.length;
  // Myers O((N+M)D) shortest edit script with bounded fallback
  const maxD = Math.min(m + n, 600);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  v.fill(-1);
  v[offset + 1] = 0;
  const trace = [];
  let foundD = -1;
  for (let d = 0; d <= maxD; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < m && y < n && leftSlice[x] === rightSlice[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= m && y >= n) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }
  if (foundD < 0) return null;

  const ops = [];
  let x = m;
  let y = n;
  for (let d = foundD; d >= 0; d -= 1) {
    const prev = trace[d];
    const k = x - y;
    let prevK;
    if (k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prev[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      ops.push({ type: 'eq', leftIdx: x, rightIdx: y });
    }
    if (d > 0) {
      if (x === prevX) {
        y -= 1;
        ops.push({ type: 'ins', rightIdx: y });
      } else {
        x -= 1;
        ops.push({ type: 'del', leftIdx: x });
      }
    }
  }
  ops.reverse();
  return ops;
};

/**
 * Apply exact, bounded replacements.  The caller supplies the current file
 * digest so a stale SWE-bench style patch cannot silently overwrite a newer
 * edit.  All replacements are validated against the pre-patch snapshot first:
 * non-overlapping hunks are applied atomically in descending offset order, and
 * multiple failing hunks are reported together in `details.failedReplacements`.
 */
export const applyTextPatch = (before, replacements, expectedDigest, { normalizeLineEndings = true } = {}) => {
  if (typeof before !== 'string' || !Array.isArray(replacements) || replacements.length < 1 || replacements.length > MAX_REPLACEMENTS) {
    throw new TextPatchError('PATCH_INVALID');
  }
  if (Buffer.byteLength(before, 'utf8') > MAX_PATCH_FILE_BYTES) throw new TextPatchError('PATCH_TOO_LARGE:source exceeds 1 MiB');
  const normalizedDigest = typeof expectedDigest === 'string' && /^[a-f0-9]{64}$/iu.test(expectedDigest)
    ? `sha256:${expectedDigest.toLowerCase()}` : expectedDigest;
  if (expectedDigest !== undefined && normalizedDigest !== digest(before)) throw new TextPatchError('PATCH_STALE_DIGEST');

  for (let replacementIndex = 0; replacementIndex < replacements.length; replacementIndex += 1) {
    const replacement = replacements[replacementIndex];
    if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)
      || typeof replacement.oldText !== 'string' || replacement.oldText.length < 1
      || typeof replacement.newText !== 'string') throw new TextPatchError('PATCH_INVALID');
    if (Buffer.byteLength(replacement.oldText, 'utf8') > MAX_PATCH_TEXT
      || Buffer.byteLength(replacement.newText, 'utf8') > MAX_PATCH_TEXT) throw new TextPatchError('PATCH_TOO_LARGE');
    const expectedCount = replacement.expectedCount === undefined ? 1 : replacement.expectedCount;
    if (!Number.isInteger(expectedCount) || expectedCount < 1 || expectedCount > 32) throw new TextPatchError('PATCH_INVALID');
  }

  const resolved = replacements.map((replacement) => resolveReplacementMatch(before, replacement, normalizeLineEndings));
  const failedReplacements = [];
  for (let i = 0; i < resolved.length; i += 1) {
    const res = resolved[i];
    if (!res.ok) {
      failedReplacements.push({
        replacementIndex: i,
        matchCount: res.matchCount,
        expectedCount: res.expectedCount,
        ...(res.matchLines.length > 0 ? { matchLines: res.matchLines } : {}),
        ...(res.lineEndingMismatch ? { lineEndingMismatch: true } : {}),
        ...(res.nearestMatches.length > 0 ? { nearestMatches: res.nearestMatches } : {})
      });
    }
  }
  if (failedReplacements.length > 0) {
    const first = failedReplacements[0];
    const linesSuffix = Array.isArray(first.matchLines) && first.matchLines.length > 0
      ? ` (lines ${first.matchLines.join(', ')}${first.matchCount > first.matchLines.length ? ', ...' : ''})`
      : '';
    const eolSuffix = first.lineEndingMismatch ? ' (line ending mismatch: CRLF vs LF)' : '';
    throw new TextPatchError(
      `PATCH_MATCH_COUNT:expected ${first.expectedCount}, found ${first.matchCount}${linesSuffix}${eolSuffix}`,
      {
        replacementIndex: first.replacementIndex,
        matchCount: first.matchCount,
        expectedCount: first.expectedCount,
        ...(first.matchLines ? { matchLines: first.matchLines } : {}),
        ...(first.lineEndingMismatch ? { lineEndingMismatch: true } : {}),
        ...(first.nearestMatches ? { nearestMatches: first.nearestMatches } : {}),
        ...(replacements.length > 1 ? { failedReplacements } : {})
      }
    );
  }

  // Gather all concrete spans against `before` and check for overlaps.
  const allSpans = [];
  for (let i = 0; i < resolved.length; i += 1) {
    for (const span of resolved[i].spans) {
      allSpans.push({ ...span, replacementIndex: i });
    }
  }
  allSpans.sort((a, b) => a.start - b.start || a.end - b.end);
  let hasOverlap = false;
  for (let i = 1; i < allSpans.length; i += 1) {
    if (allSpans[i].start < allSpans[i - 1].end) {
      hasOverlap = true;
      break;
    }
  }

  let current;
  if (!hasOverlap) {
    // Apply atomically against the pre-patch snapshot from end to start so an
    // earlier replacement's inserted text can never be re-matched by a later hunk.
    current = before;
    for (let i = allSpans.length - 1; i >= 0; i -= 1) {
      const span = allSpans[i];
      current = current.slice(0, span.start) + span.newText + current.slice(span.end);
    }
  } else {
    // Fallback for overlapping hunks: reject conflicting sequential drift.
    current = before;
    for (let i = 0; i < resolved.length; i += 1) {
      const step = resolveReplacementMatch(current, replacements[i], normalizeLineEndings);
      if (!step.ok) {
        throw new TextPatchError(
          `PATCH_OVERLAPPING_REPLACEMENTS:replacements overlap in source file (replacement ${i})`,
          { replacementIndex: i }
        );
      }
      if (step.expectedCount === 1) {
        const idx = current.indexOf(step.effectiveOld);
        current = current.slice(0, idx) + step.effectiveNew + current.slice(idx + step.effectiveOld.length);
      } else {
        current = current.split(step.effectiveOld).join(step.effectiveNew);
      }
    }
  }

  if (Buffer.byteLength(current, 'utf8') > MAX_PATCH_FILE_BYTES) throw new TextPatchError('PATCH_TOO_LARGE:result exceeds 1 MiB');
  return current;
};

/** Produce a compact multi-hunk unified diff with bounded output. */
export const unifiedTextDiff = (before, after, path = 'file', { contextLines = 3 } = {}) => {
  if (typeof before !== 'string' || typeof after !== 'string') throw new TextPatchError('PATCH_INVALID');
  if (before === after) return '';
  const safeContext = Number.isInteger(contextLines) && contextLines >= 0 && contextLines <= 15 ? contextLines : 3;
  const left = splitLines(before);
  const right = splitLines(after);
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < left.length - prefix && suffix < right.length - prefix
    && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix += 1;
  const leftEnd = left.length - suffix;
  const rightEnd = right.length - suffix;
  const header = [`--- a/${path}`, `+++ b/${path}`];

  const leftMiddle = left.slice(prefix, leftEnd);
  const rightMiddle = right.slice(prefix, rightEnd);
  const ops = (leftMiddle.length + rightMiddle.length <= MAX_LCS_DIFF_LINES && leftMiddle.length > 0 && rightMiddle.length > 0)
    ? computeMiddleLineDiffOps(leftMiddle, rightMiddle)
    : null;

  if (!ops) {
    const lines = [
      ...header,
      `@@ -${prefix + 1},${Math.max(0, leftEnd - prefix)} +${prefix + 1},${Math.max(0, rightEnd - prefix)} @@`
    ];
    for (const line of leftMiddle) lines.push(`-${line.replace(/\n$/u, '')}`);
    for (const line of rightMiddle) lines.push(`+${line.replace(/\n$/u, '')}`);
    return lines.join('\n').slice(0, MAX_PATCH_TEXT);
  }

  // Build full-line op coordinates and group changed spans separated by > 2 * safeContext unchanged lines.
  const changeRanges = [];
  let inChange = false;
  let rangeStart = -1;
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i].type !== 'eq') {
      if (!inChange) {
        inChange = true;
        rangeStart = i;
      }
    } else if (inChange) {
      changeRanges.push([rangeStart, i - 1]);
      inChange = false;
    }
  }
  if (inChange) changeRanges.push([rangeStart, ops.length - 1]);

  if (changeRanges.length === 0) return '';

  // Map each op index to its starting (leftLine0, rightLine0) inside the full arrays.
  const fullOps = [];
  for (let i = Math.max(0, prefix - safeContext); i < prefix; i += 1) {
    fullOps.push({ type: 'eq', text: left[i], oldLine: i + 1, newLine: i + 1 });
  }
  let curOld = prefix + 1;
  let curNew = prefix + 1;
  const middleOffset = fullOps.length;
  for (const op of ops) {
    if (op.type === 'eq') {
      fullOps.push({ type: 'eq', text: leftMiddle[op.leftIdx], oldLine: curOld, newLine: curNew });
      curOld += 1;
      curNew += 1;
    } else if (op.type === 'del') {
      fullOps.push({ type: 'del', text: leftMiddle[op.leftIdx], oldLine: curOld, newLine: curNew });
      curOld += 1;
    } else {
      fullOps.push({ type: 'ins', text: rightMiddle[op.rightIdx], oldLine: curOld, newLine: curNew });
      curNew += 1;
    }
  }
  const tailEnd = Math.min(left.length, leftEnd + safeContext);
  for (let i = leftEnd; i < tailEnd; i += 1) {
    const rightIdx = rightEnd + (i - leftEnd);
    fullOps.push({ type: 'eq', text: left[i], oldLine: i + 1, newLine: rightIdx + 1 });
  }

  const shiftedRanges = changeRanges.map(([s, e]) => [s + middleOffset, e + middleOffset]);
  const hunkGroups = [];
  for (const [s, e] of shiftedRanges) {
    const hStart = Math.max(0, s - safeContext);
    const hEnd = Math.min(fullOps.length - 1, e + safeContext);
    const prev = hunkGroups.at(-1);
    if (prev && hStart <= prev.end + 1) {
      prev.end = Math.max(prev.end, hEnd);
    } else {
      hunkGroups.push({ start: hStart, end: hEnd });
    }
  }

  const MAX_DIFF_CONTEXT_LINE_CHARS = 512;
  const outLines = [...header];
  for (const group of hunkGroups) {
    const slice = fullOps.slice(group.start, group.end + 1);
    const oldStart = slice[0].oldLine;
    const newStart = slice[0].newLine;
    let oldCount = 0;
    let newCount = 0;
    for (const op of slice) {
      if (op.type === 'eq') { oldCount += 1; newCount += 1; }
      else if (op.type === 'del') { oldCount += 1; }
      else { newCount += 1; }
    }
    outLines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) {
      const raw = op.text.replace(/\n$/u, '');
      if (op.type === 'eq') {
        const clipped = raw.length > MAX_DIFF_CONTEXT_LINE_CHARS ? `${raw.slice(0, MAX_DIFF_CONTEXT_LINE_CHARS)}…` : raw;
        outLines.push(` ${clipped}`);
      } else {
        outLines.push(`${op.type === 'del' ? '-' : '+'}${raw}`);
      }
    }
  }
  return outLines.join('\n').slice(0, MAX_PATCH_TEXT);
};

export const textDigest = digest;
