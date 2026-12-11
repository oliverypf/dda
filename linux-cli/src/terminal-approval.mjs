import { createInterface } from 'node:readline';

/**
 * Build the interactive IO that bin/dda.mjs hands to main(). The terminal
 * reader is created lazily, so commands that never ask for approval or
 * clarification never touch stdin and the process can exit as soon as the
 * runtime finishes.
 *
 * - readApprovalLine(event) asks one y/N question on the terminal. Questions
 *   are answered one at a time in request order. EOF or a closed terminal
 *   answers "n", so a missing human never turns into an approval.
 * - readClarificationLine(event) asks one clarification question on the same
 *   serialized terminal queue. EOF answers "".
 * - approvalInput is the stream `--approval-mode jsonl` reads
 *   approval_response and clarification_response lines from (stdin by default).
 */
export function createStdioApprovalIO({ stdin = process.stdin, stderr = process.stderr } = {}) {
  let reader;
  let closed = false;
  let queue = Promise.resolve();
  const bufferedLines = [];
  let activeWaiter;

  const ensureReader = () => {
    if (closed) return undefined;
    if (reader) return reader;
    const terminal = Boolean(stdin?.isTTY && stderr?.isTTY);
    reader = createInterface({
      input: stdin,
      ...(terminal ? { output: stderr } : {}),
      terminal
    });
    reader.on('line', (line) => {
      if (activeWaiter) {
        const waiter = activeWaiter;
        activeWaiter = undefined;
        waiter.resolve(typeof line === 'string' ? line : waiter.fallback);
        return;
      }
      bufferedLines.push(line);
    });
    reader.once('close', () => {
      closed = true;
      reader = undefined;
      if (activeWaiter) {
        const waiter = activeWaiter;
        activeWaiter = undefined;
        waiter.resolve(waiter.fallback);
      }
    });
    return reader;
  };

  const askPrompt = (promptText, fallback) => new Promise((resolve) => {
    const interactiveTTY = Boolean(stdin?.isTTY && stderr?.isTTY);
    if (interactiveTTY) {
      // Discard any stale pre-buffered lines typed before the prompt appeared
      // so accidental buffered input can never auto-approve an interactive TTY prompt.
      bufferedLines.length = 0;
    } else if (bufferedLines.length > 0) {
      const nextLine = bufferedLines.shift();
      try { stderr?.write?.(promptText); } catch { /* ignore */ }
      resolve(typeof nextLine === 'string' ? nextLine : fallback);
      return;
    }
    if (closed) {
      resolve(fallback);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    activeWaiter = { resolve: finish, fallback };
    const active = ensureReader();
    if (!active) {
      if (activeWaiter?.resolve === finish) activeWaiter = undefined;
      finish(fallback);
      return;
    }
    try {
      stderr?.write?.(promptText);
    } catch {
      if (activeWaiter?.resolve === finish) activeWaiter = undefined;
      finish(fallback);
    }
  });

  const enqueue = (promptText, fallback) => {
    const run = () => askPrompt(promptText, fallback);
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    approvalInput: stdin,
    stdin,
    readApprovalLine() {
      return enqueue('批准这次操作？[y/N] ', 'n');
    },
    readClarificationLine(event) {
      const hasOptions = Array.isArray(event?.payload?.options) && event.payload.options.length > 0;
      return enqueue(hasOptions ? '请输入选项编号或自定义回答: ' : '请输入回答: ', '');
    },
    close() {
      closed = true;
      reader?.close();
      reader = undefined;
      if (activeWaiter) {
        const waiter = activeWaiter;
        activeWaiter = undefined;
        waiter.resolve(waiter.fallback);
      }
    }
  };
}
