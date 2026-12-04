import { createInterface } from 'node:readline';

/**
 * Build the approval IO that bin/dda.mjs hands to main(). The terminal reader
 * is created lazily, so commands that never ask for approval never touch
 * stdin and the process can exit as soon as the runtime finishes.
 *
 * - readApprovalLine(event) asks one y/N question on the terminal. Questions
 *   are answered one at a time in request order. EOF or a closed terminal
 *   answers "n", so a missing human never turns into an approval.
 * - approvalInput is the stream `--approval-mode jsonl` reads approval
 *   responses from (stdin by default).
 */
export function createStdioApprovalIO({ stdin = process.stdin, stderr = process.stderr } = {}) {
  let reader;
  let closed = false;
  let queue = Promise.resolve();
  const waiting = new Set();

  const ensureReader = () => {
    if (closed) return undefined;
    if (reader) return reader;
    reader = createInterface({ input: stdin, output: stderr, terminal: Boolean(stdin?.isTTY && stderr?.isTTY) });
    reader.once('close', () => {
      closed = true;
      reader = undefined;
      for (const entry of waiting) entry.resolve(entry.fallback);
      waiting.clear();
    });
    return reader;
  };

  const askPrompt = (promptText, fallback) => new Promise((resolve) => {
    const active = ensureReader();
    if (!active) {
      resolve(fallback);
      return;
    }
    const entry = { resolve, fallback };
    waiting.add(entry);
    try {
      active.question(promptText, (answer) => {
        waiting.delete(entry);
        resolve(typeof answer === 'string' ? answer : fallback);
      });
    } catch {
      waiting.delete(entry);
      resolve(fallback);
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
      for (const entry of waiting) entry.resolve(entry.fallback);
      waiting.clear();
    }
  };
}
