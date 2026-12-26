export interface NearestPatchMatch {
  startLine: number;
  endLine: number;
  score: number;
  excerpt: string;
}

export interface SmartEditResult {
  ok: boolean;
  content: string;
  matchCount: number;
  matchLines: number[];
  eolAligned: boolean;
  lineEndingMismatch: boolean;
  nearestMatches: NearestPatchMatch[];
  nextAction: string;
}

export interface PatchReplacementItem {
  oldText: string;
  newText: string;
}

export interface FailedPatchReplacement {
  index: number;
  matchCount: number;
  matchLines: number[];
  lineEndingMismatch: boolean;
  nearestMatches: NearestPatchMatch[];
  nextAction: string;
}

export interface SmartEditBatchResult {
  ok: boolean;
  content: string;
  appliedCount: number;
  eolAligned: boolean;
  errorCode: string;
  failedReplacements: FailedPatchReplacement[];
  nextAction: string;
}

interface ResolvedEditSpan {
  index: number;
  start: number;
  end: number;
  replacement: string;
  eolAligned: boolean;
}

function stripCopiedLineNumberGutter(text: string): string {
  const lines = text.split('\n');
  if (lines.length === 0) {
    return text;
  }
  let pipeMatches = 0;
  let colonMatches = 0;
  let nonEmpty = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) {
      continue;
    }
    nonEmpty += 1;
    if (/^\s*\d+\|\s?/.test(line)) {
      pipeMatches += 1;
    } else if (/^\s*\d+:\s/.test(line)) {
      colonMatches += 1;
    }
  }
  if (nonEmpty === 0) {
    return text;
  }
  if (pipeMatches === nonEmpty) {
    return lines.map((line: string): string => line.replace(/^\s*\d+\|\s?/, '')).join('\n');
  }
  if (nonEmpty >= 2 && colonMatches === nonEmpty) {
    return lines.map((line: string): string => line.replace(/^\s*\d+:\s/, '')).join('\n');
  }
  return text;
}

function findUniqueTrailingWsSpan(source: string, oldText: string): { count: number; start: number; end: number; matchLines: number[] } {
  const srcLf = source.split('\r\n').join('\n');
  const needleLf = oldText.split('\r\n').join('\n');
  const srcLines = srcLf.split('\n');
  const needleLines = needleLf.split('\n');
  if (needleLines.length === 0 || needleLines.length > srcLines.length) {
    return { count: 0, start: -1, end: -1, matchLines: [] };
  }
  const normNeedle: string[] = needleLines.map((line: string): string => line.replace(/[ \t]+$/, ''));
  const hasCrLf = source.indexOf('\r\n') >= 0;
  const lineOffsets: number[] = [];
  let cursor = 0;
  const rawLines = source.split('\n');
  for (let i = 0; i < rawLines.length; i += 1) {
    lineOffsets.push(cursor);
    cursor += rawLines[i].length + (i < rawLines.length - 1 ? 1 : 0);
  }
  const matchedStarts: number[] = [];
  const matchedEnds: number[] = [];
  const matchedLineNos: number[] = [];
  const maxStart = srcLines.length - needleLines.length;
  for (let s = 0; s <= maxStart; s += 1) {
    let ok = true;
    for (let k = 0; k < needleLines.length; k += 1) {
      if (srcLines[s + k].replace(/[ \t]+$/, '') !== normNeedle[k]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const startOff = lineOffsets[s];
      const lastIdx = s + needleLines.length - 1;
      let endOff = lineOffsets[lastIdx] + rawLines[lastIdx].length;
      if (hasCrLf && endOff > startOff && source.charAt(endOff - 1) === '\r') {
        endOff -= 1;
      }
      matchedStarts.push(startOff);
      matchedEnds.push(endOff);
      if (matchedLineNos.length < 8) {
        matchedLineNos.push(s + 1);
      }
    }
  }
  if (matchedStarts.length === 1) {
    return { count: 1, start: matchedStarts[0], end: matchedEnds[0], matchLines: matchedLineNos };
  }
  return { count: matchedStarts.length, start: -1, end: -1, matchLines: matchedLineNos };
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) {
    return 0;
  }
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) {
      break;
    }
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function findMatchLineNumbers(source: string, needle: string, maxItems: number = 8): number[] {
  if (!needle) {
    return [];
  }
  const lines: number[] = [];
  let pos = 0;
  while (lines.length < maxItems) {
    const idx = source.indexOf(needle, pos);
    if (idx < 0) {
      break;
    }
    let lineNo = 1;
    for (let i = 0; i < idx; i += 1) {
      if (source.charCodeAt(i) === 10) {
        lineNo += 1;
      }
    }
    lines.push(lineNo);
    pos = idx + needle.length;
  }
  return lines;
}

function detectUniformEol(source: string): string {
  const hasCrLf = source.indexOf('\r\n') >= 0;
  const withoutCrLf = hasCrLf ? source.split('\r\n').join('') : source;
  const hasLf = withoutCrLf.indexOf('\n') >= 0;
  if (hasCrLf && !hasLf) {
    return '\r\n';
  }
  if (!hasCrLf && hasLf) {
    return '\n';
  }
  return '';
}

function normalizeEol(text: string, eol: string): string {
  const lf = text.split('\r\n').join('\n').split('\r').join('\n');
  return eol === '\r\n' ? lf.split('\n').join('\r\n') : lf;
}

function tokenizeLine(line: string): string[] {
  const lowered = line.trim().toLowerCase();
  if (!lowered) {
    return [];
  }
  const matches = lowered.match(/[a-z0-9_\u4e00-\u9fa5]+/g);
  return matches ? matches : [];
}

function lineSimilarity(a: string, b: string): number {
  const ta = a.trim();
  const tb = b.trim();
  if (!ta && !tb) {
    return 1;
  }
  if (!ta || !tb) {
    return 0;
  }
  if (ta === tb) {
    return 1;
  }
  const tokensA = tokenizeLine(ta);
  const tokensB = tokenizeLine(tb);
  if (tokensA.length === 0 || tokensB.length === 0) {
    return ta.indexOf(tb) >= 0 || tb.indexOf(ta) >= 0 ? 0.5 : 0;
  }
  const setB: Record<string, boolean> = {};
  for (let i = 0; i < tokensB.length; i += 1) {
    setB[tokensB[i]] = true;
  }
  let shared = 0;
  const seenA: Record<string, boolean> = {};
  for (let i = 0; i < tokensA.length; i += 1) {
    const tok = tokensA[i];
    if (!seenA[tok] && setB[tok]) {
      seenA[tok] = true;
      shared += 1;
    }
  }
  const denom = Math.max(tokensA.length, tokensB.length);
  return denom > 0 ? shared / denom : 0;
}

export function findNearestPatchMatches(
  source: string,
  oldText: string,
  maxMatches: number = 3
): NearestPatchMatch[] {
  const sourceLines = source.split('\r\n').join('\n').split('\n');
  const needleLines = oldText.split('\r\n').join('\n').split('\n');
  if (sourceLines.length === 0 || needleLines.length === 0) {
    return [];
  }
  const windowSize = Math.max(1, Math.min(needleLines.length, sourceLines.length));
  const candidates: NearestPatchMatch[] = [];
  const maxStart = Math.max(0, sourceLines.length - windowSize);

  for (let start = 0; start <= maxStart; start += 1) {
    let scoreSum = 0;
    for (let offset = 0; offset < windowSize; offset += 1) {
      scoreSum += lineSimilarity(sourceLines[start + offset], needleLines[offset]);
    }
    const avgScore = Math.round((scoreSum / windowSize) * 1000) / 1000;
    if (avgScore < 0.25) {
      continue;
    }
    const excerptStart = Math.max(0, start - 1);
    const excerptEnd = Math.min(sourceLines.length - 1, start + windowSize);
    const excerptLines: string[] = [];
    for (let lineIdx = excerptStart; lineIdx <= excerptEnd; lineIdx += 1) {
      excerptLines.push(String(lineIdx + 1) + '| ' + sourceLines[lineIdx]);
    }
    candidates.push({
      startLine: start + 1,
      endLine: start + windowSize,
      score: avgScore,
      excerpt: excerptLines.join('\n')
    });
  }

  candidates.sort((a: NearestPatchMatch, b: NearestPatchMatch) => b.score - a.score || a.startLine - b.startLine);

  const selected: NearestPatchMatch[] = [];
  for (let i = 0; i < candidates.length && selected.length < maxMatches; i += 1) {
    const candidate = candidates[i];
    let overlaps = false;
    for (let j = 0; j < selected.length; j += 1) {
      const existing = selected[j];
      if (candidate.startLine <= existing.endLine + 1 && candidate.endLine >= existing.startLine - 1) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) {
      selected.push(candidate);
    }
  }
  return selected;
}

function resolveEditSpan(
  source: string,
  oldText: string,
  newText: string,
  index: number
): { ok: boolean; span?: ResolvedEditSpan; failure?: FailedPatchReplacement } {
  if (!oldText) {
    return {
      ok: false,
      failure: {
        index: index,
        matchCount: 0,
        matchLines: [],
        lineEndingMismatch: false,
        nearestMatches: [],
        nextAction: 'Provide a non-empty old_text copied verbatim from read_file.'
      }
    };
  }
  const uniformEol = detectUniformEol(source);
  const candidates: string[] = [oldText];
  const strippedOld = stripCopiedLineNumberGutter(oldText);
  if (strippedOld !== oldText && strippedOld.length > 0) {
    candidates.push(strippedOld);
  }
  const strippedNew = strippedOld !== oldText ? stripCopiedLineNumberGutter(newText) : newText;

  for (let c = 0; c < candidates.length; c += 1) {
    const candOld = candidates[c];
    const candNew = c === 0 ? newText : strippedNew;
    const exactCount = countOccurrences(source, candOld);
    if (exactCount === 1) {
      const idx = source.indexOf(candOld);
      return {
        ok: true,
        span: { index: index, start: idx, end: idx + candOld.length, replacement: candNew, eolAligned: false }
      };
    }
    if (exactCount > 1) {
      return {
        ok: false,
        failure: {
          index: index,
          matchCount: exactCount,
          matchLines: findMatchLineNumbers(source, candOld, 8),
          lineEndingMismatch: false,
          nearestMatches: [],
          nextAction: 'old_text matched multiple locations. Include more surrounding lines so old_text is unique.'
        }
      };
    }
    if (uniformEol) {
      const alignedOld = normalizeEol(candOld, uniformEol);
      if (alignedOld !== candOld) {
        const alignedCount = countOccurrences(source, alignedOld);
        if (alignedCount === 1) {
          const idx = source.indexOf(alignedOld);
          return {
            ok: true,
            span: {
              index: index,
              start: idx,
              end: idx + alignedOld.length,
              replacement: normalizeEol(candNew, uniformEol),
              eolAligned: true
            }
          };
        }
        if (alignedCount > 1) {
          return {
            ok: false,
            failure: {
              index: index,
              matchCount: alignedCount,
              matchLines: findMatchLineNumbers(source, alignedOld, 8),
              lineEndingMismatch: true,
              nearestMatches: [],
              nextAction: 'old_text matched multiple locations after EOL alignment. Include more surrounding lines.'
            }
          };
        }
      }
    }
  }

  const wsMatch = findUniqueTrailingWsSpan(source, strippedOld || oldText);
  if (wsMatch.count === 1) {
    const wsNew = uniformEol ? normalizeEol(strippedNew, uniformEol) : strippedNew;
    return {
      ok: true,
      span: { index: index, start: wsMatch.start, end: wsMatch.end, replacement: wsNew, eolAligned: Boolean(uniformEol) }
    };
  }
  if (wsMatch.count > 1) {
    return {
      ok: false,
      failure: {
        index: index,
        matchCount: wsMatch.count,
        matchLines: wsMatch.matchLines,
        lineEndingMismatch: false,
        nearestMatches: [],
        nextAction: 'old_text matched multiple locations ignoring trailing spaces. Include more surrounding lines.'
      }
    };
  }

  const lfSource = source.split('\r\n').join('\n');
  const lfOld = (strippedOld || oldText).split('\r\n').join('\n');
  const lineEndingMismatch = lfSource.indexOf(lfOld) >= 0;
  const nearestMatches = findNearestPatchMatches(source, strippedOld || oldText, 3);
  return {
    ok: false,
    failure: {
      index: index,
      matchCount: 0,
      matchLines: [],
      lineEndingMismatch: lineEndingMismatch,
      nearestMatches: nearestMatches,
      nextAction: nearestMatches.length > 0
        ? 'Re-read the nearest matching lines and copy old_text verbatim before retrying edit_file.'
        : 'Call read_file on the target path to inspect current contents before retrying edit_file.'
    }
  };
}

export function applySmartEdit(source: string, oldText: string, newText: string): SmartEditResult {
  const resolved = resolveEditSpan(source, oldText, newText, 0);
  if (resolved.ok && resolved.span) {
    const s = resolved.span;
    let startLine = 1;
    for (let i = 0; i < s.start; i += 1) {
      if (source.charCodeAt(i) === 10) {
        startLine += 1;
      }
    }
    return {
      ok: true,
      content: source.slice(0, s.start) + s.replacement + source.slice(s.end),
      matchCount: 1,
      matchLines: [startLine],
      eolAligned: s.eolAligned,
      lineEndingMismatch: s.eolAligned,
      nearestMatches: [],
      nextAction: ''
    };
  }
  const fail = resolved.failure!;
  return {
    ok: false,
    content: source,
    matchCount: fail.matchCount,
    matchLines: fail.matchLines,
    eolAligned: false,
    lineEndingMismatch: fail.lineEndingMismatch,
    nearestMatches: fail.nearestMatches,
    nextAction: fail.nextAction
  };
}

export function applySmartEditBatch(source: string, replacements: PatchReplacementItem[]): SmartEditBatchResult {
  if (!Array.isArray(replacements) || replacements.length === 0) {
    return {
      ok: false,
      content: source,
      appliedCount: 0,
      eolAligned: false,
      errorCode: 'PATCH_EMPTY_REPLACEMENTS',
      failedReplacements: [],
      nextAction: 'Provide at least one replacement item with non-empty oldText and newText.'
    };
  }
  const spans: ResolvedEditSpan[] = [];
  const failures: FailedPatchReplacement[] = [];
  let eolAligned = false;
  for (let i = 0; i < replacements.length; i += 1) {
    const item = replacements[i];
    const resolved = resolveEditSpan(source, item.oldText, item.newText, i);
    if (resolved.ok && resolved.span) {
      spans.push(resolved.span);
      if (resolved.span.eolAligned) {
        eolAligned = true;
      }
    } else if (resolved.failure) {
      failures.push(resolved.failure);
    }
  }
  if (failures.length > 0) {
    return {
      ok: false,
      content: source,
      appliedCount: 0,
      eolAligned: false,
      errorCode: 'PATCH_MATCH_COUNT',
      failedReplacements: failures,
      nextAction: failures[0].nextAction
    };
  }
  spans.sort((a: ResolvedEditSpan, b: ResolvedEditSpan): number => a.start - b.start || a.end - b.end);
  for (let i = 1; i < spans.length; i += 1) {
    if (spans[i].start < spans[i - 1].end) {
      return {
        ok: false,
        content: source,
        appliedCount: 0,
        eolAligned: false,
        errorCode: 'PATCH_OVERLAPPING_REPLACEMENTS',
        failedReplacements: [],
        nextAction: 'Two replacements overlap in the original file. Merge them into a single hunk.'
      };
    }
  }
  let next = source;
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    const s = spans[i];
    next = next.slice(0, s.start) + s.replacement + next.slice(s.end);
  }
  return {
    ok: true,
    content: next,
    appliedCount: spans.length,
    eolAligned: eolAligned,
    errorCode: '',
    failedReplacements: [],
    nextAction: ''
  };
}
