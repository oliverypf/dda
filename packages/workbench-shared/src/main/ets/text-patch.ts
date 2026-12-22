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

export function applySmartEdit(source: string, oldText: string, newText: string): SmartEditResult {
  if (!oldText) {
    return {
      ok: false,
      content: source,
      matchCount: 0,
      matchLines: [],
      eolAligned: false,
      lineEndingMismatch: false,
      nearestMatches: [],
      nextAction: 'Provide a non-empty old_text copied verbatim from read_file.'
    };
  }

  const exactCount = countOccurrences(source, oldText);
  if (exactCount === 1) {
    const idx = source.indexOf(oldText);
    return {
      ok: true,
      content: source.slice(0, idx) + newText + source.slice(idx + oldText.length),
      matchCount: 1,
      matchLines: findMatchLineNumbers(source, oldText, 1),
      eolAligned: false,
      lineEndingMismatch: false,
      nearestMatches: [],
      nextAction: ''
    };
  }

  if (exactCount > 1) {
    return {
      ok: false,
      content: source,
      matchCount: exactCount,
      matchLines: findMatchLineNumbers(source, oldText, 8),
      eolAligned: false,
      lineEndingMismatch: false,
      nearestMatches: [],
      nextAction: 'old_text matched multiple locations. Include more surrounding lines so old_text is unique.'
    };
  }

  const uniformEol = detectUniformEol(source);
  if (uniformEol) {
    const alignedOld = normalizeEol(oldText, uniformEol);
    if (alignedOld !== oldText) {
      const alignedCount = countOccurrences(source, alignedOld);
      if (alignedCount === 1) {
        const alignedNew = normalizeEol(newText, uniformEol);
        const idx = source.indexOf(alignedOld);
        return {
          ok: true,
          content: source.slice(0, idx) + alignedNew + source.slice(idx + alignedOld.length),
          matchCount: 1,
          matchLines: findMatchLineNumbers(source, alignedOld, 1),
          eolAligned: true,
          lineEndingMismatch: true,
          nearestMatches: [],
          nextAction: ''
        };
      }
      if (alignedCount > 1) {
        return {
          ok: false,
          content: source,
          matchCount: alignedCount,
          matchLines: findMatchLineNumbers(source, alignedOld, 8),
          eolAligned: false,
          lineEndingMismatch: true,
          nearestMatches: [],
          nextAction: 'old_text matched multiple locations after EOL alignment. Include more surrounding lines.'
        };
      }
    }
  }

  const lfSource = source.split('\r\n').join('\n');
  const lfOld = oldText.split('\r\n').join('\n');
  const lineEndingMismatch = lfSource.indexOf(lfOld) >= 0;
  const nearestMatches = findNearestPatchMatches(source, oldText, 3);
  return {
    ok: false,
    content: source,
    matchCount: 0,
    matchLines: [],
    eolAligned: false,
    lineEndingMismatch,
    nearestMatches,
    nextAction: nearestMatches.length > 0
      ? 'Re-read the nearest matching lines and copy old_text verbatim before retrying edit_file.'
      : 'Call read_file on the target path to inspect current contents before retrying edit_file.'
  };
}
