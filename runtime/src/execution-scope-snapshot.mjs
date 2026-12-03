import { createHash } from 'node:crypto';

const FIELDS = [
  'runId', 'operationId', 'workspaceRootDigest', 'canonicalRootDigest',
  'repositoryRootDigest', 'beforeHead', 'allowedPathRoots', 'allowedPathGlobs',
  'forbiddenPathGlobs', 'allowedCapabilities', 'allowedCommands',
  'allowedNetworkTargets', 'allowedPathScope', 'executionMode', 'releaseChannel', 'policyVersion',
  'bindingSnapshotDigest', 'approvalScopeDigest', 'leaseScopeDigest',
  'decisionIds', 'createdAtMs'
];
const ARRAY_FIELDS = new Set([
  'allowedPathRoots', 'allowedPathGlobs', 'forbiddenPathGlobs',
  'allowedCapabilities', 'allowedCommands', 'allowedNetworkTargets', 'decisionIds'
]);
const SENSITIVE_ARRAY_FIELDS = new Set([
  'allowedPathRoots', 'allowedPathGlobs', 'forbiddenPathGlobs',
  'allowedCommands', 'allowedNetworkTargets'
]);
const MAX_ITEMS = 256;
const MAX_STRING = 512;

const digest = (value) => `sha256:${createHash('sha256').update(String(value), 'utf8').digest('hex')}`;
const cleanString = (value) => typeof value === 'string' ? value.normalize('NFC').trim().slice(0, MAX_STRING) : String(value ?? '').slice(0, MAX_STRING);
const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  return value;
};
const serialize = (value) => JSON.stringify(canonicalize(value));
const normalizeArray = (field, value) => [...new Set((Array.isArray(value) ? value : []).slice(0, MAX_ITEMS)
  .map(cleanString).filter(Boolean).map((item) => SENSITIVE_ARRAY_FIELDS.has(field) ? digest(item) : item))].sort();

export const sha256Digest = digest;
export const canonicalSerialize = serialize;

export function createExecutionScopeSnapshot(input = {}) {
  const snapshot = {};
  for (const field of FIELDS) {
    if (ARRAY_FIELDS.has(field)) snapshot[field] = normalizeArray(field, input[field]);
    else if (field === 'createdAtMs') snapshot[field] = Number.isFinite(input[field]) ? Math.trunc(input[field]) : 0;
    else snapshot[field] = cleanString(input[field]);
  }
  snapshot.snapshotDigest = digest(serialize(snapshot));
  return Object.freeze(snapshot);
}

export function compareExecutionScopeSnapshots(left, right) {
  const mismatchedFields = [];
  for (const field of [...FIELDS, 'snapshotDigest']) {
    if (serialize(left?.[field]) !== serialize(right?.[field])) mismatchedFields.push(field);
  }
  return { ok: mismatchedFields.length === 0, mismatchedFields };
}

export function compareGitObservations(before, after, scopeSnapshot = {}, options = {}) {
  const beforeStatus = before?.status ?? {};
  const afterStatus = after?.status ?? {};
  const beforePaths = new Set(Array.isArray(beforeStatus.pathDigests) ? beforeStatus.pathDigests : []);
  const afterPaths = new Set(Array.isArray(afterStatus.pathDigests) ? afterStatus.pathDigests : []);
  const changedPathDigests = [...new Set([
    ...[...afterPaths].filter((path) => !beforePaths.has(path)),
    ...[...beforePaths].filter((path) => !afterPaths.has(path))
  ])].sort();
  const allowedPathDigests = new Set(Array.isArray(scopeSnapshot.allowedPathRoots) ? scopeSnapshot.allowedPathRoots : []);
  // 'WORKSPACE' means the approved capability may change any repository path
  // (e.g. FULL_ACCESS shell/test commands). 'WORKSPACE_GIT' additionally permits
  // explicit git subcommands (add/commit/checkout/stash/push/etc.) to advance
  // index/HEAD/refs metadata while still failing closed on repo-root swaps or
  // .git symlink attacks.
  const workspaceScope = scopeSnapshot.allowedPathScope === 'WORKSPACE'
    || scopeSnapshot.allowedPathScope === 'WORKSPACE_GIT';
  const gitMetadataAllowed = scopeSnapshot.allowedPathScope === 'WORKSPACE_GIT';
  const outOfScopePathDigests = workspaceScope ? [] : changedPathDigests.filter((path) => !allowedPathDigests.has(path));
  const observationComplete = before?.available === true && after?.available === true
    && beforeStatus.pathDigestTruncated !== true && afterStatus.pathDigestTruncated !== true;
  const headChanged = before?.headDigest !== after?.headDigest;
  const indexChanged = before?.indexDigest !== after?.indexDigest;
  const refMetadataChanged = before?.metadataDigest !== after?.metadataDigest;
  const securityMetadataChanged = Boolean(
    before?.securityMetadataDigest !== undefined
    && after?.securityMetadataDigest !== undefined
    && before.securityMetadataDigest !== after.securityMetadataDigest
  );
  const criticalGitDrift = Boolean(
    before?.repositoryRootDigest !== after?.repositoryRootDigest
    || before?.metadataLinkDetected !== after?.metadataLinkDetected
  );
  const metadataChanged = Boolean(
    headChanged
    || indexChanged
    || criticalGitDrift
    || refMetadataChanged
    || securityMetadataChanged
  );

  let concurrentGitMutationAttributed = false;
  const attributedLeaseIds = [];
  const rawConcurrent = Array.isArray(options?.concurrentGitMutations) ? options.concurrentGitMutations : [];
  const currentRunId = typeof scopeSnapshot.runId === 'string' ? scopeSnapshot.runId.trim() : '';
  if (
    !gitMetadataAllowed
    && observationComplete
    && outOfScopePathDigests.length === 0
    && metadataChanged
    && !criticalGitDrift
    && !securityMetadataChanged
    && rawConcurrent.length > 0
    && currentRunId.length > 0
    && typeof before?.repositoryRootDigest === 'string'
    && before.repositoryRootDigest.length > 0
  ) {
    const windowStartMs = Number.isFinite(options?.windowStartMs)
      ? Math.trunc(options.windowStartMs)
      : (Number.isFinite(before?.observedAtMs) ? Math.trunc(before.observedAtMs) : null);
    const windowEndMs = Number.isFinite(options?.windowEndMs)
      ? Math.trunc(options.windowEndMs)
      : (Number.isFinite(after?.observedAtMs) ? Math.trunc(after.observedAtMs) : null);
    const candidates = rawConcurrent.filter((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      if (entry.status !== 'COMPLETED' || entry.allowedPathScope !== 'WORKSPACE_GIT') return false;
      if (entry.criticalGitDrift === true || entry.securityMetadataChanged === true) return false;
      if (typeof entry.runId !== 'string' || !entry.runId.trim() || entry.runId.trim() === currentRunId) return false;
      if (entry.repositoryRootDigest !== before.repositoryRootDigest) return false;
      if (windowStartMs !== null && (!Number.isFinite(entry.completedAtMs) || entry.completedAtMs < windowStartMs)) return false;
      if (windowEndMs !== null && (!Number.isFinite(entry.startedAtMs) || entry.startedAtMs > windowEndMs)) return false;
      return true;
    });
    if (candidates.length > 0) {
      const headMatch = !headChanged
        ? null
        : candidates.find((entry) => entry.beforeHeadDigest !== entry.afterHeadDigest && entry.afterHeadDigest === after?.headDigest);
      const indexMatch = !indexChanged
        ? null
        : candidates.find((entry) => entry.beforeIndexDigest !== entry.afterIndexDigest && entry.afterIndexDigest === after?.indexDigest);
      const hasUnchangedSecurityDigest = Boolean(
        typeof before?.securityMetadataDigest === 'string'
        && before.securityMetadataDigest.length > 0
        && before.securityMetadataDigest === after?.securityMetadataDigest
      );
      const refMetadataMatch = !refMetadataChanged
        ? null
        : (hasUnchangedSecurityDigest
          ? candidates.find((entry) => entry.beforeMetadataDigest !== entry.afterMetadataDigest && entry.afterMetadataDigest === after?.metadataDigest)
          : undefined);
      const headAttributed = !headChanged || Boolean(headMatch);
      const indexAttributed = !indexChanged || Boolean(indexMatch);
      const refMetadataAttributed = !refMetadataChanged || Boolean(refMetadataMatch);
      if (headAttributed && indexAttributed && refMetadataAttributed) {
        concurrentGitMutationAttributed = true;
        const matchedLeaseIds = new Set();
        for (const match of [headMatch, indexMatch, refMetadataMatch]) {
          if (match && typeof match.leaseId === 'string' && match.leaseId.trim()) {
            matchedLeaseIds.add(match.leaseId.trim());
          }
        }
        attributedLeaseIds.push(...[...matchedLeaseIds].sort());
      }
    }
  }

  const workingTreeChanged = before?.workingTreeDigest !== after?.workingTreeDigest;
  const untrackedChanged = before?.untrackedDigest !== after?.untrackedDigest;
  return {
    ok: !observationComplete || (
      outOfScopePathDigests.length === 0
      && (gitMetadataAllowed ? !criticalGitDrift : (!metadataChanged || concurrentGitMutationAttributed))
    ),
    auditDegraded: !observationComplete,
    observationComplete,
    metadataChanged,
    securityMetadataChanged,
    concurrentGitMutationAttributed,
    attributedLeaseIds,
    workingTreeChanged,
    untrackedChanged,
    changedPathDigests,
    outOfScopePathDigests
  };
}

export const createScopeSnapshot = createExecutionScopeSnapshot;
export const compareScopeSnapshots = compareExecutionScopeSnapshots;
