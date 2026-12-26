import { extname } from 'node:path';
import { parse as parseJs } from 'acorn';

const MAX_SYNTAX_CHECK_CHARS = 512 * 1024;
const MAX_MESSAGE_CHARS = 220;
const MAX_EXCERPT_CHARS = 160;
const ESM_HINT_RE = /^\s*(?:import|export)\b/mu;
const JSX_HINT_RE = /<[A-Za-z][A-Za-z0-9.]*(?:\s|>|\/)/u;
const JSON_POS_RE = /position\s+(\d+)/iu;
const JSON_LINE_COL_RE = /line\s+(\d+)\s+column\s+(\d+)/iu;

const truncateInline = (value, max) => {
  const clean = String(value ?? '').replace(/[\r\n]+/gu, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

const lineExcerptAt = (content, line) => {
  if (!Number.isInteger(line) || line < 1) return undefined;
  const lines = content.split(/\r?\n/u);
  const raw = lines[line - 1];
  if (typeof raw !== 'string') return undefined;
  const excerpt = raw.trim().slice(0, MAX_EXCERPT_CHARS);
  return excerpt || undefined;
};

const offsetToLineColumn = (content, offset) => {
  const safeOffset = Math.max(0, Math.min(content.length, offset));
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < safeOffset; i += 1) {
    if (content.charCodeAt(i) === 10) {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, column: safeOffset - lineStart + 1 };
};

const checkJsonSyntax = (content) => {
  try {
    JSON.parse(content);
    return undefined;
  } catch (err) {
    const rawMessage = String(err?.message ?? 'Invalid JSON');
    let line;
    let column;
    const posMatch = JSON_POS_RE.exec(rawMessage);
    if (posMatch) {
      const loc = offsetToLineColumn(content, Number(posMatch[1]));
      line = loc.line;
      column = loc.column;
    } else {
      const lcMatch = JSON_LINE_COL_RE.exec(rawMessage);
      if (lcMatch) {
        line = Number(lcMatch[1]);
        column = Number(lcMatch[2]);
      }
    }
    if (line === undefined) {
      const totalLines = Math.max(1, content.split(/\r?\n/u).length);
      try {
        parseJs(`(\n${content}\n)`, { ecmaVersion: 'latest', sourceType: 'script', locations: true });
      } catch (jsErr) {
        if (Number.isInteger(jsErr?.loc?.line)) {
          line = Math.max(1, Math.min(totalLines, jsErr.loc.line - 1));
          if (Number.isInteger(jsErr?.loc?.column) && jsErr.loc.column >= 0) {
            column = jsErr.loc.column + 1;
          }
        }
      }
      if (line === undefined && /end of JSON input/iu.test(rawMessage)) {
        line = totalLines;
      }
    }
    const excerpt = lineExcerptAt(content, line);
    return {
      language: 'json',
      ...(line >= 1 ? { line } : {}),
      ...(column >= 1 ? { column } : {}),
      message: truncateInline(rawMessage, MAX_MESSAGE_CHARS),
      ...(excerpt ? { excerpt } : {})
    };
  }
};

const parseJavaScriptWithOptions = (content, sourceType) => {
  parseJs(content, {
    ecmaVersion: 'latest',
    sourceType,
    locations: true,
    allowHashBang: true,
    allowAwaitOutsideFunction: sourceType === 'module',
    allowReturnOutsideFunction: sourceType === 'script'
  });
};

const checkJavaScriptSyntax = (content, ext) => {
  let order;
  if (ext === '.mjs') {
    order = ['module'];
  } else if (ext === '.cjs') {
    order = ['script', 'module'];
  } else {
    order = ESM_HINT_RE.test(content) ? ['module', 'script'] : ['script', 'module'];
  }

  let firstError;
  for (const sourceType of order) {
    try {
      parseJavaScriptWithOptions(content, sourceType);
      return undefined;
    } catch (err) {
      if (!firstError) firstError = err;
    }
  }

  const err = firstError;
  if (!err) return undefined;
  const rawMessage = String(err?.message ?? 'Syntax error');
  if (ext === '.js' && /Unexpected token/iu.test(rawMessage) && JSX_HINT_RE.test(content)) {
    const pos = Number.isInteger(err?.pos) ? err.pos : -1;
    const ch = pos >= 0 ? content[pos] : '';
    const nearby = pos >= 0 ? content.slice(Math.max(0, pos - 2), pos + 4) : '';
    if (ch === '<' || nearby.includes('<')) return undefined;
  }

  const line = Number.isInteger(err?.loc?.line) && err.loc.line >= 1 ? err.loc.line : undefined;
  const column = Number.isInteger(err?.loc?.column) && err.loc.column >= 0 ? err.loc.column + 1 : undefined;
  const cleanedMessage = truncateInline(rawMessage.replace(/\s*\(\d+:\d+\)\s*$/u, ''), MAX_MESSAGE_CHARS);
  const excerpt = lineExcerptAt(content, line);
  return {
    language: 'javascript',
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
    message: cleanedMessage || 'Syntax error',
    ...(excerpt ? { excerpt } : {})
  };
};

const CONFLICT_MARKER_LINE_RE = /^(?:<<<<<<<|=======|>>>>>>>)(?:\s|$)/u;
const CONFLICT_SKIP_EXTS = new Set(['.md', '.markdown', '.txt', '.patch', '.diff', '.rst']);

const detectMergeConflictMarker = (content, language) => {
  const lines = content.split(/\r?\n/u);
  const seen = new Set();
  let firstLine;
  for (let i = 0; i < lines.length; i += 1) {
    const match = CONFLICT_MARKER_LINE_RE.exec(lines[i]);
    if (!match) continue;
    const prefix = lines[i].slice(0, 7);
    seen.add(prefix);
    if (firstLine === undefined && prefix === '<<<<<<<') firstLine = i + 1;
    if (seen.size >= 2 && (seen.has('<<<<<<<') || seen.has('>>>>>>>'))) {
      const line = firstLine ?? (i + 1);
      return {
        language,
        line,
        column: 1,
        message: 'Unresolved Git merge conflict marker detected',
        ...(lineExcerptAt(content, line) ? { excerpt: lineExcerptAt(content, line) } : {})
      };
    }
  }
  return undefined;
};

const makeWarning = (language, content, line, column, message) => {
  const excerpt = lineExcerptAt(content, line);
  return {
    language,
    ...(Number.isInteger(line) && line >= 1 ? { line } : {}),
    ...(Number.isInteger(column) && column >= 1 ? { column } : {}),
    message: truncateInline(message, MAX_MESSAGE_CHARS),
    ...(excerpt ? { excerpt } : {})
  };
};

const checkJson5Syntax = (content, language = 'json5') => {
  let i = 0;
  let line = 1;
  let col = 1;
  const len = content.length;
  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k += 1) {
      if (content.charCodeAt(i) === 10) {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
      i += 1;
    }
  };
  const skipWsAndComments = () => {
    while (i < len) {
      const ch = content[i];
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\uFEFF') {
        advance();
      } else if (ch === '/' && content[i + 1] === '/') {
        advance(2);
        while (i < len && content[i] !== '\n') advance();
      } else if (ch === '/' && content[i + 1] === '*') {
        const startLine = line;
        const startCol = col;
        advance(2);
        let closed = false;
        while (i < len) {
          if (content[i] === '*' && content[i + 1] === '/') {
            advance(2);
            closed = true;
            break;
          }
          advance();
        }
        if (!closed) return makeWarning(language, content, startLine, startCol, 'Unclosed block comment');
      } else {
        break;
      }
    }
    return undefined;
  };
  const parseString = (quote) => {
    const startLine = line;
    const startCol = col;
    advance();
    while (i < len) {
      const ch = content[i];
      if (ch === '\\') {
        advance();
        if (i >= len) return makeWarning(language, content, startLine, startCol, 'Unclosed string literal');
        if (content[i] === '\r' && content[i + 1] === '\n') advance(2);
        else advance();
      } else if (ch === quote) {
        advance();
        return undefined;
      } else if (ch === '\n') {
        return makeWarning(language, content, startLine, startCol, 'Unclosed string literal');
      } else {
        advance();
      }
    }
    return makeWarning(language, content, startLine, startCol, 'Unclosed string literal');
  };
  const parseNumber = () => {
    const startLine = line;
    const startCol = col;
    if (content[i] === '+' || content[i] === '-') advance();
    if (content[i] === '0' && (content[i + 1] === 'x' || content[i + 1] === 'X')) {
      advance(2);
      const hexStart = i;
      while (i < len && /[0-9a-fA-F]/u.test(content[i])) advance();
      if (i === hexStart) return makeWarning(language, content, startLine, startCol, 'Invalid hexadecimal number');
      return undefined;
    }
    if (content.startsWith('Infinity', i)) { advance(8); return undefined; }
    if (content.startsWith('NaN', i)) { advance(3); return undefined; }
    let digits = 0;
    while (i < len && content[i] >= '0' && content[i] <= '9') { advance(); digits += 1; }
    if (content[i] === '.') {
      advance();
      while (i < len && content[i] >= '0' && content[i] <= '9') { advance(); digits += 1; }
    }
    if (digits === 0) return makeWarning(language, content, startLine, startCol, 'Invalid number literal');
    if (content[i] === 'e' || content[i] === 'E') {
      advance();
      if (content[i] === '+' || content[i] === '-') advance();
      let expDigits = 0;
      while (i < len && content[i] >= '0' && content[i] <= '9') { advance(); expDigits += 1; }
      if (expDigits === 0) return makeWarning(language, content, startLine, startCol, 'Invalid exponent in number literal');
    }
    return undefined;
  };
  const parseValue = (depth) => {
    if (depth > 128) return makeWarning(language, content, line, col, 'Maximum nesting depth exceeded');
    const wsErr = skipWsAndComments();
    if (wsErr) return wsErr;
    if (i >= len) return makeWarning(language, content, line, col, 'Unexpected end of input');
    const ch = content[i];
    if (ch === '"' || ch === "'") return parseString(ch);
    if (ch === '{') {
      const openLine = line;
      const openCol = col;
      advance();
      while (true) {
        const err = skipWsAndComments();
        if (err) return err;
        if (i >= len) return makeWarning(language, content, openLine, openCol, 'Unclosed object brace "{"');
        if (content[i] === '}') { advance(); return undefined; }
        if (content[i] === '"' || content[i] === "'") {
          const kErr = parseString(content[i]);
          if (kErr) return kErr;
        } else if (/[A-Za-z_$]/u.test(content[i])) {
          while (i < len && /[A-Za-z0-9_$-]/u.test(content[i])) advance();
        } else {
          return makeWarning(language, content, line, col, `Expected object property key, got "${content[i]}"`);
        }
        const colonWsErr = skipWsAndComments();
        if (colonWsErr) return colonWsErr;
        if (content[i] !== ':') return makeWarning(language, content, line, col, 'Expected ":" after object property key');
        advance();
        const valErr = parseValue(depth + 1);
        if (valErr) return valErr;
        const sepWsErr = skipWsAndComments();
        if (sepWsErr) return sepWsErr;
        if (content[i] === ',') {
          advance();
          continue;
        }
        if (content[i] === '}') {
          advance();
          return undefined;
        }
        return makeWarning(language, content, line, col, `Expected "," or "}" in object, got "${content[i] ?? 'EOF'}"`);
      }
    }
    if (ch === '[') {
      const openLine = line;
      const openCol = col;
      advance();
      while (true) {
        const err = skipWsAndComments();
        if (err) return err;
        if (i >= len) return makeWarning(language, content, openLine, openCol, 'Unclosed array bracket "["');
        if (content[i] === ']') { advance(); return undefined; }
        const valErr = parseValue(depth + 1);
        if (valErr) return valErr;
        const sepWsErr = skipWsAndComments();
        if (sepWsErr) return sepWsErr;
        if (content[i] === ',') {
          advance();
          continue;
        }
        if (content[i] === ']') {
          advance();
          return undefined;
        }
        return makeWarning(language, content, line, col, `Expected "," or "]" in array, got "${content[i] ?? 'EOF'}"`);
      }
    }
    if (ch === '+' || ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) return parseNumber();
    for (const kw of ['true', 'false', 'null', 'Infinity', 'NaN']) {
      if (content.startsWith(kw, i) && !/[A-Za-z0-9_$]/u.test(content[i + kw.length] ?? '')) {
        advance(kw.length);
        return undefined;
      }
    }
    return makeWarning(language, content, line, col, `Unexpected token "${ch}"`);
  };

  const err = parseValue(0);
  if (err) return err;
  const tailErr = skipWsAndComments();
  if (tailErr) return tailErr;
  if (i < len) return makeWarning(language, content, line, col, `Unexpected trailing token "${content[i]}"`);
  return undefined;
};

const MATCHING_CLOSE = { '{': '}', '(': ')', '[': ']' };
const MATCHING_OPEN = { '}': '{', ')': '(', ']': '[' };

const canStartRegexLiteral = (prevSig, prevWord) => {
  if (!prevSig) return true;
  if ('=({[,;:!&|?~+-*%^<'.includes(prevSig)) return true;
  if (prevSig === '>') return false;
  if (['return', 'case', 'throw', 'typeof', 'void', 'delete', 'in', 'of', 'new', 'await', 'yield', 'else', 'do'].includes(prevWord)) {
    return true;
  }
  return false;
};

const checkTsLikeSyntax = (content, language, allowJsx = false) => {
  const stack = [];
  const templateBraceStack = [];
  let i = 0;
  let line = 1;
  let col = 1;
  let prevSig = '';
  let prevWord = '';
  const len = content.length;

  const advance = () => {
    if (content.charCodeAt(i) === 10) { line += 1; col = 1; }
    else { col += 1; }
    i += 1;
  };
  const scanString = (quote) => {
    const startLine = line;
    const startCol = col;
    advance();
    while (i < len) {
      const ch = content[i];
      if (ch === '\\') {
        advance();
        if (i >= len) return makeWarning(language, content, startLine, startCol, `Unclosed string literal (${quote})`);
        advance();
      } else if (ch === quote) {
        advance();
        prevSig = quote;
        prevWord = '';
        return undefined;
      } else if (ch === '\n') {
        return makeWarning(language, content, startLine, startCol, `Unclosed string literal (${quote})`);
      } else {
        advance();
      }
    }
    return makeWarning(language, content, startLine, startCol, `Unclosed string literal (${quote})`);
  };
  const scanTemplateSegment = () => {
    const startLine = line;
    const startCol = col;
    while (i < len) {
      const ch = content[i];
      if (ch === '\\') {
        advance();
        if (i >= len) return { err: makeWarning(language, content, startLine, startCol, 'Unclosed template literal') };
        advance();
      } else if (ch === '`') {
        advance();
        prevSig = '`';
        prevWord = '';
        return { done: true };
      } else if (ch === '$' && content[i + 1] === '{') {
        advance();
        advance();
        templateBraceStack.push(stack.length);
        stack.push({ ch: '{', line, column: col - 1, templateExpr: true });
        prevSig = '{';
        prevWord = '';
        return { done: false };
      } else {
        advance();
      }
    }
    return { err: makeWarning(language, content, startLine, startCol, 'Unclosed template literal') };
  };

  while (i < len) {
    const ch = content[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { advance(); continue; }
    if (ch === '/' && content[i + 1] === '/') {
      while (i < len && content[i] !== '\n') advance();
      continue;
    }
    if (ch === '/' && content[i + 1] === '*') {
      const startLine = line;
      const startCol = col;
      advance(); advance();
      let closed = false;
      while (i < len) {
        if (content[i] === '*' && content[i + 1] === '/') {
          advance(); advance();
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) return makeWarning(language, content, startLine, startCol, 'Unclosed block comment');
      continue;
    }
    if (ch === '"' || ch === "'") {
      const err = scanString(ch);
      if (err) return err;
      continue;
    }
    if (ch === '`') {
      advance();
      const res = scanTemplateSegment();
      if (res.err) return res.err;
      continue;
    }
    if (ch === '/' && !allowJsx && canStartRegexLiteral(prevSig, prevWord)) {
      const startLine = line;
      const startCol = col;
      let inClass = false;
      let closed = false;
      const saveI = i;
      const saveLine = line;
      const saveCol = col;
      advance();
      while (i < len) {
        const rc = content[i];
        if (rc === '\\') {
          advance();
          if (i < len) advance();
        } else if (rc === '[') {
          inClass = true;
          advance();
        } else if (rc === ']') {
          inClass = false;
          advance();
        } else if (rc === '/' && !inClass) {
          advance();
          while (i < len && /[a-z]/u.test(content[i])) advance();
          closed = true;
          break;
        } else if (rc === '\n') {
          break;
        } else {
          advance();
        }
      }
      if (!closed) {
        // Restore if `/` looked ambiguous on multi-line expression; only flag unambiguous single-line unclosed regex
        i = saveI; line = saveLine; col = saveCol;
        void startLine; void startCol;
        advance();
        prevSig = '/';
        prevWord = '';
        continue;
      }
      prevSig = 'r';
      prevWord = '';
      continue;
    }
    if (ch === '/' && allowJsx && content[i + 1] === '>') {
      advance(); advance();
      prevSig = '>';
      prevWord = '';
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, line, column: col });
      advance();
      prevSig = ch;
      prevWord = '';
      continue;
    }
    if (ch === '}' || ch === ')' || ch === ']') {
      const expectedOpen = MATCHING_OPEN[ch];
      const top = stack.at(-1);
      if (!top) return makeWarning(language, content, line, col, `Unmatched closing "${ch}"`);
      if (top.ch !== expectedOpen) {
        return makeWarning(language, content, line, col, `Mismatched delimiter: expected "${MATCHING_CLOSE[top.ch]}" (opened at line ${top.line}), found "${ch}"`);
      }
      stack.pop();
      advance();
      if (top.templateExpr) {
        templateBraceStack.pop();
        const res = scanTemplateSegment();
        if (res.err) return res.err;
        continue;
      }
      prevSig = ch;
      prevWord = '';
      continue;
    }
    if (/[A-Za-z_$]/u.test(ch)) {
      let word = '';
      while (i < len && /[A-Za-z0-9_$]/u.test(content[i])) {
        word += content[i];
        advance();
      }
      prevSig = 'a';
      prevWord = word;
      continue;
    }
    prevSig = ch;
    prevWord = '';
    advance();
  }
  if (stack.length > 0) {
    const unclosed = stack.at(-1);
    return makeWarning(language, content, unclosed.line, unclosed.column, `Unclosed "${unclosed.ch}" (missing "${MATCHING_CLOSE[unclosed.ch]}")`);
  }
  return undefined;
};

const checkRustSyntax = (content) => {
  const stack = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const len = content.length;
  const advance = () => {
    if (content.charCodeAt(i) === 10) { line += 1; col = 1; }
    else { col += 1; }
    i += 1;
  };
  while (i < len) {
    const ch = content[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { advance(); continue; }
    if (ch === '/' && content[i + 1] === '/') {
      while (i < len && content[i] !== '\n') advance();
      continue;
    }
    if (ch === '/' && content[i + 1] === '*') {
      const startLine = line;
      const startCol = col;
      let depth = 1;
      advance(); advance();
      while (i < len && depth > 0) {
        if (content[i] === '/' && content[i + 1] === '*') { depth += 1; advance(); advance(); }
        else if (content[i] === '*' && content[i + 1] === '/') { depth -= 1; advance(); advance(); }
        else advance();
      }
      if (depth > 0) return makeWarning('rust', content, startLine, startCol, 'Unclosed block comment');
      continue;
    }
    if ((ch === 'r' || (ch === 'b' && content[i + 1] === 'r')) && (content[i + (ch === 'b' ? 2 : 1)] === '"' || content[i + (ch === 'b' ? 2 : 1)] === '#')) {
      const startLine = line;
      const startCol = col;
      if (ch === 'b') advance();
      advance();
      let hashes = 0;
      while (i < len && content[i] === '#') { hashes += 1; advance(); }
      if (content[i] === '"') {
        advance();
        const closer = `"${'#'.repeat(hashes)}`;
        let closed = false;
        while (i < len) {
          if (content.startsWith(closer, i)) {
            for (let k = 0; k < closer.length; k += 1) advance();
            closed = true;
            break;
          }
          advance();
        }
        if (!closed) return makeWarning('rust', content, startLine, startCol, 'Unclosed raw string literal');
        continue;
      }
    }
    if (ch === '"' || (ch === 'b' && content[i + 1] === '"')) {
      const startLine = line;
      const startCol = col;
      if (ch === 'b') advance();
      advance();
      let closed = false;
      while (i < len) {
        if (content[i] === '\\') { advance(); if (i < len) advance(); }
        else if (content[i] === '"') { advance(); closed = true; break; }
        else advance();
      }
      if (!closed) return makeWarning('rust', content, startLine, startCol, 'Unclosed string literal');
      continue;
    }
    if (ch === "'") {
      // Distinguish Rust char literals ('x', '\n', '\u{...}') from lifetimes ('a, 'static, '_)
      const rest = content.slice(i);
      const charLit = /^'(?:\\(?:u\{[0-9a-fA-F_]{1,6}\}|x[0-9a-fA-F]{2}|.)|[^'\\\r\n])'/u.exec(rest);
      if (charLit) {
        for (let k = 0; k < charLit[0].length; k += 1) advance();
        continue;
      }
      const lifetime = /^'[A-Za-z_][A-Za-z0-9_]*/u.exec(rest);
      if (lifetime) {
        for (let k = 0; k < lifetime[0].length; k += 1) advance();
        continue;
      }
      advance();
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, line, column: col });
      advance();
      continue;
    }
    if (ch === '}' || ch === ')' || ch === ']') {
      const top = stack.at(-1);
      if (!top) return makeWarning('rust', content, line, col, `Unmatched closing "${ch}"`);
      if (top.ch !== MATCHING_OPEN[ch]) {
        return makeWarning('rust', content, line, col, `Mismatched delimiter: expected "${MATCHING_CLOSE[top.ch]}" (opened at line ${top.line}), found "${ch}"`);
      }
      stack.pop();
      advance();
      continue;
    }
    advance();
  }
  if (stack.length > 0) {
    const unclosed = stack.at(-1);
    return makeWarning('rust', content, unclosed.line, unclosed.column, `Unclosed "${unclosed.ch}" (missing "${MATCHING_CLOSE[unclosed.ch]}")`);
  }
  return undefined;
};

const checkGoSyntax = (content) => {
  const stack = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const len = content.length;
  const advance = () => {
    if (content.charCodeAt(i) === 10) { line += 1; col = 1; }
    else { col += 1; }
    i += 1;
  };
  while (i < len) {
    const ch = content[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { advance(); continue; }
    if (ch === '/' && content[i + 1] === '/') {
      while (i < len && content[i] !== '\n') advance();
      continue;
    }
    if (ch === '/' && content[i + 1] === '*') {
      const startLine = line;
      const startCol = col;
      advance(); advance();
      let closed = false;
      while (i < len) {
        if (content[i] === '*' && content[i + 1] === '/') { advance(); advance(); closed = true; break; }
        advance();
      }
      if (!closed) return makeWarning('go', content, startLine, startCol, 'Unclosed block comment');
      continue;
    }
    if (ch === '`') {
      const startLine = line;
      const startCol = col;
      advance();
      let closed = false;
      while (i < len) {
        if (content[i] === '`') { advance(); closed = true; break; }
        advance();
      }
      if (!closed) return makeWarning('go', content, startLine, startCol, 'Unclosed raw string literal');
      continue;
    }
    if (ch === '"' || ch === "'") {
      const startLine = line;
      const startCol = col;
      const quote = ch;
      advance();
      let closed = false;
      while (i < len) {
        if (content[i] === '\\') { advance(); if (i < len) advance(); }
        else if (content[i] === quote) { advance(); closed = true; break; }
        else if (content[i] === '\n') break;
        else advance();
      }
      if (!closed) return makeWarning('go', content, startLine, startCol, `Unclosed string/rune literal (${quote})`);
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, line, column: col });
      advance();
      continue;
    }
    if (ch === '}' || ch === ')' || ch === ']') {
      const top = stack.at(-1);
      if (!top) return makeWarning('go', content, line, col, `Unmatched closing "${ch}"`);
      if (top.ch !== MATCHING_OPEN[ch]) {
        return makeWarning('go', content, line, col, `Mismatched delimiter: expected "${MATCHING_CLOSE[top.ch]}" (opened at line ${top.line}), found "${ch}"`);
      }
      stack.pop();
      advance();
      continue;
    }
    advance();
  }
  if (stack.length > 0) {
    const unclosed = stack.at(-1);
    return makeWarning('go', content, unclosed.line, unclosed.column, `Unclosed "${unclosed.ch}" (missing "${MATCHING_CLOSE[unclosed.ch]}")`);
  }
  return undefined;
};

const checkPythonSyntax = (content) => {
  const stack = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const len = content.length;
  const advance = () => {
    if (content.charCodeAt(i) === 10) { line += 1; col = 1; }
    else { col += 1; }
    i += 1;
  };
  while (i < len) {
    const ch = content[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { advance(); continue; }
    if (ch === '#') {
      while (i < len && content[i] !== '\n') advance();
      continue;
    }
    if (ch === '"' || ch === "'") {
      const startLine = line;
      const startCol = col;
      const triple = content[i + 1] === ch && content[i + 2] === ch;
      if (triple) {
        const quote3 = ch.repeat(3);
        advance(); advance(); advance();
        let closed = false;
        while (i < len) {
          if (content[i] === '\\') { advance(); if (i < len) advance(); }
          else if (content.startsWith(quote3, i)) { advance(); advance(); advance(); closed = true; break; }
          else advance();
        }
        if (!closed) return makeWarning('python', content, startLine, startCol, `Unclosed triple-quoted string (${quote3})`);
        continue;
      }
      const quote = ch;
      advance();
      let closed = false;
      while (i < len) {
        if (content[i] === '\\') { advance(); if (i < len) advance(); }
        else if (content[i] === quote) { advance(); closed = true; break; }
        else if (content[i] === '\n') break;
        else advance();
      }
      if (!closed) return makeWarning('python', content, startLine, startCol, `Unclosed string literal (${quote})`);
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, line, column: col });
      advance();
      continue;
    }
    if (ch === '}' || ch === ')' || ch === ']') {
      const top = stack.at(-1);
      if (!top) return makeWarning('python', content, line, col, `Unmatched closing "${ch}"`);
      if (top.ch !== MATCHING_OPEN[ch]) {
        return makeWarning('python', content, line, col, `Mismatched delimiter: expected "${MATCHING_CLOSE[top.ch]}" (opened at line ${top.line}), found "${ch}"`);
      }
      stack.pop();
      advance();
      continue;
    }
    advance();
  }
  if (stack.length > 0) {
    const unclosed = stack.at(-1);
    return makeWarning('python', content, unclosed.line, unclosed.column, `Unclosed "${unclosed.ch}" (missing "${MATCHING_CLOSE[unclosed.ch]}")`);
  }
  return undefined;
};

/**
 * Zero-execution in-memory syntax and structural check for edited source and
 * config files (JS/MJS/CJS, JSON/JSONC/JSON5, TS/TSX/MTS/CTS/ArkTS, Rust, Go,
 * Python, plus unresolved Git merge-conflict markers). Returns a compact
 * warning object when invalid, or undefined when valid or unsupported.
 */
export const checkEditedFileSyntax = (filePath, content) => {
  if (typeof content !== 'string' || content.length > MAX_SYNTAX_CHECK_CHARS) return undefined;
  const ext = extname(String(filePath ?? '')).toLowerCase();
  const languageForConflict = ext === '.json' ? 'json'
    : (ext === '.jsonc' || ext === '.json5') ? 'json5'
      : (ext === '.mjs' || ext === '.cjs' || ext === '.js') ? 'javascript'
        : (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') ? 'typescript'
          : ext === '.ets' ? 'arkts'
            : ext === '.rs' ? 'rust'
              : ext === '.go' ? 'go'
                : (ext === '.py' || ext === '.pyi') ? 'python'
                  : 'text';
  if (ext && !CONFLICT_SKIP_EXTS.has(ext)) {
    const conflict = detectMergeConflictMarker(content, languageForConflict);
    if (conflict) return conflict;
  }
  if (ext === '.json') return checkJsonSyntax(content);
  if (ext === '.jsonc' || ext === '.json5') return checkJson5Syntax(content, 'json5');
  if (ext === '.mjs' || ext === '.cjs' || ext === '.js') return checkJavaScriptSyntax(content, ext);
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') return checkTsLikeSyntax(content, 'typescript', false);
  if (ext === '.tsx') return checkTsLikeSyntax(content, 'typescript', true);
  if (ext === '.ets') return checkTsLikeSyntax(content, 'arkts', false);
  if (ext === '.rs') return checkRustSyntax(content);
  if (ext === '.go') return checkGoSyntax(content);
  if (ext === '.py' || ext === '.pyi') return checkPythonSyntax(content);
  return undefined;
};
