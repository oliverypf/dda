import { stripVTControlCharacters } from 'node:util';

/**
 * Bounded failure tail for process tools. When both streams carry output the
 * tail is a labeled two-section block — stderr warnings get roughly half the
 * budget, and stdout's tail sits at the end where `failures:`/`error` lines
 * the reviewer needs actually land. A single stream keeps the plain tail.
 */
export const processFailureOutputTail = (output, limit = 800) => {
  if (!Number.isInteger(limit) || limit < 1) return '';
  const stdout = typeof output?.stdout === 'string' && output.stdout ? output.stdout : '';
  const stderr = typeof output?.stderr === 'string' && output.stderr ? output.stderr : '';
  if (!stdout && !stderr) return '';
  if (!stderr) return stdout.slice(-limit);
  if (!stdout) return stderr.slice(-limit);
  const stderrLabel = '[stderr]\n';
  const stdoutLabel = '\n[stdout]\n';
  const budget = Math.max(0, limit - stderrLabel.length - stdoutLabel.length);
  const tail = (text, size) => (size > 0 ? text.slice(-size) : '');
  const stderrText = tail(stderr, Math.floor(budget / 2));
  const stdoutText = tail(stdout, budget - stderrText.length);
  // The cap applies to the labeled block as a whole — a limit smaller than
  // the label overhead can never emit an unbounded stream.
  return `${stderrLabel}${stderrText}${stdoutLabel}${stdoutText}`.slice(-limit);
};

const FIRST_ERROR_LINE = /^\s*(?:(?:Error|AssertionError|TypeError|SyntaxError|ReferenceError)\b.*|(?:fatal|error)(?:\[[^\]]+\])?:\s*.+|error\s+TS\d+:\s*.+|✖\s+(?!failing tests:).+|FAIL\s+.+)$/iu;

/**
 * Concise single-line failure summary surfaced above raw `outputTail` in UI
 * cards and trajectory events so users and diagnostic agents immediately see
 * the true failure (test counts, error code, first failing test/error) rather
 * than noisy tail logs.
 */
export const formatProcessFailureSummary = (
  output,
  { testCounts, testFailures, failureCountsByCode } = {},
  limit = 280
) => {
  const parts = [];
  if (testCounts && Number.isInteger(testCounts.tests)) {
    const segs = [`通过 ${testCounts.pass ?? 0}`, `失败 ${testCounts.fail ?? 0}`];
    if ((testCounts.skipped ?? 0) > 0) segs.push(`跳过 ${testCounts.skipped}`);
    parts.push(`测试 ${testCounts.tests} 项（${segs.join('，')}）`);
  }
  const codeEntries = failureCountsByCode && typeof failureCountsByCode === 'object'
    ? Object.entries(failureCountsByCode)
        .filter(([, count]) => Number.isInteger(count) && count > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([code, count]) => `${code}×${count}`)
    : [];
  if (codeEntries.length) parts.push(codeEntries.join('、'));
  if (Array.isArray(testFailures) && testFailures.length > 0) {
    const first = testFailures[0];
    const label = [first.code, first.name].filter(Boolean).join(': ');
    if (label) parts.push(`首个失败：${label}`);
  }
  if (!parts.length) {
    const combined = stripVTControlCharacters(
      [output?.stderr, output?.stdout].filter((s) => typeof s === 'string' && s).join('\n')
    );
    const firstError = combined.split(/\r?\n/u).map((l) => l.trim()).find((l) => FIRST_ERROR_LINE.test(l));
    if (firstError) parts.push(firstError);
  }
  if (!parts.length) return '';
  const summary = parts.join(' · ').replace(/\s+/gu, ' ').trim();
  return summary.length > limit ? `${summary.slice(0, limit - 1)}…` : summary;
};
