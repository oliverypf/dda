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

const MAX_JSON_SUMMARY_CHARS = 65_536;

const parseTrailingJsonObject = (raw) => {
  if (typeof raw !== 'string' || !raw) return null;
  const trimmed = stripVTControlCharacters(raw).trim();
  if (!trimmed.endsWith('}')) return null;
  if (trimmed.startsWith('{') && trimmed.length <= MAX_JSON_SUMMARY_CHARS) {
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  const windowText = trimmed.length > MAX_JSON_SUMMARY_CHARS ? trimmed.slice(-MAX_JSON_SUMMARY_CHARS) : trimmed;
  let cursor = windowText.lastIndexOf('\n{');
  while (cursor >= 0) {
    try {
      const parsed = JSON.parse(windowText.slice(cursor + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // Keep scanning earlier object boundaries if nested braces were matched first.
    }
    cursor = windowText.lastIndexOf('\n{', cursor - 1);
  }
  return null;
};

const failedEntryLabel = (entry) => {
  if (typeof entry === 'string') return entry.trim();
  if (!entry || typeof entry !== 'object') return '';
  for (const field of ['name', 'id', 'check', 'title', 'code', 'message']) {
    if (typeof entry[field] === 'string' && entry[field].trim()) return entry[field].trim();
  }
  return '';
};

const formatStructuredJsonFailureSummary = (output) => {
  for (const stream of [output?.stdout, output?.stderr]) {
    const parsed = parseTrailingJsonObject(stream);
    if (!parsed) continue;
    const checks = Array.isArray(parsed.checks) ? parsed.checks : null;
    const failedFromArray = Array.isArray(parsed.failed)
      ? parsed.failed.map(failedEntryLabel).filter(Boolean)
      : [];
    const failedChecks = checks
      ? checks.filter((item) => item && typeof item === 'object' && (
          item.ok === false || item.passed === false || String(item.status ?? '').toUpperCase() === 'FAIL'
        ))
      : [];
    const failedItems = failedFromArray.length
      ? failedFromArray
      : failedChecks.map(failedEntryLabel).filter(Boolean);
    const total = Number.isInteger(parsed.total) && parsed.total > 0
      ? parsed.total
      : (checks && checks.length > 0 ? checks.length : undefined);
    const passed = Number.isInteger(parsed.passed) && parsed.passed >= 0
      ? parsed.passed
      : (checks && total !== undefined
          ? checks.filter((item) => item && typeof item === 'object' && (
              item.ok === true || item.passed === true || String(item.status ?? '').toUpperCase() === 'PASS'
            )).length
          : undefined);
    const failedCount = failedItems.length > 0
      ? failedItems.length
      : (Number.isInteger(parsed.failed) && parsed.failed > 0
          ? parsed.failed
          : (total !== undefined && passed !== undefined && total >= passed ? total - passed : 0));
    const explicitFailure = parsed.verdict === false || parsed.ok === false || parsed.success === false;
    if (!explicitFailure && failedCount === 0 && failedItems.length === 0) continue;

    const jsonParts = [];
    if (total !== undefined && passed !== undefined) {
      jsonParts.push(`校验 ${passed}/${total} 通过${failedCount > 0 ? `（失败 ${failedCount} 项）` : ''}`);
    } else if (failedCount > 0) {
      jsonParts.push(`校验失败 ${failedCount} 项`);
    }
    if (failedItems.length > 0) {
      const shown = failedItems.slice(0, 2).join('、');
      const suffix = failedItems.length > 2 ? ` 等 ${failedItems.length} 项` : '';
      jsonParts.push(`失败项：${shown}${suffix}`);
    } else if (typeof parsed.error === 'string' && parsed.error.trim()) {
      jsonParts.push(parsed.error.trim());
    } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
      jsonParts.push(parsed.message.trim());
    }
    if (jsonParts.length > 0) return jsonParts.join(' · ');
  }
  return '';
};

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
  if (!parts.length) {
    const jsonSummary = formatStructuredJsonFailureSummary(output);
    if (jsonSummary) parts.push(jsonSummary);
  }
  if (!parts.length) return '';
  const summary = parts.join(' · ').replace(/\s+/gu, ' ').trim();
  return summary.length > limit ? `${summary.slice(0, limit - 1)}…` : summary;
};
