const PHASE_LABELS = Object.freeze({
  'run.started': '任务开始',
  'runtime.phase': '阶段',
  'runtime.heartbeat': '活动',
  'approval.requested': '等待审批',
  'approval.resolved': '审批结果',
  'clarification.requested': '等待补充说明',
  'clarification.resolved': '补充说明结果',
  'action_intent.created': '受控动作',
  'tool.started': '工具开始',
  'tool.completed': '工具完成',
  'model.route_resolved': '模型路由',
  'model.stream_retry': '流式重试',
  'workspace.snapshot': '工作区快照',
  'thread.created': '新建会话',
  'execution_profile.selected': '执行画像',
  'verification.started': '开始验收',
  'verification.completed': '验收完成',
  'harness.progress': '运行进度',
  'runtime.error': '错误',
  'run.completed': '完成',
  'run.failed': '失败',
  'run.cancelled': '取消'
});

export function humanEventLine(event) {
  const kind = event?.kind ?? 'event';
  const label = PHASE_LABELS[kind] ?? kind;
  const payload = event?.payload ?? {};
  if (kind === 'run.started') return `${label}  ${event.runId ?? ''}  mode=${payload.executionMode ?? ''}`.trim();
  if (kind === 'runtime.phase') return `${label}  ${payload.phase ?? ''}`.trim();
  if (kind === 'runtime.heartbeat') return `${label}  ${payload.state ?? ''}`.trim();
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
    return `${label}  ${[payload.provider, payload.model].filter(Boolean).join(' ')}`.trim();
  }
  if (kind === 'model.stream_retry') {
    return `${label}  attempt=${payload.streamAttempt ?? ''}  discarded=${payload.discardedTextChars ?? 0}`.trim();
  }
  if (kind === 'workspace.snapshot') {
    return `${label}  ${payload.rootLabel ?? ''}  entries=${payload.entryCount ?? 0}`.trim();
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
  if (kind === 'runtime.error' || kind === 'run.failed') return `${label}  ${payload.code ?? payload.message ?? ''}`.trim();
  if (kind === 'run.completed') return '完成  SUCCEEDED';
  if (kind === 'tool.started' || kind === 'tool.completed') return `${label}  ${payload.tool ?? payload.name ?? ''}`.trim();
  return `${label}  ${event.runId ?? ''}`.trim();
}

export function isRuntimeEvent(value) {
  return Boolean(value && value.type === 'runtime_event' && typeof value.kind === 'string');
}

export function formatHumanCommandResult(command, subcommand, result) {
  if (!result || typeof result !== 'object') return `${String(result ?? '')}\n`;
  if (typeof result.text === 'string' && result.text) return `${result.text}\n`;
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
    const threadId = result.thread?.id ?? result.threadId ?? '';
    const runs = Array.isArray(result.runs) ? result.runs.length : 0;
    const issues = Array.isArray(result.issues) ? result.issues.length : 0;
    return `诊断完成  thread=${threadId || '-'}  runs=${runs}  issues=${issues}\n`;
  }
  return `${JSON.stringify(result, null, 2)}\n`;
}
