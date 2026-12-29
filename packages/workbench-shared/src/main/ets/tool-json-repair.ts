export interface ToolJsonRepairResult {
  ok: boolean;
  jsonText: string;
  repaired: boolean;
  receivedChars: number;
  errorExcerpt: string;
}

function tryParseJsonObject(text: string): boolean {
  try {
    const parsed: Object | null = JSON.parse(text) as Object | null;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch (_) {
    return false;
  }
}

function buildErrorExcerpt(text: string, errMessage: string): string {
  const posMatch = /position\s+(\d+)/i.exec(errMessage);
  if (posMatch) {
    const pos = Math.max(0, Math.min(text.length, Number(posMatch[1])));
    const start = Math.max(0, pos - 40);
    const end = Math.min(text.length, pos + 40);
    return text.slice(start, end);
  }
  return text.slice(0, 120);
}

function stripLeadingEmptyObjectPrefix(text: string): string {
  if (/^\{\s*\}\s*\{/.test(text)) {
    return text.replace(/^\{\s*\}\s*/, '');
  }
  return text;
}

function dedupeConcatenatedObjects(text: string): string {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let splitIndex = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (inString) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') { inString = false; }
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') { depth += 1; continue; }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0 && i < text.length - 1) {
        splitIndex = i + 1;
        break;
      }
    }
  }
  if (splitIndex > 0) {
    const first = text.slice(0, splitIndex).trim();
    const rest = text.slice(splitIndex).trim();
    if (first === rest && tryParseJsonObject(first)) {
      return first;
    }
    if (rest.length > 0 && rest.charAt(0) === '{' && tryParseJsonObject(first) && tryParseJsonObject(rest)) {
      // Ambiguous different objects concatenated — do not guess.
      return text;
    }
    if (rest.length > 0 && /^\}+$/u.test(rest) && tryParseJsonObject(first)) {
      return first;
    }
  }
  return text;
}

function trimExtraTrailingBraces(text: string): string {
  let candidate = text;
  let guard = 0;
  while (guard < 4 && candidate.endsWith('}}')) {
    let openCount = 0;
    let closeCount = 0;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < candidate.length; i += 1) {
      const ch = candidate.charAt(i);
      if (inString) {
        if (escaped) { escaped = false; continue; }
        if (ch === '\\') { escaped = true; continue; }
        if (ch === '"') { inString = false; }
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') { openCount += 1; }
      else if (ch === '}') { closeCount += 1; }
    }
    if (closeCount > openCount) {
      candidate = candidate.slice(0, candidate.length - 1).trim();
      guard += 1;
    } else {
      break;
    }
  }
  return candidate;
}

function escapeInnerQuotesAndControlChars(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  const len = text.length;
  for (let i = 0; i < len; i += 1) {
    const ch = text.charAt(i);
    if (!inString) {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '\n') {
      out += '\\n';
      continue;
    }
    if (ch === '\r') {
      out += '\\r';
      continue;
    }
    if (ch === '\t') {
      out += '\\t';
      continue;
    }
    if (ch === '"') {
      let nextIdx = i + 1;
      while (nextIdx < len) {
        const ws = text.charAt(nextIdx);
        if (ws === ' ' || ws === '\t' || ws === '\n' || ws === '\r') {
          nextIdx += 1;
        } else {
          break;
        }
      }
      const nextCh = nextIdx < len ? text.charAt(nextIdx) : '';
      const closesString = nextCh === '' || nextCh === ':' || nextCh === ',' || nextCh === '}' || nextCh === ']';
      if (closesString) {
        inString = false;
        out += ch;
      } else {
        out += '\\"';
      }
      continue;
    }
    out += ch;
  }
  return out;
}

function extractSingleFencedJson(text: string): string {
  const fullMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fullMatch) {
    return fullMatch[1].trim();
  }
  const matches: RegExpExecArray[] = [];
  const blockRe = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/gi;
  let m: RegExpExecArray | null = blockRe.exec(text);
  while (m !== null) {
    matches.push(m);
    if (matches.length > 1) {
      return text;
    }
    m = blockRe.exec(text);
  }
  if (matches.length === 1) {
    const match = matches[0];
    const body = match[1].trim();
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (body.startsWith('{') && body.endsWith('}') && before.indexOf('{') < 0 && after.indexOf('{') < 0) {
      return body;
    }
  }
  return text;
}

export function repairMalformedToolJson(raw: string): ToolJsonRepairResult {
  const source = (raw ?? '').trim();
  const receivedChars = source.length;
  if (!source) {
    return { ok: true, jsonText: '{}', repaired: false, receivedChars: 0, errorExcerpt: '' };
  }
  if (tryParseJsonObject(source)) {
    return { ok: true, jsonText: source, repaired: false, receivedChars: receivedChars, errorExcerpt: '' };
  }

  // Pass 1: code fences, gateway `{}` prefix, concatenated duplicate, trailing commas, extra closing braces.
  let pass1 = extractSingleFencedJson(source);
  pass1 = stripLeadingEmptyObjectPrefix(pass1);
  pass1 = pass1.replace(/,\s*([}\]])/g, '$1');
  pass1 = dedupeConcatenatedObjects(pass1);
  pass1 = trimExtraTrailingBraces(pass1);
  if (tryParseJsonObject(pass1)) {
    return { ok: true, jsonText: pass1, repaired: true, receivedChars: receivedChars, errorExcerpt: '' };
  }

  // Pass 2: escape unescaped inner double quotes (e.g. inline SVG attrs or Chinese quotes) and control whitespace.
  const pass2 = trimExtraTrailingBraces(escapeInnerQuotesAndControlChars(pass1).replace(/,\s*([}\]])/g, '$1'));
  if (tryParseJsonObject(pass2)) {
    return { ok: true, jsonText: pass2, repaired: true, receivedChars: receivedChars, errorExcerpt: '' };
  }

  let errMessage = 'Invalid JSON';
  try {
    JSON.parse(pass1);
  } catch (err) {
    errMessage = (err as Error).message ?? 'Invalid JSON';
  }
  return {
    ok: false,
    jsonText: pass1,
    repaired: false,
    receivedChars: receivedChars,
    errorExcerpt: buildErrorExcerpt(pass1, errMessage)
  };
}
