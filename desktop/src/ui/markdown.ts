import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { renderMermaidToInlineSvg, sanitizeInlineDiagramSvg } from './mermaid-svg';

const escapeText = (value: string): string => value.replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]!));

// Reply markup is content, never application controls. Raw HTML stays visible
// as text; images do not trigger network requests while a reply is displayed.
const markdown = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html: ({ text }) => escapeText(text),
    image: ({ text }) => escapeText(text)
  }
});

const CALLOUT_LABELS: Record<string, string> = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告'
};

const LANGUAGE_LABELS: Record<string, string> = {
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  javascript: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  jsx: 'JSX',
  ets: 'ArkTS',
  arkts: 'ArkTS',
  json: 'JSON',
  json5: 'JSON5',
  jsonc: 'JSONC',
  sh: 'Shell',
  bash: 'Bash',
  zsh: 'Zsh',
  shell: 'Shell',
  ps1: 'PowerShell',
  powershell: 'PowerShell',
  cmd: 'CMD',
  bat: 'Batch',
  py: 'Python',
  python: 'Python',
  rs: 'Rust',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  cs: 'C#',
  csharp: 'C#',
  c: 'C',
  cpp: 'C++',
  cxx: 'C++',
  h: 'C/C++',
  css: 'CSS',
  scss: 'SCSS',
  html: 'HTML',
  xml: 'XML',
  svg: 'SVG',
  mermaid: 'Mermaid',
  sql: 'SQL',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  md: 'Markdown',
  markdown: 'Markdown',
  diff: 'Diff',
  patch: 'Diff',
  text: '文本',
  txt: '文本',
  plaintext: '文本'
};

const MAX_HIGHLIGHT_CHARS = 60_000;

const JS_TS_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
  'let', 'new', 'null', 'of', 'override', 'package', 'private', 'protected', 'public',
  'readonly', 'return', 'satisfies', 'set', 'static', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield'
]);

const PYTHON_KEYWORDS = new Set([
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif',
  'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is',
  'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'True', 'try',
  'while', 'with', 'yield'
]);

const RUST_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
  'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move',
  'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true',
  'type', 'unsafe', 'use', 'where', 'while'
]);

const GO_KEYWORDS = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough',
  'false', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'iota', 'map', 'nil',
  'package', 'range', 'return', 'select', 'struct', 'switch', 'true', 'type', 'var'
]);

const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case',
  'esac', 'function', 'export', 'local', 'readonly', 'return', 'exit', 'set', 'unset', 'cd',
  'echo', 'printf', 'true', 'false', 'npm', 'npx', 'node', 'git', 'cargo', 'python', 'python3',
  'pip', 'docker', 'kubectl', 'curl', 'rg', 'grep', 'sed', 'awk', 'find', 'powershell', 'pwsh'
]);

const SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'FULL', 'CROSS', 'ON',
  'GROUP', 'BY', 'ORDER', 'ASC', 'DESC', 'LIMIT', 'OFFSET', 'INSERT', 'INTO', 'VALUES',
  'UPDATE', 'SET', 'DELETE', 'CREATE', 'ALTER', 'DROP', 'TABLE', 'INDEX', 'VIEW', 'AS', 'AND',
  'OR', 'NOT', 'NULL', 'IS', 'IN', 'LIKE', 'BETWEEN', 'EXISTS', 'CASE', 'WHEN', 'THEN', 'ELSE',
  'END', 'DISTINCT', 'HAVING', 'UNION', 'ALL', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES',
  'DEFAULT', 'UNIQUE', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'TRUE', 'FALSE'
]);

const span = (className: string, text: string): string =>
  `<span class="${className}">${escapeText(text)}</span>`;

const highlightDiff = (source: string): string =>
  source.split('\n').map((line) => {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git ') || line.startsWith('index ')) {
      return span('tok-diff-line tok-diff-meta', line);
    }
    if (line.startsWith('@@')) return span('tok-diff-line tok-diff-hunk', line);
    if (line.startsWith('+')) return span('tok-diff-line tok-diff-add', line);
    if (line.startsWith('-')) return span('tok-diff-line tok-diff-del', line);
    return escapeText(line);
  }).join('\n');

const highlightWithRegex = (
  source: string,
  pattern: RegExp,
  classify: (match: RegExpExecArray) => string | null
): string => {
  pattern.lastIndex = 0;
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    if (match.index > last) out += escapeText(source.slice(last, match.index));
    const token = match[0];
    const cls = classify(match);
    out += cls ? span(cls, token) : escapeText(token);
    last = match.index + token.length;
    if (token.length === 0) {
      pattern.lastIndex += 1;
    }
  }
  if (last < source.length) out += escapeText(source.slice(last));
  return out;
};

const highlightJson = (source: string): string => highlightWithRegex(
  source,
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/gu,
  (match) => {
    const token = match[0];
    if (token.startsWith('//') || token.startsWith('/*')) return 'tok-cmt';
    if (token.startsWith('"')) {
      const rest = source.slice(match.index + token.length);
      return /^\s*:/u.test(rest) ? 'tok-prop' : 'tok-str';
    }
    if (token === 'true' || token === 'false' || token === 'null') return 'tok-kw';
    return 'tok-num';
  }
);

const highlightShell = (source: string): string => highlightWithRegex(
  source,
  /#[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|\$(?:\{[^}\n]+\}|[A-Za-z_][A-Za-z0-9_]*:?[A-Za-z0-9_]*)|(?:^|(?<=\s))--?[A-Za-z0-9][\w-]*|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][\w-]*\b/gu,
  (match) => {
    const token = match[0];
    if (token.startsWith('#')) return 'tok-cmt';
    if (token.startsWith('"') || token.startsWith("'")) return 'tok-str';
    if (token.startsWith('$')) return 'tok-prop';
    if (token.startsWith('-')) return 'tok-attr';
    if (/^\d/u.test(token)) return 'tok-num';
    if (SHELL_KEYWORDS.has(token)) return 'tok-kw';
    return null;
  }
);

const highlightYamlToml = (source: string): string => highlightWithRegex(
  source,
  /#[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|^[ \t]*\[[^\]\n]+\]|^[ \t]*[A-Za-z0-9_.-]+(?=\s*[:=])|\b(?:true|false|null|yes|no)\b|-?\b\d+(?:\.\d+)?\b/gmu,
  (match) => {
    const token = match[0];
    const trimmed = token.trim();
    if (trimmed.startsWith('#')) return 'tok-cmt';
    if (trimmed.startsWith('"') || trimmed.startsWith("'")) return 'tok-str';
    if (trimmed.startsWith('[')) return 'tok-type';
    if (/^(?:true|false|null|yes|no)$/u.test(trimmed)) return 'tok-kw';
    if (/^-?\d/u.test(trimmed)) return 'tok-num';
    return 'tok-prop';
  }
);

const highlightHtml = (source: string): string => highlightWithRegex(
  source,
  /<!--[\s\S]*?-->|<\/?[A-Za-z][\w:-]*|"(?:\\.|[^"\\])*"|'[^']*'|\b[A-Za-z_:][\w:.-]*(?=\s*=)/gu,
  (match) => {
    const token = match[0];
    if (token.startsWith('<!--')) return 'tok-cmt';
    if (token.startsWith('<')) return 'tok-kw';
    if (token.startsWith('"') || token.startsWith("'")) return 'tok-str';
    return 'tok-attr';
  }
);

const highlightCss = (source: string): string => highlightWithRegex(
  source,
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|@[A-Za-z-]+|--[A-Za-z0-9_-]+|#[0-9A-Fa-f]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|ch|fr)?\b|\b[a-z-]+(?=\s*:)/gu,
  (match) => {
    const token = match[0];
    if (token.startsWith('/*') || token.startsWith('//')) return 'tok-cmt';
    if (token.startsWith('"') || token.startsWith("'")) return 'tok-str';
    if (token.startsWith('@')) return 'tok-kw';
    if (token.startsWith('--')) return 'tok-prop';
    if (token.startsWith('#') || /^\d/u.test(token)) return 'tok-num';
    return 'tok-attr';
  }
);

const highlightSql = (source: string): string => highlightWithRegex(
  source,
  /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b/gu,
  (match) => {
    const token = match[0];
    if (token.startsWith('--') || token.startsWith('/*')) return 'tok-cmt';
    if (token.startsWith("'")) return 'tok-str';
    if (/^\d/u.test(token)) return 'tok-num';
    if (SQL_KEYWORDS.has(token.toUpperCase())) return 'tok-kw';
    return null;
  }
);

const highlightCodeFamily = (source: string, lang: string): string => {
  const isPython = lang === 'py' || lang === 'python';
  const keywords = isPython
    ? PYTHON_KEYWORDS
    : (lang === 'rs' || lang === 'rust')
      ? RUST_KEYWORDS
      : lang === 'go'
        ? GO_KEYWORDS
        : JS_TS_KEYWORDS;
  const pattern = isPython
    ? /#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b0[xX][0-9a-fA-F_]+\b|\b\d+(?:_\d+)*(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b/gu
    : /\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b0[xX][0-9a-fA-F_]+\b|\b\d+(?:_\d+)*(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b/gu;

  return highlightWithRegex(source, pattern, (match) => {
    const token = match[0];
    if (token.startsWith('//') || token.startsWith('/*') || (isPython && token.startsWith('#'))) return 'tok-cmt';
    if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) return 'tok-str';
    if (/^\d/u.test(token)) return 'tok-num';
    if (keywords.has(token)) return 'tok-kw';
    const nextChar = source.slice(match.index + token.length).match(/^\s*\(/u);
    if (nextChar) return 'tok-fn';
    if (/^[A-Z][A-Za-z0-9_]*$/u.test(token) && token.length > 1) return 'tok-type';
    return null;
  });
};

export const highlightCodeHtml = (source: string, rawLang: string): string => {
  if (!source || source.length > MAX_HIGHLIGHT_CHARS) return escapeText(source);
  const lang = rawLang.trim().toLowerCase();
  if (!lang || lang === 'text' || lang === 'txt' || lang === 'plaintext') return escapeText(source);
  if (lang === 'diff' || lang === 'patch') return highlightDiff(source);
  if (lang === 'json' || lang === 'json5' || lang === 'jsonc') return highlightJson(source);
  if (['sh', 'bash', 'zsh', 'shell', 'ps1', 'powershell', 'cmd', 'bat'].includes(lang)) return highlightShell(source);
  if (['yaml', 'yml', 'toml'].includes(lang)) return highlightYamlToml(source);
  if (['html', 'xml', 'svg'].includes(lang)) return highlightHtml(source);
  if (['css', 'scss'].includes(lang)) return highlightCss(source);
  if (lang === 'sql') return highlightSql(source);
  if (['ts', 'typescript', 'tsx', 'js', 'javascript', 'mjs', 'cjs', 'jsx', 'ets', 'arkts', 'py', 'python', 'rs', 'rust', 'go', 'java', 'c', 'cpp', 'cxx', 'h', 'cs', 'csharp'].includes(lang)) {
    return highlightCodeFamily(source, lang);
  }
  return escapeText(source);
};

const extractCodeLanguage = (code: Element | null): string => {
  if (!code) return '';
  const match = /\blanguage-([A-Za-z0-9_+-]+)\b/u.exec(code.className || '');
  return match ? match[1].toLowerCase().slice(0, 20) : '';
};

const displayLanguageLabel = (lang: string): string => {
  if (!lang) return '代码';
  return LANGUAGE_LABELS[lang] ?? lang.toUpperCase();
};

const extractSafeWorkspaceFilePath = (href: string): string | null => {
  const trimmed = href.trim();
  if (!trimmed || trimmed.length > 260) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(trimmed)) return null;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.startsWith('#')) return null;
  if (/[\s<>'"`?\\]/u.test(trimmed)) return null;
  const withoutAnchor = trimmed.replace(/#L\d+(?:-L?\d+)?$/u, '');
  if (!withoutAnchor || withoutAnchor.includes('#')) return null;
  const segments = withoutAnchor.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  const hasSlash = segments.length > 1;
  const hasFileExt = /\.[A-Za-z0-9]{1,12}$/u.test(segments[segments.length - 1]);
  if (!hasSlash && !hasFileExt) return null;
  return withoutAnchor;
};

const enhanceCalloutBlockquote = (blockquote: Element): void => {
  const firstP = blockquote.firstElementChild;
  if (!firstP || firstP.tagName !== 'P') return;
  const firstTextNode = firstP.firstChild;
  if (!firstTextNode || firstTextNode.nodeType !== Node.TEXT_NODE) return;
  const text = firstTextNode.nodeValue ?? '';
  const match = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\n?|[ \t]+)/iu.exec(text);
  if (!match) return;

  const kind = match[1].toLowerCase();
  const label = CALLOUT_LABELS[kind];
  if (!label) return;

  const remainder = text.slice(match[0].length);
  if (remainder) {
    firstTextNode.nodeValue = remainder;
  } else {
    firstTextNode.remove();
    while (firstP.firstChild?.nodeName === 'BR') firstP.firstChild.remove();
  }
  if (!firstP.textContent?.trim() && firstP.children.length === 0) {
    firstP.remove();
  }

  blockquote.classList.add('markdown-callout', `markdown-callout-${kind}`);
  const title = document.createElement('div');
  title.className = 'markdown-callout-title';
  title.textContent = label;
  blockquote.prepend(title);
};

const cache = new Map<string, string>();

export const renderMarkdown = (source: string): string => {
  const cached = cache.get(source);
  if (cached !== undefined) {
    cache.delete(source);
    cache.set(source, cached);
    return cached;
  }
  const parsed = markdown.parse(source, { async: false });
  const fragment = DOMPurify.sanitize(parsed, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'strong', 'em', 'del', 'blockquote', 'ul', 'ol', 'li', 'pre', 'code',
      'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input'],
    ALLOWED_ATTR: ['href', 'title', 'class', 'align', 'start', 'type', 'checked', 'disabled'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false
  });

  fragment.querySelectorAll('a').forEach((link) => {
    const href = link.getAttribute('href') ?? '';
    if (/^(?:https?:\/\/|mailto:)/iu.test(href)) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
      return;
    }
    const workspaceFile = extractSafeWorkspaceFilePath(href);
    if (workspaceFile) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'markdown-file-link';
      button.setAttribute('data-open-workspace-file', workspaceFile);
      button.title = `预览工作区文件：${workspaceFile}`;
      while (link.firstChild) button.append(link.firstChild);
      if (!button.textContent?.trim()) button.textContent = workspaceFile;
      link.replaceWith(button);
      return;
    }
    link.removeAttribute('href');
  });

  fragment.querySelectorAll('input').forEach((input) => {
    input.type = 'checkbox';
    input.disabled = true;
  });

  fragment.querySelectorAll('blockquote').forEach((blockquote) => {
    enhanceCalloutBlockquote(blockquote);
  });

  fragment.querySelectorAll('table').forEach((table) => {
    const scroll = document.createElement('div');
    scroll.className = 'markdown-table-scroll';
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', '表格（可横向滚动）');
    table.replaceWith(scroll);
    scroll.append(table);
  });

  fragment.querySelectorAll('pre').forEach((block) => {
    block.tabIndex = 0;
    const code = block.querySelector('code');
    const lang = extractCodeLanguage(code);
    const rawSource = code?.textContent ?? '';
    const inlineDiagramSvg = lang === 'mermaid'
      ? renderMermaidToInlineSvg(rawSource)
      : (lang === 'svg' ? sanitizeInlineDiagramSvg(rawSource) : null);
    if (code && lang) {
      code.innerHTML = highlightCodeHtml(rawSource, lang);
    }
    const wrap = document.createElement('div');
    wrap.className = 'markdown-code-block';
    if (lang) wrap.setAttribute('data-language', lang);

    const header = document.createElement('div');
    header.className = 'markdown-code-header';

    const langBadge = document.createElement('span');
    langBadge.className = 'markdown-code-lang';
    langBadge.textContent = displayLanguageLabel(lang);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'markdown-code-copy';
    copyBtn.setAttribute('data-action', 'copy-code-block');
    copyBtn.setAttribute('aria-label', '复制代码');
    copyBtn.title = '复制代码';
    copyBtn.textContent = '复制';

    if (inlineDiagramSvg) {
      wrap.classList.add('markdown-diagram-block');
      const actions = document.createElement('span');
      actions.className = 'markdown-code-actions';
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'markdown-code-copy markdown-diagram-toggle';
      toggleBtn.setAttribute('data-action', 'toggle-diagram-view');
      toggleBtn.setAttribute('data-diagram-view', 'diagram');
      toggleBtn.setAttribute('aria-label', '查看源码');
      toggleBtn.title = '查看源码';
      toggleBtn.textContent = '源码';
      actions.append(toggleBtn, copyBtn);
      header.append(langBadge, actions);

      const stage = document.createElement('div');
      stage.className = 'markdown-diagram-stage';
      stage.innerHTML = inlineDiagramSvg;

      block.hidden = true;
      block.replaceWith(wrap);
      wrap.append(header, stage, block);
    } else {
      header.append(langBadge, copyBtn);
      block.replaceWith(wrap);
      wrap.append(header, block);
    }
  });

  const wrapper = document.createElement('div');
  wrapper.append(fragment);
  const html = wrapper.innerHTML;
  if (source.length <= 128_000) {
    cache.set(source, html);
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
  }
  return html;
};
