import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { persistJsonFile } from './persistent-json-store.mjs';

const digest = (text) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const responsePath = (storagePath, runId) => storagePath
  ? join(`${storagePath}.responses`, `${createHash('sha256').update(runId).digest('hex')}.json`)
  : undefined;

// Local conversation content is separate from the digest-only audit/export
// stream. Read only the responses anchored by the current history page.
export async function saveRunResponse(storagePath, runId, text) {
  const path = responsePath(storagePath, runId);
  if (!path) return;
  await persistJsonFile(path, { schemaVersion: '1.0', runId, text, outputDigest: digest(text) });
}

export async function readRunResponse(storagePath, runId, outputDigest) {
  const path = responsePath(storagePath, runId);
  if (!path || typeof outputDigest !== 'string') return undefined;
  try {
    const response = JSON.parse(await readFile(path, 'utf8'));
    if (response?.schemaVersion === '1.0' && response.runId === runId
      && typeof response.text === 'string' && response.outputDigest === outputDigest
      && digest(response.text) === outputDigest) return response.text;
  } catch { /* Missing or damaged local content must not hide the audit history. */ }
  return undefined;
}

export async function deleteRunResponse(storagePath, runId) {
  for (const path of [
    responsePath(storagePath, runId),
    runContentPath(storagePath, runId, 'goals'),
    runContentPath(storagePath, runId, 'council'),
    runContentPath(storagePath, runId, 'findings'),
    runContentPath(storagePath, runId, 'verification-contexts'),
    runContentPath(storagePath, runId, 'process-logs')
  ]) {
    if (path) try { await unlink(path); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }
}

export async function deleteRunThinking(storagePath, runId) {
  const path = runContentPath(storagePath, runId, 'thinking');
  if (!path) return;
  try { await unlink(path); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
}

const runContentPath = (storagePath, runId, suffix) => storagePath
  ? join(`${storagePath}.${suffix}`, `${createHash('sha256').update(runId).digest('hex')}.json`)
  : undefined;

const imagePath = (storagePath, runId) => storagePath
  ? join(`${storagePath}.images`, `${createHash('sha256').update(runId).digest('hex')}.json`)
  : undefined;

const saveRunText = async (storagePath, runId, text, suffix, field, digestField) => {
  const path = runContentPath(storagePath, runId, suffix);
  if (!path || typeof text !== 'string' || !text) return undefined;
  const contentDigest = digest(text);
  await persistJsonFile(path, { schemaVersion: '1.0', runId, [field]: text, [digestField]: contentDigest });
  return contentDigest;
};

const readRunText = async (storagePath, runId, contentDigest, suffix, field, digestField) => {
  const path = runContentPath(storagePath, runId, suffix);
  if (!path || typeof contentDigest !== 'string') return undefined;
  try {
    const content = JSON.parse(await readFile(path, 'utf8'));
    const text = content?.[field];
    if (content?.schemaVersion === '1.0' && content.runId === runId
      && typeof text === 'string' && content[digestField] === contentDigest
      && digest(text) === contentDigest) return text;
  } catch { /* Missing or damaged local content must not hide audit history. */ }
  return undefined;
};

export const saveRunGoal = (storagePath, runId, goal) =>
  saveRunText(storagePath, runId, goal, 'goals', 'text', 'goalDigest');
export const readRunGoal = (storagePath, runId, goalDigest) =>
  readRunText(storagePath, runId, goalDigest, 'goals', 'text', 'goalDigest');

export const saveCouncilFinding = (storagePath, runId, finding) =>
  saveRunText(storagePath, runId, JSON.stringify(finding), 'council', 'text', 'findingDigest');
export const readCouncilFinding = async (storagePath, runId, findingDigest) => {
  const text = await readRunText(storagePath, runId, findingDigest, 'council', 'text', 'findingDigest');
  if (text) return JSON.parse(text);
};

// Keep revisions addressable by digest so concurrent siblings and interrupted
// retries cannot overwrite findings referenced by an earlier checkpoint.
export async function saveStepFinding(storagePath, runId, stepId, finding) {
  const path = runContentPath(storagePath, runId, 'findings');
  if (!path) return undefined;
  const text = JSON.stringify({ stepId, finding });
  const findingDigest = digest(text);
  await persistJsonFile(path, { runId, findings: { [findingDigest]: text } }, {
    merge: (previous, next) => ({ ...next, findings: { ...(previous?.runId === runId ? previous.findings : {}), ...next.findings } })
  });
  return findingDigest;
}

export async function readStepFinding(storagePath, { runId, stepId, findingDigest }) {
  const path = runContentPath(storagePath, runId, 'findings');
  if (!path) return undefined;
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    const text = saved.findings?.[findingDigest];
    if (saved.runId !== runId || typeof text !== 'string' || digest(text) !== findingDigest) return undefined;
    const record = JSON.parse(text);
    return record.stepId === stepId ? record.finding : undefined;
  } catch { return undefined; }
}

// Keep pending verification context addressable by digest so checkpoints and
// plan state events stay compact even when a step accumulates many actions.
export async function saveVerificationContext(storagePath, runId, stepId, context) {
  const path = runContentPath(storagePath, runId, 'verification-contexts');
  if (!path || !context || typeof context !== 'object') return undefined;
  const text = JSON.stringify({ stepId, context });
  const contextDigest = digest(text);
  await persistJsonFile(path, { runId, contexts: { [contextDigest]: text } }, {
    merge: (previous, next) => ({ ...next, contexts: { ...(previous?.runId === runId ? previous.contexts : {}), ...next.contexts } })
  });
  return contextDigest;
}

export async function readVerificationContext(storagePath, { runId, stepId, contextDigest } = {}) {
  const path = runContentPath(storagePath, runId, 'verification-contexts');
  if (!path || typeof contextDigest !== 'string') return undefined;
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    const text = saved.contexts?.[contextDigest];
    if (saved.runId !== runId || typeof text !== 'string' || digest(text) !== contextDigest) return undefined;
    const record = JSON.parse(text);
    return record.stepId === stepId ? record.context : undefined;
  } catch { return undefined; }
}

// Reasoning is conversation content, separate from the digest-only audit
// stream. Keep it beside responses so history can restore the expandable
// thinking row without making a large or sensitive event payload.
export async function saveRunThinking(storagePath, runId, text) {
  return saveRunText(storagePath, runId, text, 'thinking', 'text', 'thinkingDigest');
}

export async function readRunThinking(storagePath, runId, thinkingDigest) {
  return readRunText(storagePath, runId, thinkingDigest, 'thinking', 'text', 'thinkingDigest');
}

// Image bytes are local conversation content, so keep them beside the audit
// stream and store only stable references in TaskRunCreated.
export async function saveRunImages(storagePath, runId, images) {
  const path = imagePath(storagePath, runId);
  if (!path || !Array.isArray(images) || images.length === 0) return [];
  const records = images.map((image, index) => ({
    index,
    name: typeof image?.name === 'string' ? image.name : `image-${index + 1}`,
    mediaType: typeof image?.mediaType === 'string' ? image.mediaType : 'image/png',
    dataUrl: typeof image?.dataUrl === 'string' ? image.dataUrl : '',
    dataDigest: digest(typeof image?.dataUrl === 'string' ? image.dataUrl : '')
  }));
  await persistJsonFile(path, { schemaVersion: '1.0', runId, images: records });
  return records.map(({ index, name, mediaType, dataDigest }) => ({ index, name, mediaType, dataDigest }));
}

export async function readRunImages(storagePath, runId, refs) {
  const path = imagePath(storagePath, runId);
  if (!path || !Array.isArray(refs) || refs.length === 0) return [];
  try {
    const record = JSON.parse(await readFile(path, 'utf8'));
    if (record?.schemaVersion !== '1.0' || record.runId !== runId || !Array.isArray(record.images)) return [];
    return refs.flatMap((ref) => {
      const image = record.images.find((candidate) => candidate?.index === ref?.index);
      if (!image || typeof image.dataUrl !== 'string' || image.dataDigest !== ref.dataDigest
        || digest(image.dataUrl) !== ref.dataDigest) return [];
      return [{ name: image.name, mediaType: image.mediaType, dataUrl: image.dataUrl }];
    });
  } catch { return []; }
}

/**
 * Persist sanitized process outputs for failed or truncated commands beside
 * the audit stream so post-mortem diagnosis can recover full failure details
 * without bloating SQLite trajectory events.
 */
export async function saveProcessOutputLog(storagePath, runId, outputDigest, record) {
  const path = runContentPath(storagePath, runId, 'process-logs');
  if (!path || typeof outputDigest !== 'string' || !outputDigest || !record || typeof record !== 'object') {
    return undefined;
  }
  const entry = {
    ...(typeof record.command === 'string' ? { command: record.command.slice(0, 500) } : {}),
    ...(Array.isArray(record.args) ? { args: record.args.slice(0, 64).map((p) => String(p).slice(0, 300)) } : {}),
    ...(typeof record.cwd === 'string' ? { cwd: record.cwd.slice(0, 300) } : {}),
    ...(Number.isInteger(record.exitCode) || record.exitCode === null ? { exitCode: record.exitCode } : {}),
    ...(record.timedOut === true ? { timedOut: true } : {}),
    ...(record.aborted === true ? { aborted: true } : {}),
    ...(record.truncated === true ? { truncated: true } : {}),
    ...(typeof record.failureSummary === 'string' && record.failureSummary ? { failureSummary: record.failureSummary.slice(0, 280) } : {}),
    ...(record.testCounts ? { testCounts: record.testCounts } : {}),
    ...(Array.isArray(record.testFailures) && record.testFailures.length ? { testFailures: record.testFailures.slice(0, 24) } : {}),
    ...(typeof record.stdout === 'string' && record.stdout ? { stdout: record.stdout } : {}),
    ...(typeof record.stderr === 'string' && record.stderr ? { stderr: record.stderr } : {}),
    recordedAtMs: Number.isFinite(record.recordedAtMs) ? record.recordedAtMs : Date.now()
  };
  await persistJsonFile(path, { schemaVersion: '1.0', runId, logs: { [outputDigest]: entry } }, {
    merge: (previous, next) => ({
      ...next,
      logs: { ...(previous?.runId === runId && previous.logs ? previous.logs : {}), ...next.logs }
    })
  });
  return path;
}

export async function readProcessOutputLogs(storagePath, runId) {
  const path = runContentPath(storagePath, runId, 'process-logs');
  if (!path) return {};
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    if (saved?.schemaVersion === '1.0' && saved.runId === runId && saved.logs && typeof saved.logs === 'object') {
      return saved.logs;
    }
  } catch { /* Missing or damaged local log file must not break diagnostics. */ }
  return {};
}

export function processOutputLogPath(storagePath, runId) {
  return runContentPath(storagePath, runId, 'process-logs');
}
