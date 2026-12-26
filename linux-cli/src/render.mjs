const PHASE_LABELS = Object.freeze({
  'run.started': '任务开始',
  'runtime.phase': '阶段',
  'runtime.heartbeat': '活动',
  'approval.requested': '等待审批',
  'approval.resolved': '审批结果',
  'clarification.requested': '等待补充说明',
  'clarification.resolved': '补充说明结果',
  'action_intent.created': '受控动作',
  'tool.call_requested': '工具调用',
  'tool.result': '工具结果',
  'tool.started': '工具开始',
  'tool.completed': '工具完成',
  'model.route_resolved': '模型路由',
  'model.vision_switched': '切换视觉模型',
  'model.vision_restored': '切回主模型',
  'model.stream_retry': '流式重试',
  'workspace.snapshot': '工作区快照',
  'connectors.loaded': '连接器就绪',
  'thread.created': '新建会话',
  'execution_profile.selected': '执行画像',
  'verification.started': '开始验收',
  'verification.completed': '验收完成',
  'harness.progress': '运行进度',
  'subagent.started': '子代理启动',
  'subagent.progress': '子代理进度',
  'subagent.completed': '子代理完成',
  'subagent.integrated': '子代理合并',
  'council.started': '专家团启动',
  'council.phase': '专家团阶段',
  'council.completed': '专家团裁决',
  'runtime.error': '错误',
  'run.completed': '完成',
  'run.failed': '失败',
  'run.cancelled': '取消'
});

const ANSI = Object.freeze({
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',
  strike: '\x1b[9m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m'
});

const CALLOUT_STYLES = Object.freeze({
  note: { label: '说明', color: ANSI.blue },
  tip: { label: '提示', color: ANSI.green },
  important: { label: '重要', color: ANSI.magenta },
  warning: { label: '注意', color: ANSI.yellow },
  caution: { label: '警告', color: ANSI.red }
});

const ANSI_STRIP_RE = /\x1b\[[0-9;]*m/gu;

const paint = (text, codes, enabled) => (enabled && codes ? `${codes}${text}${ANSI.reset}` : text);

const isWideCodePoint = (cp) => (
  (cp >= 0x1100 && cp <= 0x115f)
  || cp === 0x2329 || cp === 0x232a
  || (cp >= 0x2e80 && cp <= 0x303e)
  || (cp >= 0x3040 && cp <= 0xa4cf)
  || (cp >= 0xac00 && cp <= 0xd7a3)
  || (cp >= 0xf900 && cp <= 0xfaff)
  || (cp >= 0xfe10 && cp <= 0xfe19)
  || (cp >= 0xfe30 && cp <= 0xfe6f)
  || (cp >= 0xff00 && cp <= 0xff60)
  || (cp >= 0xffe0 && cp <= 0xffe6)
  || (cp >= 0x1f300 && cp <= 0x1f9ff)
  || (cp >= 0x20000 && cp <= 0x3fffd)
);

export function terminalDisplayWidth(value) {
  const plain = String(value ?? '').replace(ANSI_STRIP_RE, '');
  let width = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) continue;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

const padTerminalCell = (text, targetWidth, align = 'left') => {
  const w = terminalDisplayWidth(text);
  const gap = Math.max(0, targetWidth - w);
  if (align === 'right') return `${' '.repeat(gap)}${text}`;
  if (align === 'center') {
    const left = Math.floor(gap / 2);
    return `${' '.repeat(left)}${text}${' '.repeat(gap - left)}`;
  }
  return `${text}${' '.repeat(gap)}`;
};

const renderInlineMarkdown = (line, color) => {
  const codeSpans = [];
  let text = String(line ?? '').replace(/`([^`\n]+)`/gu, (_m, code) => {
    const idx = codeSpans.length;
    codeSpans.push(paint(` ${code} `, `${ANSI.cyan}`, color));
    return `\u0000CODE${idx}\u0000`;
  });

  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/gu, (_m, label, href) => {
    const styledLabel = paint(label, `${ANSI.underline}${ANSI.blue}`, color);
    const styledHref = paint(` (${href})`, ANSI.dim, color);
    return `${styledLabel}${styledHref}`;
  });
  text = text.replace(/\*\*([^*\n]+)\*\*/gu, (_m, inner) => paint(inner, ANSI.bold, color));
  text = text.replace(/__([^_\n]+)__/gu, (_m, inner) => paint(inner, ANSI.bold, color));
  text = text.replace(/~~([^~\n]+)~~/gu, (_m, inner) => paint(inner, ANSI.strike, color));
  text = text.replace(/(^|[\s(（\[])\*([^*\n]+)\*(?=[\s).,，。；：!?\]）]|$)/gu, (_m, pre, inner) => `${pre}${paint(inner, ANSI.italic, color)}`);

  return text.replace(/\u0000CODE(\d+)\u0000/gu, (_m, idx) => codeSpans[Number(idx)] ?? '');
};

const isTableSeparatorLine = (line) => /^\|?[\s:-]+\|[\s|:-]*$/u.test(line.trim());

const splitMarkdownTableRow = (line) => line.trim().replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((cell) => cell.trim());

const parseTableAlignments = (separatorLine) => splitMarkdownTableRow(separatorLine).map((cell) => {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return 'left';
});

const renderMarkdownTable = (headerLine, separatorLine, bodyLines, color) => {
  const alignments = parseTableAlignments(separatorLine);
  const rawRows = [splitMarkdownTableRow(headerLine), ...bodyLines.map(splitMarkdownTableRow)];
  const colCount = Math.max(...rawRows.map((row) => row.length));
  const renderedRows = rawRows.map((row, rowIndex) => {
    const cells = [];
    for (let c = 0; c < colCount; c += 1) {
      const cellText = renderInlineMarkdown(row[c] ?? '', color);
      cells.push(rowIndex === 0 ? paint(cellText, ANSI.bold, color) : cellText);
    }
    return cells;
  });
  const colWidths = Array.from({ length: colCount }, (_, c) =>
    Math.max(3, ...renderedRows.map((row) => terminalDisplayWidth(row[c])))
  );
  const borderColor = (s) => paint(s, ANSI.gray, color);
  const top = borderColor(`┌${colWidths.map((w) => '─'.repeat(w + 2)).join('┬')}┐`);
  const mid = borderColor(`├${colWidths.map((w) => '─'.repeat(w + 2)).join('┼')}┤`);
  const bot = borderColor(`└${colWidths.map((w) => '─'.repeat(w + 2)).join('┴')}┘`);
  const bar = borderColor('│');

  const lines = [top];
  renderedRows.forEach((row, rowIndex) => {
    const content = row.map((cell, c) => ` ${padTerminalCell(cell, colWidths[c], alignments[c] ?? 'left')} `).join(bar);
    lines.push(`${bar}${content}${bar}`);
    if (rowIndex === 0) lines.push(mid);
  });
  lines.push(bot);
  return lines;
};

/**
 * Format Markdown into scannable terminal output with aligned CJK-aware tables,
 * framed code blocks, callouts, and optional ANSI styling.
 */
export function renderTerminalMarkdown(source, { color = true, width = 84 } = {}) {
  const text = String(source ?? '').replace(/\r\n?/gu, '\n');
  if (!text.trim()) return '';
  const lines = text.split('\n');
  const ruleWidth = Math.max(36, Math.min(100, Number(width) || 84));
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^```([A-Za-z0-9_+-]*)\s*$/u.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1].toLowerCase();
      const label = lang ? ` ${lang} ` : ' code ';
      const isDiff = lang === 'diff' || lang === 'patch';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const topRule = `╭─${label}${'─'.repeat(Math.max(4, ruleWidth - terminalDisplayWidth(label) - 3))}`;
      const botRule = `╰${'─'.repeat(Math.max(6, ruleWidth - 1))}`;
      out.push(paint(topRule, ANSI.gray, color));
      for (const codeLine of codeLines) {
        let styled = codeLine;
        if (color && isDiff) {
          if (codeLine.startsWith('+++') || codeLine.startsWith('---') || codeLine.startsWith('diff --git ')) {
            styled = paint(codeLine, `${ANSI.bold}${ANSI.gray}`, true);
          } else if (codeLine.startsWith('@@')) {
            styled = paint(codeLine, `${ANSI.bold}${ANSI.cyan}`, true);
          } else if (codeLine.startsWith('+')) {
            styled = paint(codeLine, ANSI.green, true);
          } else if (codeLine.startsWith('-')) {
            styled = paint(codeLine, ANSI.red, true);
          }
        }
        out.push(`${paint('│', ANSI.gray, color)} ${styled}`);
      }
      out.push(paint(botRule, ANSI.gray, color));
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/u.test(trimmed)) {
      out.push(paint('─'.repeat(Math.min(60, ruleWidth)), ANSI.gray, color));
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,6})\s+(.+)$/u.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = renderInlineMarkdown(headingMatch[2].trim(), color);
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      if (level === 1) {
        out.push(paint(headingText, `${ANSI.bold}${ANSI.cyan}`, color));
        out.push(paint('═'.repeat(Math.min(ruleWidth, Math.max(12, terminalDisplayWidth(headingText) + 4))), ANSI.cyan, color));
      } else if (level === 2) {
        out.push(paint(`▸ ${headingText}`, `${ANSI.bold}${ANSI.cyan}`, color));
      } else {
        out.push(paint(headingText, ANSI.bold, color));
      }
      i += 1;
      continue;
    }

    // Markdown table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headerLine = trimmed;
      const sepLine = lines[i + 1];
      const bodyLines = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim()) {
        bodyLines.push(lines[i]);
        i += 1;
      }
      out.push(...renderMarkdownTable(headerLine, sepLine, bodyLines, color));
      continue;
    }

    // Blockquote & GitHub Callout alerts
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/u, ''));
        i += 1;
      }
      const firstLine = quoteLines[0] ?? '';
      const calloutMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$/iu.exec(firstLine);
      if (calloutMatch) {
        const style = CALLOUT_STYLES[calloutMatch[1].toLowerCase()] ?? CALLOUT_STYLES.note;
        const bar = paint('┃', style.color, color);
        out.push(`${bar} ${paint(style.label, `${ANSI.bold}${style.color}`, color)}`);
        const rest = [
          ...(calloutMatch[2] ? [calloutMatch[2]] : []),
          ...quoteLines.slice(1)
        ];
        for (const q of rest) {
          out.push(`${bar} ${renderInlineMarkdown(q, color)}`);
        }
      } else {
        const bar = paint('│', ANSI.gray, color);
        for (const q of quoteLines) {
          out.push(`${bar} ${paint(renderInlineMarkdown(q, color), ANSI.dim, color)}`);
        }
      }
      continue;
    }

    // Lists & task checkboxes
    const listMatch = /^(\s*)(?:([-*+])\s+(?:\[( |x|X)\]\s+)?|(\d+)\.\s+)(.*)$/u.exec(raw);
    if (listMatch) {
      const indent = ' '.repeat(Math.min(8, listMatch[1].length));
      const checkbox = listMatch[3];
      const orderedNum = listMatch[4];
      const body = renderInlineMarkdown(listMatch[5], color);
      if (checkbox !== undefined) {
        const mark = checkbox.toLowerCase() === 'x'
          ? paint('☑', ANSI.green, color)
          : paint('☐', ANSI.gray, color);
        out.push(`${indent}${mark} ${body}`);
      } else if (orderedNum) {
        out.push(`${indent}${paint(`${orderedNum}.`, ANSI.cyan, color)} ${body}`);
      } else {
        out.push(`${indent}${paint('•', ANSI.cyan, color)} ${body}`);
      }
      i += 1;
      continue;
    }

    // Normal paragraph line
    out.push(renderInlineMarkdown(raw, color));
    i += 1;
  }

  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

function plainHumanEventLine(event) {
  const kind = event?.kind ?? 'event';
  const label = PHASE_LABELS[kind] ?? kind;
  const payload = event?.payload ?? {};
  if (kind === 'run.started') return `${label}  ${event.runId ?? ''}  mode=${payload.executionMode ?? ''}`.trim();
  if (kind === 'runtime.phase') return `${label}  ${payload.phase ?? ''}`.trim();
  if (kind === 'runtime.heartbeat') return `${label}  ${payload.state ?? ''}`.trim();
  if (kind === 'approval.requested') {
    const op = payload.toolName || payload.capability || '';
    const netUrl = typeof payload.networkUrl === 'string' && payload.networkUrl.trim()
      ? payload.networkUrl.trim()
      : payload.host
        ? `${payload.scheme ? `${payload.scheme}://` : 'https://'}${payload.host}${Number.isInteger(payload.port) ? `:${payload.port}` : ''}${payload.path ?? ''}`
        : '';
    const target = netUrl
      ? `${payload.method ? `${String(payload.method).toUpperCase()} ` : ''}${netUrl}`
      : payload.command || payload.path || '';
    return `${label}  ${op}${target ? `  ${String(target).slice(0, 140)}` : ''}`.trim();
  }
  if (kind === 'approval.resolved') {
    const ok = payload.approved === true || payload.state === 'APPROVED';
    return `${label}  ${ok ? '批准' : '拒绝'}`;
  }
  if (kind === 'clarification.requested') {
    return `${label}  ${String(payload.question ?? '').replace(/\s+/gu, ' ').slice(0, 120)}`.trim();
  }
  if (kind === 'clarification.resolved') {
    return `${label}  ${payload.state ?? ''}${payload.answerPreview ? `  ${payload.answerPreview}` : ''}`.trim();
  }
  if (kind === 'model.route_resolved') {
    const base = [payload.provider, payload.model].filter(Boolean).join(' ');
    const vision = payload.visionModel ? `  vision=${payload.visionModel}` : '';
    return `${label}  ${base}${vision}`.trim();
  }
  if (kind === 'model.vision_switched') {
    return `${label}  ${payload.fromModel ?? '主模型'} -> ${payload.toModel ?? '视觉模型'}${payload.imageCount ? ` (${payload.imageCount} 张图片)` : ''}`.trim();
  }
  if (kind === 'model.vision_restored') {
    return `${label}  ${payload.fromModel ?? '视觉模型'} -> ${payload.toModel ?? '主模型'}${payload.ok === false ? ' [异常]' : ''}`.trim();
  }
  if (kind === 'model.stream_retry') {
    return `${label}  attempt=${payload.streamAttempt ?? ''}  discarded=${payload.discardedTextChars ?? 0}`.trim();
  }
  if (kind === 'workspace.snapshot') {
    return `${label}  ${payload.rootLabel ?? ''}  entries=${payload.entryCount ?? 0}`.trim();
  }
  if (kind === 'connectors.loaded') {
    return `${label}  ready=${payload.ready ?? 0}/${payload.count ?? 0}`.trim();
  }
  if (kind === 'thread.created') {
    return `${label}  ${payload.threadId ?? ''}  ${payload.title ?? ''}`.trim();
  }
  if (kind === 'execution_profile.selected') {
    return `${label}  ${payload.executionProfileId ?? ''} (${payload.source ?? 'rule'})`.trim();
  }
  if (kind === 'verification.completed') {
    return `${label}  ${payload.status ?? ''}${payload.summary ? `  ${String(payload.summary).slice(0, 140)}` : ''}`.trim();
  }
  if (kind === 'harness.progress') {
    return `${label}  tools=${payload.toolResults ?? 0}  writes=${payload.writesApplied ?? 0}`.trim();
  }
  if (kind === 'subagent.started' || kind === 'subagent.completed') {
    const state = payload.state ? `  ${payload.state}` : '';
    const role = payload.role ? `  [${payload.role}]` : '';
    const model = payload.model ? `  model=${payload.model}` : '';
    return `${label}  ${payload.name ?? payload.agentId ?? ''}${role}${state}${model}`.trim();
  }
  if (kind === 'subagent.progress') {
    return `${label}  ${payload.name ?? payload.agentId ?? ''}  ${payload.toolName ?? ''}`.trim();
  }
  if (kind === 'subagent.integrated') {
    return `${label}  ${payload.agentId ?? ''}  action=${payload.action ?? ''}`.trim();
  }
  if (kind === 'council.started') {
    const count = Array.isArray(payload.experts) ? payload.experts.length : (payload.expertCount ?? 0);
    const topic = payload.topic ? `  ${String(payload.topic).replace(/\s+/gu, ' ').slice(0, 90)}` : '';
    return `${label}  ${payload.presetLabel ?? payload.preset ?? '专家团'}  ${count} 位专家${topic}`.trim();
  }
  if (kind === 'council.phase') {
    const phaseName = payload.phase === 'PROPOSALS' ? '独立提案'
      : payload.phase === 'CRITIQUE' ? '交叉质疑'
        : payload.phase === 'SYNTHESIS' ? '主席综合'
          : (payload.phase ?? '');
    const roundText = payload.round && payload.roundsPlanned ? ` (${payload.round}/${payload.roundsPlanned})` : '';
    return `${label}  ${phaseName}${roundText}`.trim();
  }
  if (kind === 'council.completed') {
    const outcome = payload.outcome ?? 'COMPLETED';
    const conf = payload.confidence ? ` (${payload.confidence})` : '';
    const tally = Number.isInteger(payload.succeededCount) && Number.isInteger(payload.expertCount)
      ? `  ${payload.succeededCount}/${payload.expertCount} 成功`
      : '';
    const verdict = payload.verdictPreview ? `  ${String(payload.verdictPreview).replace(/\s+/gu, ' ').slice(0, 110)}` : '';
    return `${label}  ${outcome}${conf}${tally}${verdict}`.trim();
  }
  if (kind === 'runtime.error' || kind === 'run.failed') return `${label}  ${payload.code ?? payload.message ?? ''}`.trim();
  if (kind === 'run.completed') return '完成  SUCCEEDED';
  if (kind === 'tool.call_requested' || kind === 'tool.result') {
    const name = payload.name ?? payload.tool ?? '';
    const netUrl = typeof payload.url === 'string' && payload.url.trim()
      ? payload.url.trim()
      : payload.host
        ? `${payload.scheme ? `${payload.scheme}://` : 'https://'}${payload.host}${Number.isInteger(payload.port) ? `:${payload.port}` : ''}${payload.path ?? ''}`
        : '';
    const target = name === 'task.plan'
      ? [payload.focus, payload.summary].filter((v) => typeof v === 'string' && v.trim()).join(' · ')
      : payload.query
        ? String(payload.query)
        : payload.browserAction
          ? String(payload.browserAction)
          : netUrl
            ? `${name === 'network.request' && payload.method ? `${String(payload.method).toUpperCase()} ` : ''}${netUrl}`
            : payload.command
              ? [payload.command, ...(Array.isArray(payload.args) ? payload.args : [])].join(' ')
              : payload.path || '';
    const statusSuffix = kind === 'tool.result'
      ? (payload.ok === false ? `  [失败${payload.errorCode ? `: ${payload.errorCode}` : ''}]` : '  [完成]')
      : '';
    return `${label}  ${name}${target ? `  ${String(target).slice(0, 140)}` : ''}${statusSuffix}`.trim();
  }
  if (kind === 'tool.started' || kind === 'tool.completed') return `${label}  ${payload.tool ?? payload.name ?? ''}`.trim();
  return `${label}  ${event.runId ?? ''}`.trim();
}

export function humanEventLine(event, { color = false } = {}) {
  const plain = plainHumanEventLine(event);
  if (!color) return plain;
  const kind = event?.kind ?? 'event';
  if (kind === 'run.completed') return paint(`✓ ${plain}`, ANSI.green, true);
  if (kind === 'runtime.error' || kind === 'run.failed') return paint(`✗ ${plain}`, ANSI.red, true);
  if (kind === 'run.cancelled') return paint(`⚠ ${plain}`, ANSI.yellow, true);
  if (kind === 'approval.requested' || kind === 'clarification.requested') return paint(`⚠ ${plain}`, ANSI.yellow, true);
  if (kind === 'verification.completed') {
    const passed = String(event?.payload?.status ?? '').toUpperCase() === 'PASS';
    return paint(`${passed ? '✓' : '⚠'} ${plain}`, passed ? ANSI.green : ANSI.yellow, true);
  }
  return paint(`· ${plain}`, ANSI.gray, true);
}

export function isRuntimeEvent(value) {
  return Boolean(value && value.type === 'runtime_event' && typeof value.kind === 'string');
}

export function formatHumanCommandResult(command, subcommand, result, { color = false, width = 84 } = {}) {
  if (!result || typeof result !== 'object') return `${String(result ?? '')}\n`;
  if (typeof result.text === 'string' && result.text) {
    if (color && command === 'task') {
      const formatted = renderTerminalMarkdown(result.text, { color: true, width });
      return `${formatted}\n`;
    }
    return `${result.text}\n`;
  }
  if (command === 'thread') {
    const op = subcommand ?? 'list';
    if (op === 'list' && Array.isArray(result.threads)) {
      if (result.threads.length === 0) return '暂无会话记录\n';
      const lines = result.threads.map((item) => {
        const id = item.id ?? item.threadId ?? '';
        const title = String(item.title ?? '').replace(/\s+/gu, ' ').slice(0, 80);
        const status = item.status ?? item.state ?? '';
        return `${id}  ${status ? `[${status}] ` : ''}${title}`.trim();
      });
      return `${lines.join('\n')}\n`;
    }
    if ((op === 'get' || op === 'create' || op === 'fork') && result.thread) {
      const t = result.thread;
      return `会话  ${t.id ?? t.threadId ?? ''}  ${t.title ?? ''}  turns=${Array.isArray(t.turns) ? t.turns.length : 0}\n`;
    }
  }
  if (command === 'tools' && Array.isArray(result.tools)) {
    if (result.tools.length === 0) return '无可用工具\n';
    const lines = result.tools.map((tool) => {
      const name = typeof tool === 'string' ? tool : tool?.name ?? '';
      const mode = tool?.readOnly === true ? 'read-only' : 'controlled';
      const desc = tool?.description ? `  ${String(tool.description).replace(/\s+/gu, ' ').slice(0, 90)}` : '';
      return `${name}  [${mode}]${desc}`;
    });
    return `${lines.join('\n')}\n`;
  }
  if (command === 'cancel') {
    if (Array.isArray(result.requests)) {
      if (result.requests.length === 0) return '暂无取消请求\n';
      return `${result.requests.map((r) => `${r.runId ?? ''}  ${r.reason ?? ''}  ${r.requestedBy ?? ''}`.trim()).join('\n')}\n`;
    }
    if (result.runId) return `已记录取消请求  runId=${result.runId}\n`;
  }
  if (command === 'memory' && Array.isArray(result.memories)) {
    if (result.memories.length === 0) return '暂无记忆记录\n';
    return `${result.memories.map((m) => `${m.id ?? m.memoryId ?? ''}  [${m.status ?? ''}]  ${String(m.statement ?? '').slice(0, 100)}`).join('\n')}\n`;
  }
  if (command === 'skill') {
    if (Array.isArray(result.skills)) {
      if (result.skills.length === 0) return '暂无技能记录\n';
      return `${result.skills.map((s) => `${s.id ?? ''}  [${s.source === 'builtin' ? 'builtin' : (s.enabled === false ? 'user:disabled' : 'user')}]  ${s.name ?? ''}  ${String(s.description ?? '').slice(0, 80)}`.trim()).join('\n')}\n`;
    }
    if (result.deleted && result.skill) {
      return `已删除技能  ${result.skill.id ?? ''}  ${result.skill.name ?? ''}\n`;
    }
    if (result.skill) {
      const s = result.skill;
      const matches = Array.isArray(s.matches) && s.matches.length ? `  triggers=${s.matches.join(',')}` : '';
      return `技能  ${s.id ?? ''}  [${s.source ?? 'user'}${s.enabled === false ? ':disabled' : ''}]  ${s.name ?? ''}${matches}\n${s.description ?? ''}\n`;
    }
  }
  if (command === 'council') {
    if (Array.isArray(result.councils)) {
      if (result.councils.length === 0) return '暂无专家团记录\n';
      return `${result.councils.map((c) => {
        const tag = c.source === 'builtin' ? 'builtin' : (c.enabled === false ? 'user:disabled' : 'user');
        const count = Array.isArray(c.experts) ? c.experts.length : (c.expertCount ?? 0);
        return `${c.id ?? ''}  [${tag}]  ${c.name ?? ''}  (${count} 位专家, ${c.rounds ?? 2} 轮)  ${String(c.description ?? '').slice(0, 72)}`.trim();
      }).join('\n')}\n`;
    }
    if (result.deleted && result.council) {
      return `已删除专家团  ${result.council.id ?? ''}  ${result.council.name ?? ''}\n`;
    }
    if (result.council) {
      const c = result.council;
      const matches = Array.isArray(c.matches) && c.matches.length ? `  triggers=${c.matches.join(',')}` : '';
      const roster = Array.isArray(c.experts) ? c.experts.map((e) => e.name).join(' / ') : '';
      return `专家团  ${c.id ?? ''}  [${c.source ?? 'user'}${c.enabled === false ? ':disabled' : ''}]  ${c.name ?? ''}  rounds=${c.rounds ?? 2}${matches}\n${c.description ?? ''}${roster ? `\n阵容：${roster}` : ''}\n`;
    }
  }
  if (command === 'connector') {
    if (Array.isArray(result.templates)) {
      if (result.templates.length === 0) return '暂无连接器模板\n';
      return `${result.templates.map((t) => `${t.templateId ?? ''}  [${t.type ?? ''}]  ${t.name ?? ''}  ${String(t.description ?? '').slice(0, 80)}`.trim()).join('\n')}\n`;
    }
    if (Array.isArray(result.connectors)) {
      if (result.connectors.length === 0) return '暂无已配置的连接器\n';
      return `${result.connectors.map((c) => {
        const status = c.enabled === false ? 'disabled' : 'enabled';
        const mode = c.allowWrite ? 'read+write(approval)' : 'read-only';
        const secret = c.secretStatus && c.secretStatus !== 'none' ? `  secret=${c.secretStatus}` : '';
        return `${c.id ?? ''}  [${c.type ?? ''}:${status}]  [${mode}]${secret}  ${c.name ?? ''}`.trim();
      }).join('\n')}\n`;
    }
    if (result.test) {
      const t = result.test;
      const status = t.ok ? 'OK' : 'FAILED';
      const detail = t.error ? `\n错误  ${t.error}` : '';
      const tools = Array.isArray(t.tools) && t.tools.length
        ? `\n工具  ${t.tools.map((tool) => `${tool.name}(${tool.readOnly ? 'read' : 'write'})`).join(', ')}`
        : '';
      return `连接测试  ${t.connectorId ?? ''}  [${status}]  ${t.latencyMs ?? 0}ms  ${t.summary ?? ''}${tools}${detail}\n`;
    }
    if (result.deleted && result.connector) {
      return `已删除连接器  ${result.connector.id ?? ''}  ${result.connector.name ?? ''}\n`;
    }
    if (result.connector) {
      const c = result.connector;
      const mode = c.allowWrite ? 'read+write(approval)' : 'read-only';
      return `连接器  ${c.id ?? ''}  [${c.type ?? ''}:${c.enabled === false ? 'disabled' : 'enabled'}]  [${mode}]  secret=${c.secretStatus ?? 'none'}  ${c.name ?? ''}\n`;
    }
  }
  if (command === 'schedule') {
    const formatNext = (ms) => (typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toLocaleString('zh-CN') : '-');
    if (Array.isArray(result.schedules)) {
      if (result.schedules.length === 0) return '暂无定时任务\n';
      return `${result.schedules.map((s) => {
        const state = s.running ? 'running' : (s.enabled === false ? 'disabled' : 'enabled');
        const ws = s.unboundProject || !s.workspacePath ? '通用对话' : s.workspacePath;
        const last = s.lastRunStatus ? `  last=${s.lastRunStatus}` : '';
        return `${s.id ?? ''}  [${state}]  ${s.scheduleSummary ?? ''}  next=${formatNext(s.nextRunAtMs)}  ws=${ws}${last}  ${s.name ?? ''}`.trim();
      }).join('\n')}\n`;
    }
    if (result.deleted && result.schedule) {
      return `已删除定时任务  ${result.schedule.id ?? ''}  ${result.schedule.name ?? ''}\n`;
    }
    if (Array.isArray(result.results)) {
      const skippedCount = Array.isArray(result.skipped) ? result.skipped.length : 0;
      return `定时调度完成  claimed=${result.claimed ?? result.results.length}  skipped=${skippedCount}\n`;
    }
    if (result.schedule) {
      const s = result.schedule;
      const state = s.running ? 'running' : (s.enabled === false ? 'disabled' : 'enabled');
      const ws = s.unboundProject || !s.workspacePath ? '通用对话' : s.workspacePath;
      return `定时任务  ${s.id ?? ''}  [${state}]  ${s.scheduleSummary ?? ''}  next=${formatNext(s.nextRunAtMs)}  ws=${ws}\n${s.name ?? ''}\n`;
    }
  }
  if (command === 'git-audit' && Array.isArray(result.checkpoints)) {
    if (result.checkpoints.length === 0) return '暂无 Git 审计记录\n';
    return `${result.checkpoints.map((c) => `${c.checkpointId ?? c.id ?? ''}  run=${c.runId ?? '-'}  ${c.reason ?? c.status ?? ''}`.trim()).join('\n')}\n`;
  }
  if (command === 'execution-state' && Array.isArray(result.records)) {
    if (result.records.length === 0) return '暂无执行状态记录\n';
    return `${result.records.map((r) => `${r.id ?? r.recordId ?? ''}  [${r.recordType ?? r.type ?? ''}:${r.state ?? r.status ?? ''}]`).join('\n')}\n`;
  }
  if (command === 'model-profile' && Array.isArray(result.profiles)) {
    if (result.profiles.length === 0) return '暂无模型画像记录\n';
    return `${result.profiles.map((p) => `${p.candidateKey ?? p.id ?? ''}  [${p.status ?? ''}]  ${p.scenarioKey ?? ''}`.trim()).join('\n')}\n`;
  }
  if (command === 'plugin' && Array.isArray(result.plugins)) {
    if (result.plugins.length === 0) return '暂无已注册插件\n';
    return `${result.plugins.map((p) => `${p.pluginId ?? p.name ?? ''}  [${p.status ?? 'ACTIVE'}]  v${p.version ?? '0.0.0'}`).join('\n')}\n`;
  }
  if (command === 'diagnose') {
    if (Array.isArray(result.rsiBacklog)) {
      const lines = [
        `跨任务 RSI 聚合完成  scope=${result.workspaceLabel ?? '全部本地项目'}  scanned=${result.scannedThreadCount ?? 0}  analyzed=${result.analyzedThreadCount ?? 0}  errors=${result.errorThreadCount ?? 0}  highTurn=${result.highTurnThreadCount ?? 0}  hardFailures=${result.totalHardFailures ?? 0}`
      ];
      if (Array.isArray(result.topErrorCodes) && result.topErrorCodes.length > 0) {
        lines.push('高频错误码：');
        for (const item of result.topErrorCodes.slice(0, 6)) {
          lines.push(`  - ${item.code}: ${item.threadCount} 任务 / ${item.occurrenceCount} 次`);
        }
      }
      if (result.rsiBacklog.length > 0) {
        lines.push('RSI 改进清单：');
        for (const item of result.rsiBacklog.slice(0, 8)) {
          const covered = item.alreadyCoveredBySkill?.enabled ? ` [已覆盖:${item.alreadyCoveredBySkill.name}]` : '';
          lines.push(`  - [${item.priority}] [${item.dimensionLabel ?? item.dimension}] ${item.title} (${item.affectedThreadCount} 任务, 收益分 ${item.impactScore})${covered}`);
          if (item.verificationProbe) lines.push(`    验证: ${item.verificationProbe}`);
        }
      } else {
        lines.push('暂无高置信度跨任务 RSI 演进项。');
      }
      if (result.topRsiShortNote) lines.push(`手打 RSI 改进：${result.topRsiShortNote}`);
      return `${lines.join('\n')}\n`;
    }
    if (result.threads && typeof result.threads === 'object' && !Array.isArray(result.threads)) {
      const entries = Object.entries(result.threads);
      if (entries.length === 0) return '错误索引扫描完成：未发现含错误任务。\n';
      const lines = [`错误索引扫描完成：共 ${entries.length} 个含错误任务`];
      for (const [tid, info] of entries.slice(0, 20)) {
        const codes = Array.isArray(info?.errorCodes) && info.errorCodes.length > 0 ? info.errorCodes.slice(0, 4).join(', ') : '-';
        lines.push(`  - ${tid}  errors=${info?.errorCount ?? 0}  hard=${info?.hardFailureCount ?? 0}  codes=[${codes}]`);
      }
      return `${lines.join('\n')}\n`;
    }
    const threadId = result.thread?.id ?? result.threadId ?? '';
    const runs = Array.isArray(result.runs) ? result.runs.length : 0;
    const issues = Array.isArray(result.issues) ? result.issues.length : 0;
    const lines = [`诊断完成  thread=${threadId || '-'}  runs=${runs}  issues=${issues}`];
    if (Array.isArray(result.preliminarySignals) && result.preliminarySignals.length > 0) {
      lines.push('初筛信号：');
      for (const sig of result.preliminarySignals.slice(0, 6)) {
        lines.push(`  - [${sig.severity ?? 'INFO'}] ${sig.code}: ${sig.summary}`);
      }
    }
    if (Array.isArray(result.rsiSuggestions) && result.rsiSuggestions.length > 0) {
      lines.push('RSI 改进建议：');
      for (const item of result.rsiSuggestions.slice(0, 5)) {
        lines.push(`  - [${item.priority}] [${item.dimensionLabel ?? item.dimension}] ${item.title}`);
        if (item.verificationProbe) lines.push(`    验证: ${item.verificationProbe}`);
      }
    }
    if (result.rsiShortNote) lines.push(`手打 RSI 改进：${result.rsiShortNote}`);
    return `${lines.join('\n')}\n`;
  }
  return `${JSON.stringify(result, null, 2)}\n`;
}
