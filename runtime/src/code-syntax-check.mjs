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

/**
 * Zero-execution in-memory syntax check for edited JSON and JavaScript files.
 * Returns a compact warning object when invalid, or undefined when valid or unsupported.
 */
export const checkEditedFileSyntax = (filePath, content) => {
  if (typeof content !== 'string' || content.length > MAX_SYNTAX_CHECK_CHARS) return undefined;
  const ext = extname(String(filePath ?? '')).toLowerCase();
  if (ext === '.json') return checkJsonSyntax(content);
  if (ext === '.mjs' || ext === '.cjs' || ext === '.js') return checkJavaScriptSyntax(content, ext);
  return undefined;
};
