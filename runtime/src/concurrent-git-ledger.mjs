import { persistJsonFile, readPersistentJsonFile } from './persistent-json-store.mjs';

export const CONCURRENT_GIT_LEDGER_SCHEMA_VERSION = '1.0';
const MAX_ENTRIES = 256;
const RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_STALE_ACTIVE_MS = 10 * 60 * 1000;
const DEFAULT_WAIT_MS = 5_000;
const DEFAULT_POLL_INTERVAL_MS = 150;
const VALID_STATUSES = new Set(['ACTIVE', 'COMPLETED', 'FAILED']);
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const cleanId = (value, max = 240) => (
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined
);

const cleanDigest = (value) => (
  typeof value === 'string' && DIGEST_PATTERN.test(value) ? value : null
);

const cleanTime = (value) => (
  Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null
);

const normalizeEntry = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const leaseId = cleanId(raw.leaseId);
  const runId = cleanId(raw.runId);
  const repositoryRootDigest = cleanDigest(raw.repositoryRootDigest);
  const startedAtMs = cleanTime(raw.startedAtMs);
  if (!leaseId || !runId || !repositoryRootDigest || startedAtMs === null) return null;
  if (!VALID_STATUSES.has(raw.status)) return null;
  if (raw.allowedPathScope !== 'WORKSPACE_GIT') return null;
  const completedAtMs = cleanTime(raw.completedAtMs);
  if (raw.status === 'COMPLETED' && completedAtMs === null) return null;
  return {
    leaseId,
    runId,
    ...(cleanId(raw.operationId) ? { operationId: cleanId(raw.operationId) } : {}),
    repositoryRootDigest,
    allowedPathScope: 'WORKSPACE_GIT',
    status: raw.status,
    startedAtMs,
    completedAtMs,
    beforeHeadDigest: cleanDigest(raw.beforeHeadDigest),
    afterHeadDigest: cleanDigest(raw.afterHeadDigest),
    beforeIndexDigest: cleanDigest(raw.beforeIndexDigest),
    afterIndexDigest: cleanDigest(raw.afterIndexDigest),
    beforeMetadataDigest: cleanDigest(raw.beforeMetadataDigest),
    afterMetadataDigest: cleanDigest(raw.afterMetadataDigest),
    beforeSecurityMetadataDigest: cleanDigest(raw.beforeSecurityMetadataDigest),
    afterSecurityMetadataDigest: cleanDigest(raw.afterSecurityMetadataDigest),
    securityMetadataChanged: raw.securityMetadataChanged === true,
    criticalGitDrift: raw.criticalGitDrift === true
  };
};

const pruneEntries = (entries, nowMs) => {
  const cutoff = nowMs - RETENTION_MS;
  const byLease = new Map();
  for (const raw of entries) {
    const entry = normalizeEntry(raw);
    if (!entry) continue;
    const timestamp = entry.completedAtMs ?? entry.startedAtMs;
    if (timestamp < cutoff) continue;
    const prev = byLease.get(entry.leaseId);
    if (!prev) {
      byLease.set(entry.leaseId, entry);
      continue;
    }
    // Prefer terminal state (COMPLETED/FAILED) over ACTIVE, or later completion.
    if (prev.status === 'ACTIVE' && entry.status !== 'ACTIVE') {
      byLease.set(entry.leaseId, entry);
    } else if (prev.status === entry.status && (entry.completedAtMs ?? entry.startedAtMs) >= (prev.completedAtMs ?? prev.startedAtMs)) {
      byLease.set(entry.leaseId, entry);
    }
  }
  return [...byLease.values()]
    .sort((a, b) => (a.completedAtMs ?? a.startedAtMs) - (b.completedAtMs ?? b.startedAtMs))
    .slice(-MAX_ENTRIES);
};

export const concurrentGitLedgerPathForAuditStore = (gitAuditPath) => (
  typeof gitAuditPath === 'string' && gitAuditPath.trim()
    ? `${gitAuditPath.trim()}.concurrent-git.json`
    : undefined
);

export class ConcurrentGitLedger {
  #storagePath;
  #entries = new Map();
  #queue = Promise.resolve();
  #staleActiveMs;
  #now;

  constructor({ storagePath, staleActiveMs = DEFAULT_STALE_ACTIVE_MS, now = () => Date.now() } = {}) {
    this.#storagePath = typeof storagePath === 'string' && storagePath.trim() ? storagePath.trim() : undefined;
    this.#staleActiveMs = Number.isInteger(staleActiveMs) && staleActiveMs > 0 ? staleActiveMs : DEFAULT_STALE_ACTIVE_MS;
    this.#now = now;
  }

  async #upsert(entry) {
    const normalized = normalizeEntry(entry);
    if (!normalized) return null;
    const run = async () => {
      const nowMs = this.#now();
      const nextMap = new Map(this.#entries);
      nextMap.set(normalized.leaseId, normalized);
      const localPruned = pruneEntries([...nextMap.values()], nowMs);
      if (this.#storagePath) {
        let mergedEntries = localPruned;
        await persistJsonFile(this.#storagePath, {
          schemaVersion: CONCURRENT_GIT_LEDGER_SCHEMA_VERSION,
          entries: localPruned
        }, {
          merge: (existing) => {
            const existingEntries = existing?.schemaVersion === CONCURRENT_GIT_LEDGER_SCHEMA_VERSION && Array.isArray(existing.entries)
              ? existing.entries
              : [];
            mergedEntries = pruneEntries([...existingEntries, ...localPruned], nowMs);
            return {
              schemaVersion: CONCURRENT_GIT_LEDGER_SCHEMA_VERSION,
              entries: mergedEntries
            };
          }
        });
        this.#entries = new Map(mergedEntries.map((item) => [item.leaseId, item]));
      } else {
        this.#entries = new Map(localPruned.map((item) => [item.leaseId, item]));
      }
      return structuredClone(normalized);
    };
    this.#queue = this.#queue.then(run, run);
    return this.#queue;
  }

  async #readFresh() {
    if (!this.#storagePath) {
      return pruneEntries([...this.#entries.values()], this.#now());
    }
    const parsed = await readPersistentJsonFile(this.#storagePath).catch(() => undefined);
    if (!parsed || parsed.schemaVersion !== CONCURRENT_GIT_LEDGER_SCHEMA_VERSION || !Array.isArray(parsed.entries)) {
      return [];
    }
    const entries = pruneEntries(parsed.entries, this.#now());
    this.#entries = new Map(entries.map((item) => [item.leaseId, item]));
    return entries;
  }

  async recordStarted({ leaseId, runId, operationId, beforeObservation, startedAtMs = this.#now() } = {}) {
    if (!beforeObservation || beforeObservation.available !== true) return null;
    return this.#upsert({
      leaseId,
      runId,
      operationId,
      repositoryRootDigest: beforeObservation.repositoryRootDigest,
      allowedPathScope: 'WORKSPACE_GIT',
      status: 'ACTIVE',
      startedAtMs,
      completedAtMs: null,
      beforeHeadDigest: beforeObservation.headDigest ?? null,
      afterHeadDigest: null,
      beforeIndexDigest: beforeObservation.indexDigest ?? null,
      afterIndexDigest: null,
      beforeMetadataDigest: beforeObservation.metadataDigest ?? null,
      afterMetadataDigest: null,
      beforeSecurityMetadataDigest: beforeObservation.securityMetadataDigest ?? null,
      afterSecurityMetadataDigest: null,
      securityMetadataChanged: false,
      criticalGitDrift: false
    });
  }

  async recordCompleted({
    leaseId,
    runId,
    operationId,
    beforeObservation,
    afterObservation,
    startedAtMs,
    completedAtMs = this.#now(),
    securityMetadataChanged = false,
    criticalGitDrift = false
  } = {}) {
    if (!beforeObservation || beforeObservation.available !== true || !afterObservation || afterObservation.available !== true) {
      return this.recordFailed({ leaseId, runId, operationId, beforeObservation, startedAtMs, completedAtMs });
    }
    const existing = this.#entries.get(cleanId(leaseId));
    const effectiveStart = cleanTime(startedAtMs) ?? existing?.startedAtMs ?? cleanTime(beforeObservation.observedAtMs) ?? completedAtMs;
    const effectiveEnd = Math.max(effectiveStart, cleanTime(completedAtMs) ?? this.#now());
    const computedSecurityChanged = securityMetadataChanged === true || Boolean(
      beforeObservation.securityMetadataDigest
      && afterObservation.securityMetadataDigest
      && beforeObservation.securityMetadataDigest !== afterObservation.securityMetadataDigest
    );
    const computedCriticalDrift = criticalGitDrift === true || Boolean(
      beforeObservation.repositoryRootDigest !== afterObservation.repositoryRootDigest
      || beforeObservation.metadataLinkDetected !== afterObservation.metadataLinkDetected
    );
    return this.#upsert({
      leaseId,
      runId: runId ?? existing?.runId,
      operationId: operationId ?? existing?.operationId,
      repositoryRootDigest: beforeObservation.repositoryRootDigest,
      allowedPathScope: 'WORKSPACE_GIT',
      status: computedCriticalDrift ? 'FAILED' : 'COMPLETED',
      startedAtMs: effectiveStart,
      completedAtMs: effectiveEnd,
      beforeHeadDigest: beforeObservation.headDigest ?? null,
      afterHeadDigest: afterObservation.headDigest ?? null,
      beforeIndexDigest: beforeObservation.indexDigest ?? null,
      afterIndexDigest: afterObservation.indexDigest ?? null,
      beforeMetadataDigest: beforeObservation.metadataDigest ?? null,
      afterMetadataDigest: afterObservation.metadataDigest ?? null,
      beforeSecurityMetadataDigest: beforeObservation.securityMetadataDigest ?? null,
      afterSecurityMetadataDigest: afterObservation.securityMetadataDigest ?? null,
      securityMetadataChanged: computedSecurityChanged,
      criticalGitDrift: computedCriticalDrift
    });
  }

  async recordFailed({ leaseId, runId, operationId, beforeObservation, startedAtMs, completedAtMs = this.#now() } = {}) {
    const id = cleanId(leaseId);
    if (!id) return null;
    const existing = this.#entries.get(id);
    const repositoryRootDigest = beforeObservation?.repositoryRootDigest ?? existing?.repositoryRootDigest;
    const effectiveRunId = runId ?? existing?.runId;
    if (!repositoryRootDigest || !effectiveRunId) return null;
    const effectiveStart = cleanTime(startedAtMs) ?? existing?.startedAtMs ?? completedAtMs;
    return this.#upsert({
      leaseId: id,
      runId: effectiveRunId,
      operationId: operationId ?? existing?.operationId,
      repositoryRootDigest,
      allowedPathScope: 'WORKSPACE_GIT',
      status: 'FAILED',
      startedAtMs: effectiveStart,
      completedAtMs: Math.max(effectiveStart, cleanTime(completedAtMs) ?? this.#now()),
      beforeHeadDigest: existing?.beforeHeadDigest ?? beforeObservation?.headDigest ?? null,
      afterHeadDigest: null,
      beforeIndexDigest: existing?.beforeIndexDigest ?? beforeObservation?.indexDigest ?? null,
      afterIndexDigest: null,
      beforeMetadataDigest: existing?.beforeMetadataDigest ?? beforeObservation?.metadataDigest ?? null,
      afterMetadataDigest: null,
      beforeSecurityMetadataDigest: existing?.beforeSecurityMetadataDigest ?? beforeObservation?.securityMetadataDigest ?? null,
      afterSecurityMetadataDigest: null,
      securityMetadataChanged: existing?.securityMetadataChanged === true,
      criticalGitDrift: existing?.criticalGitDrift === true
    });
  }

  async listOverlapping({ repositoryRootDigest, excludeRunId, windowStartMs, windowEndMs } = {}) {
    const repoDigest = cleanDigest(repositoryRootDigest);
    if (!repoDigest) return { completed: [], active: [] };
    const entries = await this.#readFresh();
    const nowMs = this.#now();
    const excluded = cleanId(excludeRunId);
    const start = cleanTime(windowStartMs);
    const end = cleanTime(windowEndMs);
    const completed = [];
    const active = [];
    for (const entry of entries) {
      if (entry.repositoryRootDigest !== repoDigest) continue;
      if (excluded && entry.runId === excluded) continue;
      if (entry.status === 'COMPLETED') {
        if (start !== null && entry.completedAtMs < start) continue;
        if (end !== null && entry.startedAtMs > end) continue;
        completed.push(structuredClone(entry));
      } else if (entry.status === 'ACTIVE') {
        if (nowMs - entry.startedAtMs > this.#staleActiveMs) continue;
        if (end !== null && entry.startedAtMs > end) continue;
        active.push(structuredClone(entry));
      }
    }
    return { completed, active };
  }

  async resolveAttribution({
    repositoryRootDigest,
    excludeRunId,
    windowStartMs,
    windowEndMs,
    evaluate,
    waitMs = DEFAULT_WAIT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS
  } = {}) {
    if (typeof evaluate !== 'function') return null;
    const deadline = this.#now() + Math.max(0, Number.isFinite(waitMs) ? waitMs : DEFAULT_WAIT_MS);
    const interval = Math.max(10, Number.isFinite(pollIntervalMs) ? pollIntervalMs : DEFAULT_POLL_INTERVAL_MS);
    while (true) {
      const { completed, active } = await this.listOverlapping({
        repositoryRootDigest,
        excludeRunId,
        windowStartMs,
        windowEndMs
      });
      const result = evaluate(completed);
      if (result?.ok === true) return result;
      if (active.length === 0 || this.#now() >= deadline) return result;
      const remaining = deadline - this.#now();
      if (remaining <= 0) return result;
      await sleep(Math.min(interval, remaining));
    }
  }
}

export const createConcurrentGitLedger = (options) => new ConcurrentGitLedger(options);
