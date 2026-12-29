import { randomUUID } from 'node:crypto';
import { cacheDigest, prefixShape, comparePrefixShapes } from './prompt-cache.mjs';

const textSize = (value, depth = 0) => {
  if (depth > 32) return 0;
  if (typeof value === 'string') return value.length;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).length;
  if (Array.isArray(value)) return value.reduce((total, item) => total + textSize(item, depth + 1), 0);
  if (value && typeof value === 'object') return Object.values(value).reduce((total, item) => total + textSize(item, depth + 1), 0);
  return 0;
};
const serializedJsonSize = (value) => {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'string') return value.length;
  try {
    return JSON.stringify(value).length;
  } catch {
    return textSize(value);
  }
};
// Lengths only. The sample must not keep prompt text.
// Use serialized JSON size for tool schemas so nested JSON Schema keys/braces
// reflect actual wire payload weight instead of truncating at shallow depth.
export const promptCharBuckets = (request) => ({
  systemChars: textSize(request?.system),
  toolsChars: Array.isArray(request?.tools) && request.tools.length > 0 ? serializedJsonSize(request.tools) : 0,
  messageChars: textSize(request?.messages)
});
const FIRST_TOKEN_CHUNK = new Set(['text-delta', 'reasoning-delta', 'tool-call', 'tool-call-delta']);
const count = (n) => Number.isSafeInteger(n) && n >= 0 ? n : null;
const sum = (a, b) => a === null || b === null ? null : count(a + b);
const pick = (...values) => values.find((v) => v !== undefined && v !== null);

// dsh-llm uses DISJOINT input/cache-read/cache-write counts. Our stored input is
// the inclusive total, matching OpenAI/DeepSeek prompt_tokens and the ratio.
export const normalizeTokenUsage = (usage) => {
  const input = count(usage?.inputTokens), output = count(usage?.outputTokens);
  const read = count(usage?.cacheReadTokens), write = count(usage?.cacheWriteTokens);
  const inputTokens = input === null ? null : sum(sum(input, read ?? 0), write ?? 0);
  const cachedInputTokens = read !== null && inputTokens !== null && read <= inputTokens ? read : null;
  return {
    inputTokens, outputTokens: output,
    totalTokens: sum(inputTokens, output), cachedInputTokens,
    uncachedInputTokens: cachedInputTokens === null ? null : inputTokens - cachedInputTokens,
    cacheReported: cachedInputTokens !== null,
    usageReported: inputTokens !== null || output !== null
  };
};

// Return standard dsh counters. Missing cache data stays absent, never zero.
export const providerTokenUsage = (raw, protocol) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const isAnthropic = protocol === 'anthropic-messages';
  let input = isAnthropic
    ? (() => {
        const base = count(raw.input_tokens);
        if (base === null) return null;
        return sum(sum(base, count(raw.cache_read_input_tokens) ?? 0), count(raw.cache_creation_input_tokens) ?? 0);
      })()
    : count(protocol === 'responses' ? raw.input_tokens : raw.prompt_tokens);
  if (input === null && protocol !== 'responses' && !isAnthropic && Number.isSafeInteger(raw.input_tokens) && raw.input_tokens >= 0
    && (raw.cache_read_input_tokens !== undefined || raw.cache_creation_input_tokens !== undefined)) {
    input = sum(sum(count(raw.input_tokens), count(raw.cache_read_input_tokens) ?? 0), count(raw.cache_creation_input_tokens) ?? 0);
  }
  let cached = count(protocol === 'responses' ? raw.input_tokens_details?.cached_tokens
    : isAnthropic
      ? raw.cache_read_input_tokens
      : pick(
          raw.prompt_tokens_details?.cached_tokens,
          raw.prompt_tokens_details?.cache_read_tokens,
          raw.prompt_tokens_details?.cache_read_input_tokens,
          raw.prompt_cache_hit_tokens,
          raw.cache_read_input_tokens
        ));
  const miss = count(raw.prompt_cache_miss_tokens);
  if (input === null && protocol !== 'responses' && !isAnthropic && cached !== null && miss !== null) input = sum(cached, miss);
  if (input === null || (cached !== null && cached > input) || (cached !== null && miss !== null && cached + miss !== input)) cached = null;
  const output = count((protocol === 'responses' || isAnthropic) ? raw.output_tokens : raw.completion_tokens);
  if (input === null && output === null) return undefined;
  return {
    ...(input === null ? {} : { inputTokens: input - (cached ?? 0) }),
    ...(output === null ? {} : { outputTokens: output }),
    ...(cached === null ? {} : { cacheReadTokens: cached })
  };
};

export const emptyUsageSummary = () => ({
  schemaVersion: '1.0', calls: 0, usageReportedCalls: 0, cacheReportedCalls: 0,
  inputTokens: 0, outputTokens: 0, cacheEligibleInputTokens: 0, cachedInputTokens: 0,
  uncachedInputTokens: 0, cacheHitRate: null, cacheCoverage: null,
  estimated: false, source: 'PROVIDER_USAGE', prefixChangedCalls: 0
});
export const addUsageSample = (summary, sample) => {
  const input = count(sample?.inputTokens), output = count(sample?.outputTokens), cached = count(sample?.cachedInputTokens);
  summary.calls += 1;
  if (input !== null || output !== null) summary.usageReportedCalls += 1;
  summary.inputTokens += input ?? 0;
  summary.outputTokens += output ?? 0;
  if (input !== null && cached !== null && cached <= input) {
    summary.cacheReportedCalls += 1;
    summary.cacheEligibleInputTokens += input;
    summary.cachedInputTokens += cached;
    summary.uncachedInputTokens += input - cached;
  }
  if (sample?.prefixChanged === true) summary.prefixChangedCalls += 1;
  summary.cacheHitRate = summary.cacheEligibleInputTokens > 0 ? summary.cachedInputTokens / summary.cacheEligibleInputTokens : null;
  summary.cacheCoverage = summary.calls ? summary.cacheReportedCalls / summary.calls : null;
  return summary;
};

export const MODEL_USAGE_WRAPPED = Symbol.for('dda.modelUsage.wrapped');

// Wrap every role/provider invocation, including tool rounds and failures.
// State is per task/provider; only digests and numeric usage are persisted.
export const withModelUsage = (provider, { scope, onUsage, onRecordingError = () => {} } = {}) => {
  const shapes = new Map();
  const wrapped = {
    ...provider,
    async *stream(request) {
      const {
        onModelUsageSample,
        subagentId,
        cacheScope: requestedCacheScope,
        ...forwardRequest
      } = request ?? {};
      const role = forwardRequest.cacheRole ?? forwardRequest.messages?.[0]?.source?.role ?? 'executor';
      const roleKey = ['planner', 'executor', 'verifier', 'semanticVerifier', 'council', 'candidate', 'candidate-judge'].includes(role) ? role : 'other';
      const effectiveCacheScope = typeof requestedCacheScope === 'string' && requestedCacheScope
        ? requestedCacheScope
        : cacheDigest(scope ?? '');
      const shapeKey = `${effectiveCacheScope}::${roleKey}`;
      const shape = prefixShape(forwardRequest);
      const reasons = comparePrefixShapes(shapes.get(shapeKey), shape);
      shapes.set(shapeKey, shape);
      let usage, status = 'UNKNOWN';
      let firstTokenAt;
      const start = Date.now();
      const buckets = promptCharBuckets(forwardRequest);
      try {
        for await (const chunk of provider.stream({ ...forwardRequest, cacheScope: effectiveCacheScope, cacheRole: roleKey })) {
          if (firstTokenAt === undefined && FIRST_TOKEN_CHUNK.has(chunk?.type)) firstTokenAt = Date.now();
          if (chunk?.type === 'usage') usage = chunk.usage;
          if (chunk?.type === 'finish') status = ['error', 'aborted'].includes(chunk.reason?.kind) ? 'FAILED' : 'SUCCEEDED';
          yield chunk;
        }
      } catch (error) {
        status = forwardRequest.signal?.aborted ? 'CANCELLED' : 'FAILED';
        throw error;
      } finally {
        if (forwardRequest.signal?.aborted) status = 'CANCELLED';
        const sample = {
          schemaVersion: '1.0', invocationId: randomUUID(), role: roleKey,
          provider: String(provider.provider ?? 'unknown').slice(0, 80),
          model: String(provider.model ?? 'unknown').slice(0, 240),
          protocol: String(provider.protocol ?? 'unknown').slice(0, 40),
          ...(typeof subagentId === 'string' && subagentId ? { subagentId } : {}),
          ...normalizeTokenUsage(usage), status,
          latencyMs: Math.max(0, Date.now() - start),
          ttftMs: firstTokenAt === undefined ? null : Math.max(0, firstTokenAt - start),
          ...buckets,
          prefixChanged: reasons.length > 0, prefixChangeReasons: reasons, ...shape
        };
        // Usage is observational: never retry a model/tool or change its result
        // when telemetry persistence fails. A recording gap is explicitly reported.
        try { await onUsage?.(sample); } catch { onRecordingError('MODEL_USAGE_RECORD_FAILED'); }
        if (typeof onModelUsageSample === 'function') {
          try { await onModelUsageSample(sample); } catch { /* local subagent accounting must not fail stream */ }
        }
      }
    }
  };
  Object.defineProperty(wrapped, MODEL_USAGE_WRAPPED, { value: true, enumerable: false });
  return wrapped;
};

export const readModelUsage = async (eventStore, { runId } = {}) => {
  const totals = emptyUsageSummary();
  const byModel = Object.create(null);
  let legacyEgressRecords = 0;
  for await (const event of eventStore.iterate({
    ...(runId ? { runId } : {}),
    kinds: ['ModelUsageRecorded', 'ModelEgressRecorded'],
    limit: 1000
  })) {
    if (event.kind === 'ModelEgressRecorded') legacyEgressRecords += Array.isArray(event.payload?.records) ? event.payload.records.length : 0;
    if (event.kind !== 'ModelUsageRecorded') continue;
    addUsageSample(totals, event.payload);
    const sample = event.payload;
    const key = [sample.provider, sample.protocol, sample.model].map(v => String(v ?? '').slice(0, 240)).join('/');
    if (!byModel[key] && Object.keys(byModel).length < 256) byModel[key] = emptyUsageSummary();
    if (byModel[key]) addUsageSample(byModel[key], sample);
  }
  return { ...totals, byModel, legacyEgressRecords, historicalCoverage: 'SINCE_USAGE_INSTRUMENTATION',
    status: totals.cacheReportedCalls ? 'REPORTED' : 'UNKNOWN',
    reason: totals.cacheReportedCalls ? undefined : totals.calls ? 'PROVIDER_CACHE_USAGE_NOT_REPORTED' : 'NO_RECORDED_PROVIDER_USAGE' };
};
