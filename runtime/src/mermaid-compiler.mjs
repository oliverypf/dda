// Zero-dependency offline Mermaid-to-DDA-Diagram-Spec compiler.
// Supports:
//   - flowchart / graph (LR, RL, TD, TB) with typed node shapes, <br/> multi-line labels,
//     chained edges, dotted/thick/bidirectional arrows, classDef/class/style tone hints,
//     and subgraphs (2..5 subgraphs -> topology stages[], >5 -> architecture layers[], 0..1 -> flowchart).
//   - sequenceDiagram with participant/actor aliases, sync/async/dotted arrows, and
//     rect/loop/alt/opt/par phase grouping bands.
//   - stateDiagram / stateDiagram-v2 with [*] start/end, labels, aliases, and composite states.

const cleanLine = (line) => String(line ?? '').trim();

const stripCommentsAndFrontmatter = (source) => {
  let text = String(source ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
  // Strip optional YAML frontmatter
  if (text.trimStart().startsWith('---\n')) {
    const start = text.indexOf('---\n');
    const end = text.indexOf('\n---', start + 4);
    if (end >= 0) text = text.slice(end + 4);
  }
  // Strip %%{init: ...}%% directives
  text = text.replace(/%%\{[\s\S]*?\}%%/gu, '');
  return text
    .split('\n')
    .map((line) => line.replace(/%%.*$/u, '').trim())
    .filter(Boolean);
};

const unquote = (raw) => {
  const s = String(raw ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
};

const splitNodeLabelAndDetail = (rawText) => {
  const cleaned = unquote(rawText)
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/\\n/gu, '\n')
    .replace(/<\/?[a-z][^>]*>/giu, '')
    .trim();
  const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return { label: '', detail: '' };
  if (lines.length === 1) return { label: lines[0].slice(0, 72), detail: '' };
  return {
    label: lines[0].slice(0, 72),
    detail: lines.slice(1).join(' · ').slice(0, 120)
  };
};

const inferToneFromStyle = (styleStr) => {
  const s = String(styleStr ?? '').toLowerCase();
  if (/#(?:c7000b|e11d48|dc2626|ef4444|b91c1c|f43f5e|991b1b|cf0a2c|e60012|ff)/u.test(s) || /\b(?:red|rose|danger|error|alert|risk)\b/u.test(s)) return 'rose';
  if (/#(?:d97706|f59e0b|ea580c|d96b00|fbbf24)/u.test(s) || /\b(?:amber|orange|yellow|warn|warning|gold)\b/u.test(s)) return 'amber';
  if (/#(?:059669|10b981|16a34a|0f7669|0f766e|1f6f5b|0e7490|34d399)/u.test(s) || /\b(?:green|emerald|teal|mint|success|ok)\b/u.test(s)) return 'emerald';
  if (/#(?:7c3aed|8b5cf6|a78bfa|6d28d9|9333ea)/u.test(s) || /\b(?:purple|violet|magenta|lavender|ai)\b/u.test(s)) return 'violet';
  if (/#(?:163a6b|0a59f7|1d4ed8|2563eb|2b6cb0|0f294a|38bdf8|3b82f6)/u.test(s) || /\b(?:blue|navy|sky|cyan|primary|accent)\b/u.test(s)) return 'secondary';
  return '';
};

const parseNodeToken = (rawToken) => {
  let token = String(rawToken ?? '').trim();
  if (!token) return null;
  let className = '';
  const classMatch = /^([\s\S]+?):::([A-Za-z0-9_-]+)$/u.exec(token);
  if (classMatch) {
    token = classMatch[1].trim();
    className = classMatch[2];
  }
  const patterns = [
    { re: /^([A-Za-z0-9_.-]+)\[\(([\s\S]*?)\)\]$/u, kind: 'database' },
    { re: /^([A-Za-z0-9_.-]+)\(\[([\s\S]*?)\]\)$/u, kind: 'start' },
    { re: /^([A-Za-z0-9_.-]+)\(\(([\s\S]*?)\)\)$/u, kind: 'start' },
    { re: /^([A-Za-z0-9_.-]+)\[\[([\s\S]*?)\]\]$/u, kind: 'service' },
    { re: /^([A-Za-z0-9_.-]+)\{\{([\s\S]*?)\}\}$/u, kind: 'gateway' },
    { re: /^([A-Za-z0-9_.-]+)\{([\s\S]*?)\}$/u, kind: 'decision' },
    { re: /^([A-Za-z0-9_.-]+)\[\/([\s\S]*?)\/\]$/u, kind: 'io' },
    { re: /^([A-Za-z0-9_.-]+)\[\\([\s\S]*?)\\\]$/u, kind: 'io' },
    { re: /^([A-Za-z0-9_.-]+)\[([\s\S]*?)\]$/u, kind: 'process' },
    { re: /^([A-Za-z0-9_.-]+)\(([\s\S]*?)\)$/u, kind: 'start' },
    { re: /^([A-Za-z0-9_.-]+)$/u, kind: '' }
  ];
  for (const { re, kind } of patterns) {
    const m = re.exec(token);
    if (!m) continue;
    const id = m[1];
    if (m[2] !== undefined) {
      const { label, detail } = splitNodeLabelAndDetail(m[2]);
      return { id, label: label || id, detail, kind, className };
    }
    return { id, label: '', detail: '', kind: '', className };
  }
  return null;
};

// Split a flowchart edge line into alternating node expressions and edge operators.
const splitEdgeChain = (line) => {
  const parts = [];
  const edges = [];
  const opRe = /(<-->|-\.->|\.\.->|<==>|==>|-->|---|-\.-|===|--\s+([^-\n]+?)\s+-->|-\.\s+([^\n]+?)\s+\.->|==\s+([^\n]+?)\s+==>)(?:\|([^|\n]*)\|)?/gu;
  let last = 0;
  let match;
  while ((match = opRe.exec(line)) !== null) {
    const left = line.slice(last, match.index).trim();
    if (!left) return null;
    parts.push(left);
    const fullOp = match[1];
    const inlineLabel = match[2] ?? match[3] ?? match[4] ?? match[5] ?? '';
    const style = fullOp.includes('.') ? 'dashed' : 'solid';
    const bidirectional = fullOp.startsWith('<');
    const emphasis = fullOp.includes('==');
    edges.push({
      label: unquote(inlineLabel).replace(/<br\s*\/?>/giu, ' ').trim().slice(0, 80),
      style,
      bidirectional,
      emphasis
    });
    last = match.index + match[0].length;
  }
  if (edges.length === 0) return null;
  const tail = line.slice(last).trim();
  if (!tail) return null;
  parts.push(tail);
  return { parts, edges };
};

const parseFlowchartMermaid = (lines, headerMatch, { title = '', theme = 'huawei-exec' } = {}) => {
  const rawDir = (headerMatch[2] || 'LR').toUpperCase();
  const direction = rawDir === 'TD' || rawDir === 'TB' || rawDir === 'BT' ? 'TB' : 'LR';

  const nodeMap = new Map();
  const nodeOrder = [];
  const edges = [];
  const subgraphs = [];
  const subgraphStack = [];
  const classDefs = new Map();
  const classAssignments = new Map();
  const nodeStyles = new Map();

  const ensureNode = (rawTok) => {
    const parsed = parseNodeToken(rawTok);
    if (!parsed) return null;
    const { id, label, detail, kind, className } = parsed;
    if (className) classAssignments.set(id, className);
    let node = nodeMap.get(id);
    if (!node) {
      node = {
        id,
        label: label || id,
        detail: detail || '',
        kind: kind || 'process',
        tone: '',
        subgraphId: subgraphStack.length ? subgraphStack[subgraphStack.length - 1].id : ''
      };
      nodeMap.set(id, node);
      nodeOrder.push(node);
    } else {
      if (label) node.label = label;
      if (detail) node.detail = detail;
      if (kind && (!node.kind || node.kind === 'process')) node.kind = kind;
      if (!node.subgraphId && subgraphStack.length) {
        node.subgraphId = subgraphStack[subgraphStack.length - 1].id;
      }
    }
    return node;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(?:direction\s+(?:LR|RL|TD|TB|BT))$/iu.test(line)) continue;
    if (/^(?:linkStyle|click|accTitle|accDescr)\b/iu.test(line)) continue;

    const classDefMatch = /^classDef\s+([A-Za-z0-9_-]+)\s+(.+)$/iu.exec(line);
    if (classDefMatch) {
      classDefs.set(classDefMatch[1], inferToneFromStyle(classDefMatch[2]));
      continue;
    }
    const classAssignMatch = /^class\s+([A-Za-z0-9_.,\s-]+)\s+([A-Za-z0-9_-]+)$/iu.exec(line);
    if (classAssignMatch) {
      for (const nid of classAssignMatch[1].split(',').map((s) => s.trim()).filter(Boolean)) {
        classAssignments.set(nid, classAssignMatch[2]);
      }
      continue;
    }
    const styleMatch = /^style\s+([A-Za-z0-9_.-]+)\s+(.+)$/iu.exec(line);
    if (styleMatch) {
      nodeStyles.set(styleMatch[1], inferToneFromStyle(styleMatch[2]));
      continue;
    }

    const sgMatch = /^subgraph\s+(?:([A-Za-z0-9_.-]+)\s*\[([^\]]+)\]|([A-Za-z0-9_.-]+)\s+"([^"]+)"|(.+))$/iu.exec(line);
    if (sgMatch) {
      const sgId = (sgMatch[1] || sgMatch[3] || `sg_${subgraphs.length + 1}`).trim();
      const sgTitle = unquote(sgMatch[2] || sgMatch[4] || sgMatch[5] || sgId).replace(/<br\s*\/?>/giu, ' ').trim();
      const sg = { id: sgId, title: sgTitle || sgId, nodeIds: [] };
      subgraphs.push(sg);
      subgraphStack.push(sg);
      continue;
    }
    if (/^end$/iu.test(line)) {
      if (subgraphStack.length > 0) subgraphStack.pop();
      continue;
    }

    const chain = splitEdgeChain(line);
    if (chain) {
      const { parts, edges: chainEdges } = chain;
      for (let p = 0; p < chainEdges.length; p += 1) {
        // Support Mermaid `&` fan-out / fan-in syntax on either side
        const leftGroup = parts[p].split('&').map((t) => ensureNode(t)).filter(Boolean);
        const rightGroup = parts[p + 1].split('&').map((t) => ensureNode(t)).filter(Boolean);
        const meta = chainEdges[p];
        for (const src of leftGroup) {
          for (const dst of rightGroup) {
            edges.push({
              from: src.id,
              to: dst.id,
              ...(meta.label ? { label: meta.label } : {}),
              style: meta.style,
              ...(meta.bidirectional ? { bidirectional: true } : {}),
              ...(meta.emphasis ? { tone: 'accent' } : {}),
              ...(/^(?:是|yes|true|通过|正常|ok)$/iu.test(meta.label) ? { condition: 'yes' } : {}),
              ...(/^(?:否|no|false|拒绝|拦截|失败|异常|驳回)$/iu.test(meta.label) ? { condition: 'no' } : {})
            });
          }
        }
      }
      continue;
    }

    // Standalone node declaration
    if (!line.includes(' ') || /^([A-Za-z0-9_.-]+)[\[\(\{]/.test(line)) {
      ensureNode(line);
    }
  }

  // Apply class/style tones
  for (const node of nodeOrder) {
    const styleTone = nodeStyles.get(node.id);
    const cls = classAssignments.get(node.id);
    const clsTone = cls ? classDefs.get(cls) : '';
    if (styleTone || clsTone) node.tone = styleTone || clsTone;
  }

  // Record subgraph membership based on each node's enclosing subgraph
  const sgById = new Map(subgraphs.map((sg) => [sg.id, sg]));
  for (const node of nodeOrder) {
    if (node.subgraphId && sgById.has(node.subgraphId)) {
      sgById.get(node.subgraphId).nodeIds.push(node.id);
    }
  }
  const activeSubgraphs = subgraphs.filter((sg) => sg.nodeIds.length > 0);
  if (nodeOrder.length === 0) {
    return { ok: false, error: 'Mermaid flowchart contains no parseable nodes.' };
  }

  // Re-map heuristic end nodes (no outgoing edges and pill shape)
  const hasOutgoing = new Set(edges.map((e) => e.from));
  for (const node of nodeOrder) {
    if (node.kind === 'start' && !hasOutgoing.has(node.id) && nodeOrder.length > 1) {
      node.kind = 'end';
    }
  }

  // 2..5 subgraphs -> first-class horizontal domain `topology` (stages[])
  if (activeSubgraphs.length >= 2 && activeSubgraphs.length <= 5) {
    const stageTones = ['secondary', 'accent', 'emerald', 'amber', 'violet'];
    const usedIds = new Set();
    const stages = activeSubgraphs.map((sg, idx) => {
      const nodes = sg.nodeIds.map((nid) => {
        usedIds.add(nid);
        const n = nodeMap.get(nid);
        return {
          id: n.id,
          label: n.label,
          ...(n.detail ? { detail: n.detail } : {}),
          kind: n.kind === 'process' ? 'service' : n.kind,
          ...(n.tone ? { tone: n.tone } : {})
        };
      });
      const sgTone = nodeStyles.get(sg.id) || (classAssignments.get(sg.id) ? classDefs.get(classAssignments.get(sg.id)) : '') || stageTones[idx % stageTones.length];
      return {
        id: sg.id,
        title: sg.title,
        tone: sgTone,
        borderStyle: 'dashed',
        nodes: nodes.slice(0, 8)
      };
    });
    const strayNodes = nodeOrder.filter((n) => !usedIds.has(n.id));
    if (strayNodes.length > 0) {
      stages[stages.length - 1].nodes.push(...strayNodes.slice(0, Math.max(0, 8 - stages[stages.length - 1].nodes.length)).map((n) => ({
        id: n.id,
        label: n.label,
        ...(n.detail ? { detail: n.detail } : {}),
        kind: n.kind === 'process' ? 'service' : n.kind,
        ...(n.tone ? { tone: n.tone } : {})
      })));
    }
    return {
      ok: true,
      kind: 'topology',
      spec: {
        kind: 'topology',
        title: title || '方案拓扑图',
        theme,
        stages,
        edges: edges.slice(0, 18)
      }
    };
  }

  // >5 subgraphs -> layered `architecture` (max 7 layers)
  if (activeSubgraphs.length > 5 && activeSubgraphs.length <= 7) {
    const layers = activeSubgraphs.map((sg) => ({
      id: sg.id,
      title: sg.title,
      nodes: sg.nodeIds.slice(0, 8).map((nid) => {
        const n = nodeMap.get(nid);
        return {
          id: n.id,
          label: n.label,
          ...(n.detail ? { detail: n.detail } : {}),
          kind: n.kind === 'process' ? 'service' : n.kind,
          ...(n.tone ? { tone: n.tone } : {})
        };
      })
    }));
    return {
      ok: true,
      kind: 'architecture',
      spec: {
        kind: 'architecture',
        title: title || '系统架构图',
        theme,
        layers,
        edges: edges.slice(0, 18)
      }
    };
  }

  // Flat flowchart (or single subgraph)
  if (edges.length === 0 && nodeOrder.length >= 2) {
    for (let i = 0; i < nodeOrder.length - 1; i += 1) {
      edges.push({ from: nodeOrder[i].id, to: nodeOrder[i + 1].id, style: 'solid' });
    }
  }
  return {
    ok: true,
    kind: 'flowchart',
    spec: {
      kind: 'flowchart',
      title: title || '方案流程图',
      theme,
      direction,
      nodes: nodeOrder.slice(0, 12).map((n) => ({
        id: n.id,
        label: n.label,
        ...(n.detail ? { detail: n.detail } : {}),
        kind: n.kind || 'process',
        ...(n.tone ? { tone: n.tone } : {})
      })),
      edges: edges.slice(0, 18)
    }
  };
};

const parseSequenceMermaid = (lines, { title = '', theme = 'huawei-exec' } = {}) => {
  const actorMap = new Map();
  const actors = [];
  const messages = [];
  const phases = [];
  const blockStack = [];

  const ensureActor = (rawId, rawAlias) => {
    const id = cleanLine(rawId);
    if (!id) return null;
    let actor = actorMap.get(id);
    if (!actor) {
      const { label, detail } = splitNodeLabelAndDetail(rawAlias || id);
      actor = { id, label: label || id, ...(detail ? { detail } : {}) };
      actorMap.set(id, actor);
      actors.push(actor);
    } else if (rawAlias) {
      const { label, detail } = splitNodeLabelAndDetail(rawAlias);
      if (label) actor.label = label;
      if (detail) actor.detail = detail;
    }
    return actor;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(?:autonumber|activate|deactivate|Note\b|title\b|create\b|destroy\b)/iu.test(line)) continue;

    const pMatch = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/iu.exec(line);
    if (pMatch) {
      ensureActor(pMatch[1], pMatch[2]);
      continue;
    }

    const blockMatch = /^(rect|loop|alt|opt|par|critical|break)\b\s*(.*)$/iu.exec(line);
    if (blockMatch) {
      const kw = blockMatch[1].toLowerCase();
      const rawDesc = blockMatch[2].trim();
      const label = kw === 'rect'
        ? '阶段分组'
        : `${kw.toUpperCase()}${rawDesc ? `: ${rawDesc}` : ''}`;
      const tone = kw === 'rect' ? inferToneFromStyle(rawDesc) : (kw === 'alt' ? 'amber' : (kw === 'loop' ? 'secondary' : 'neutral'));
      blockStack.push({ title: label.slice(0, 48), fromStep: messages.length + 1, tone: tone || 'secondary' });
      continue;
    }
    if (/^(?:else|and)\b/iu.test(line)) continue;
    if (/^end$/iu.test(line)) {
      const top = blockStack.pop();
      if (top && messages.length >= top.fromStep) {
        phases.push({ title: top.title, fromStep: top.fromStep, toStep: messages.length, tone: top.tone });
      }
      continue;
    }

    const msgMatch = /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*[+-]?\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/iu.exec(line);
    if (msgMatch) {
      const from = ensureActor(msgMatch[1]);
      const op = msgMatch[2];
      const to = ensureActor(msgMatch[3]);
      const label = unquote(msgMatch[4]).replace(/<br\s*\/?>/giu, ' ').trim().slice(0, 80);
      if (from && to && label) {
        messages.push({
          from: from.id,
          to: to.id,
          label,
          style: op.startsWith('--') ? 'dashed' : 'solid'
        });
      }
    }
  }

  while (blockStack.length > 0) {
    const top = blockStack.pop();
    if (messages.length >= top.fromStep) {
      phases.push({ title: top.title, fromStep: top.fromStep, toStep: messages.length, tone: top.tone });
    }
  }

  if (actors.length < 2 || messages.length < 1) {
    return { ok: false, error: 'Mermaid sequenceDiagram requires at least 2 participants and 1 message.' };
  }

  return {
    ok: true,
    kind: 'sequence',
    spec: {
      kind: 'sequence',
      title: title || '交互时序图',
      theme,
      actors: actors.slice(0, 6),
      messages: messages.slice(0, 10),
      ...(phases.length ? { phases: phases.slice(0, 6) } : {})
    }
  };
};

const parseStateMermaid = (lines, { title = '', theme = 'huawei-exec' } = {}) => {
  const nodeMap = new Map();
  const nodeOrder = [];
  const edges = [];
  const aliases = new Map();
  const groups = [];
  const groupStack = [];
  let startCount = 0;
  let endCount = 0;

  const ensureState = (rawId, kindHint = '') => {
    const cleanId = cleanLine(rawId);
    if (!cleanId) return null;
    if (cleanId === '[*]') {
      const isStart = kindHint === 'start';
      const id = isStart ? `__start_${++startCount}` : `__end_${++endCount}`;
      const node = { id, label: isStart ? '开始' : '结束', detail: '', kind: isStart ? 'start' : 'end', groupId: groupStack.at(-1)?.id || '' };
      nodeMap.set(id, node);
      nodeOrder.push(node);
      return node;
    }
    let node = nodeMap.get(cleanId);
    if (!node) {
      node = {
        id: cleanId,
        label: aliases.get(cleanId) || cleanId,
        detail: '',
        kind: kindHint || 'process',
        groupId: groupStack.at(-1)?.id || ''
      };
      nodeMap.set(cleanId, node);
      nodeOrder.push(node);
    } else if (aliases.has(cleanId)) {
      node.label = aliases.get(cleanId);
    }
    return node;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^direction\b/iu.test(line)) continue;
    const aliasMatch = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/iu.exec(line);
    if (aliasMatch) {
      aliases.set(aliasMatch[2], aliasMatch[1].trim().slice(0, 72));
      ensureState(aliasMatch[2]);
      continue;
    }
    const groupMatch = /^state\s+(?:"([^"]+)"\s+as\s+)?([A-Za-z0-9_.-]+)\s*\{$/iu.exec(line);
    if (groupMatch) {
      const gId = groupMatch[2];
      const gTitle = groupMatch[1] || aliases.get(gId) || gId;
      const g = { id: gId, title: gTitle, nodeIds: [] };
      groups.push(g);
      groupStack.push(g);
      continue;
    }
    if (line === '}') {
      if (groupStack.length > 0) groupStack.pop();
      continue;
    }
    const edgeMatch = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.*))?$/u.exec(line);
    if (edgeMatch) {
      const src = ensureState(edgeMatch[1], edgeMatch[1] === '[*]' ? 'start' : 'process');
      const dst = ensureState(edgeMatch[2], edgeMatch[2] === '[*]' ? 'end' : 'process');
      const label = cleanLine(edgeMatch[3]).slice(0, 80);
      if (src && dst) {
        edges.push({ from: src.id, to: dst.id, ...(label ? { label } : {}), style: 'solid' });
      }
    }
  }

  if (nodeOrder.length < 2 || edges.length < 1) {
    return { ok: false, error: 'Mermaid stateDiagram requires at least 2 states and 1 transition.' };
  }

  const gById = new Map(groups.map((g) => [g.id, g]));
  for (const n of nodeOrder) {
    if (n.groupId && gById.has(n.groupId)) gById.get(n.groupId).nodeIds.push(n.id);
  }
  const activeGroups = groups.filter((g) => g.nodeIds.length > 0);
  if (activeGroups.length >= 2 && activeGroups.length <= 5) {
    const used = new Set();
    const stages = activeGroups.map((g, idx) => ({
      id: g.id,
      title: g.title,
      tone: ['secondary', 'accent', 'emerald', 'amber', 'violet'][idx % 5],
      borderStyle: 'dashed',
      nodes: g.nodeIds.slice(0, 8).map((nid) => {
        used.add(nid);
        const n = nodeMap.get(nid);
        return { id: n.id, label: n.label, kind: n.kind };
      })
    }));
    const stray = nodeOrder.filter((n) => !used.has(n.id));
    if (stray.length) {
      stages[stages.length - 1].nodes.push(...stray.slice(0, Math.max(0, 8 - stages[stages.length - 1].nodes.length)).map((n) => ({
        id: n.id, label: n.label, kind: n.kind
      })));
    }
    return {
      ok: true,
      kind: 'topology',
      spec: { kind: 'topology', title: title || '状态拓扑图', theme, stages, edges: edges.slice(0, 18) }
    };
  }

  return {
    ok: true,
    kind: 'flowchart',
    spec: {
      kind: 'flowchart',
      title: title || '状态流转图',
      theme,
      direction: 'LR',
      nodes: nodeOrder.slice(0, 12).map(({ id, label, detail, kind }) => ({
        id, label, ...(detail ? { detail } : {}), kind
      })),
      edges: edges.slice(0, 18)
    }
  };
};

export function parseMermaidToDiagramSpec(mermaidText, { title = '', theme = 'huawei-exec' } = {}) {
  const lines = stripCommentsAndFrontmatter(mermaidText);
  if (lines.length === 0) {
    return { ok: false, error: 'Mermaid source is empty.' };
  }
  const first = lines[0];
  const flowMatch = /^(flowchart|graph)(?:\s+(LR|RL|TD|TB|BT))?$/iu.exec(first);
  if (flowMatch) return parseFlowchartMermaid(lines, flowMatch, { title, theme });
  if (/^sequenceDiagram$/iu.test(first)) return parseSequenceMermaid(lines, { title, theme });
  if (/^stateDiagram(?:-v2)?$/iu.test(first)) return parseStateMermaid(lines, { title, theme });
  return {
    ok: false,
    error: `Unsupported Mermaid diagram header "${first.slice(0, 48)}" (supported: flowchart/graph, sequenceDiagram, stateDiagram-v2).`
  };
}
