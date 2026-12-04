import { createInterface } from 'node:readline';
import { createProcessSupervisor } from '../../runtime/src/platform/process-supervisor.mjs';
import { approvalResponse } from './approval.mjs';
import { clarificationResponse } from './clarification.mjs';

const readLines = (stream, onLine) => {
  if (!stream) return { close() {} };
  const reader = createInterface({ input: stream });
  reader.on('line', onLine);
  return reader;
};

/**
 * Start one runtime command in its own process group and return parsed
 * stdout objects. Logging stays on stderr. A second interrupt is handled by
 * the caller through terminateGroup.
 */
export async function runRuntimeCommand({
  supervisor = createProcessSupervisor(),
  executable = process.execPath,
  entry,
  command,
  args = [],
  env,
  cwd,
  timeoutMs,
  onStdout,
  onStderr,
  onReady,
  approvalMode,
  tty = false,
  approvalInput,
  readApprovalLine,
  readClarificationLine
} = {}) {
  const record = supervisor.spawn({
    executable,
    argv: [entry, command, ...args],
    env,
    cwd,
    marker: entry
  });
  onReady?.(record);
  const objects = [];
  let protocolError = false;
  let runId;
  let timedOut = false;
  const pending = [];
  const pendingClarifications = [];
  let approvalInputClosed = false;
  const writeStdinJson = (message) => {
    if (!message || !record.child.stdin?.writable) return false;
    record.child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  };
  const deny = (event) => {
    const decision = approvalResponse({ request: event, mode: 'deny' });
    if (decision.message && writeStdinJson(decision.message)) return;
    // A malformed approval event or a closed stdin cannot be answered with a
    // valid approval_response. Stop the child instead of leaving it waiting
    // until its approval deadline expires.
    protocolError = true;
    void supervisor.terminateGroup(record.processId, 200).catch(() => undefined);
  };
  const handleApproval = (event) => {
    if (!approvalMode) return;
    if (approvalMode === 'deny') {
      deny(event);
      return;
    }
    if (approvalMode === 'prompt') {
      if (typeof readApprovalLine !== 'function') {
        deny(event);
        return;
      }
      void Promise.resolve(readApprovalLine(event)).then((line) => {
        const decision = approvalResponse({ request: event, mode: 'prompt', tty, input: line ?? 'n' });
        // An unavailable channel (for example no TTY) still answers the
        // runtime with an explicit denial instead of leaving it waiting.
        if (decision.message) {
          if (!writeStdinJson(decision.message)) deny(event);
        }
        else deny(event);
      }).catch(() => deny(event));
      return;
    }
    // jsonl: wait for a host line. If the host input already ended nobody can
    // answer, so deny now instead of waiting for the approval to expire.
    if (approvalInputClosed) {
      deny(event);
      return;
    }
    pending.push(event);
  };
  const handleClarification = (event) => {
    if (!approvalMode || approvalMode === 'deny') return;
    if (approvalMode === 'prompt') {
      if (typeof readClarificationLine !== 'function') return;
      void Promise.resolve(readClarificationLine(event)).then((line) => {
        const reply = clarificationResponse({ request: event, mode: 'prompt', tty, input: line ?? '' });
        if (reply.answered && reply.message) writeStdinJson(reply.message);
      }).catch(() => undefined);
      return;
    }
    if (approvalInputClosed) return;
    pendingClarifications.push(event);
  };
  const stdoutReader = readLines(record.child.stdout, (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      protocolError = true;
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      protocolError = true;
      return;
    }
    if (typeof parsed.runId === 'string') runId = parsed.runId;
    objects.push(parsed);
    const isApproval = parsed.type === 'runtime_event' && parsed.kind === 'approval.requested';
    const isClarification = parsed.type === 'runtime_event' && parsed.kind === 'clarification.requested';
    // Register deny/jsonl handling before the event reaches the host, so a
    // host that answers as soon as it sees the request cannot race it. The
    // terminal prompt is asked after the caller rendered the details.
    if (isApproval && approvalMode !== 'prompt') handleApproval(parsed);
    if (isClarification && approvalMode !== 'prompt') handleClarification(parsed);
    onStdout?.(parsed);
    if (isApproval && approvalMode === 'prompt') handleApproval(parsed);
    if (isClarification && approvalMode === 'prompt') handleClarification(parsed);
  });
  const stderrReader = readLines(record.child.stderr, (line) => onStderr?.(line));
  let approvalReader;
  if (approvalMode === 'jsonl' && approvalInput) {
    approvalReader = readLines(approvalInput, (line) => {
      if (!line.trim()) return;
      let parsedLine;
      try { parsedLine = JSON.parse(line); } catch { parsedLine = undefined; }
      if (parsedLine?.type === 'clarification_response') {
        const reqId = parsedLine.requestId;
        const idx = pendingClarifications.findIndex((event) => (event?.payload?.requestId ?? event?.requestId) === reqId);
        if (idx === -1) return;
        const [event] = pendingClarifications.splice(idx, 1);
        const reply = clarificationResponse({ request: event, mode: 'jsonl', tty, input: parsedLine });
        if (reply.answered && reply.message) writeStdinJson(reply.message);
        return;
      }
      const requestId = parsedLine?.requestId;
      // Answer the request the host named; anything unmatched or malformed
      // fails closed against the oldest pending request.
      const index = pending.findIndex((event) => (event?.payload?.requestId ?? event?.requestId) === requestId);
      const [event] = pending.splice(index === -1 ? 0 : index, 1);
      if (!event) return;
      const decision = approvalResponse({ request: event, mode: 'jsonl', tty, input: line });
      if (decision.message) {
        if (!writeStdinJson(decision.message)) deny(event);
      }
      else deny(event);
    });
    approvalReader.once?.('close', () => {
      approvalInputClosed = true;
      for (const event of pending.splice(0)) deny(event);
      pendingClarifications.splice(0);
    });
  } else if (approvalMode === 'jsonl') {
    approvalInputClosed = true;
  }
  let timer;
  if (Number.isInteger(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      void supervisor.terminateGroup(record.processId, 200);
    }, timeoutMs);
    timer.unref?.();
  }
  let exitCode = null;
  let signal = null;
  try {
    const result = await supervisor.wait(record.processId);
    exitCode = result.exitCode;
    signal = result.signal;
  } finally {
    if (timer) clearTimeout(timer);
    stdoutReader.close();
    stderrReader.close();
    approvalReader?.close();
    record.child.stdin?.end?.();
  }
  return { supervisor, record, objects, protocolError, runId, timedOut, exitCode, signal };
}
