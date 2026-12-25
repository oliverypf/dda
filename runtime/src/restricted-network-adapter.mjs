import { lookup } from 'node:dns/promises';
import { performance } from 'node:perf_hooks';
import {
  ACTIONS,
  SAFETY_ERROR_CODES,
  SafetyError,
  boundOutput,
  digest,
  isPrivateNetworkAddress
} from './runtime-safety-monitor.mjs';

const MAX_TIMEOUT_MS = 60 * 1000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TRANSIENT_DNS_CODES = new Set(['EAI_AGAIN', 'ETIMEDOUT', 'SERVFAIL']);
const TIMEOUT_CAUSE_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT'
]);
const DNS_RETRY_DELAYS_MS = [150, 350];

const extractErrorCauseCode = (error) => {
  const candidates = [
    error?.cause?.code,
    error?.cause?.cause?.code,
    error?.code
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^[A-Z0-9_]{2,64}$/u.test(candidate)) {
      return candidate;
    }
  }
  return undefined;
};

const boundedLimit = (value, maximum, fallback) => {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_INVALID, 'limit');
  }
  return value;
};

const resultFits = (result, maxBytes, maxChars) => {
  const serialized = JSON.stringify(result);
  return serialized.length <= maxChars && Buffer.byteLength(serialized, 'utf8') <= maxBytes;
};

// The registry measures the serialized tool result. A body that fills the
// ceiling by itself leaves no room for the result fields or JSON escapes.
const fitResultBody = (result, maxBytes, maxChars) => {
  if (typeof result.body !== 'string' || resultFits(result, maxBytes, maxChars)) return result;
  const source = result.body;
  let low = 0;
  let high = source.length;
  let best = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    result.body = source.slice(0, mid);
    if (resultFits(result, maxBytes, maxChars)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  result.body = source.slice(0, best);
  result.truncated = true;
  return result;
};

/**
 * Network adapter behind the same one-shot lease boundary as the process and
 * file executors. Redirects always fail closed: following one would require a
 * second authorization, and a consumed lease can never authorize it.
 */
export class RestrictedNetworkAdapter {
  #monitor;
  #fetchImpl;
  #lookup;
  #activeRequests = 0;
  #maxConcurrentRequests;

  constructor({ monitor, fetch: fetchImpl = globalThis.fetch, lookup: lookupImpl = lookup, maxConcurrentRequests = 2 } = {}) {
    if (!monitor) throw new TypeError('NETWORK_MONITOR_REQUIRED');
    this.#monitor = monitor;
    this.#fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.#lookup = typeof lookupImpl === 'function' ? lookupImpl : null;
    if (!Number.isInteger(maxConcurrentRequests) || maxConcurrentRequests < 1 || maxConcurrentRequests > 16) {
      throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_INVALID, 'maxConcurrentRequests');
    }
    this.#maxConcurrentRequests = maxConcurrentRequests;
  }

  get monitor() { return this.#monitor; }

  async request(request = {}, options = {}) {
    if (this.#activeRequests >= this.#maxConcurrentRequests) {
      throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_CONCURRENCY_LIMIT);
    }
    this.#activeRequests += 1;
    try {
      return await this.#request(request, options);
    } finally {
      this.#activeRequests -= 1;
    }
  }

  async #request(request = {}, { lease, signal } = {}) {
    if (typeof this.#fetchImpl !== 'function') throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_INVALID, 'fetch');
    const authorization = await this.#monitor.authorize(ACTIONS.NETWORK, request, lease, { signal });
    const target = authorization.target;
    await this.#assertResolvable(target.host);
    const limits = this.#monitor.limits;
    const timeoutMs = boundedLimit(request.timeoutMs, MAX_TIMEOUT_MS, 15 * 1000);
    const headersTimeoutMs = request.headersTimeoutMs !== undefined
      ? boundedLimit(request.headersTimeoutMs, timeoutMs, timeoutMs)
      : undefined;
    const maxResponseBytes = boundedLimit(request.maxResponseBytes, limits.maxOutputBytes, limits.maxOutputBytes);
    const maxResponseChars = boundedLimit(request.maxResponseChars, limits.maxOutputChars, limits.maxOutputChars);
    const controller = new AbortController();
    let responseReceived = false;
    let timedOut = false;
    let timedOutPhase;
    let effectiveTimeoutMs = timeoutMs;
    const timer = setTimeout(() => {
      timedOut = true;
      timedOutPhase ??= responseReceived ? 'BODY_READ_TIMEOUT' : 'HEADERS_WAIT_TIMEOUT';
      effectiveTimeoutMs = timeoutMs;
      controller.abort(new SafetyError('EXECUTOR_NETWORK_TIMEOUT'));
    }, timeoutMs);
    const headersTimer = headersTimeoutMs !== undefined && headersTimeoutMs < timeoutMs
      ? setTimeout(() => {
          if (responseReceived) return;
          timedOut = true;
          timedOutPhase = 'HEADERS_WAIT_TIMEOUT';
          effectiveTimeoutMs = headersTimeoutMs;
          controller.abort(new SafetyError('EXECUTOR_NETWORK_TIMEOUT'));
        }, headersTimeoutMs)
      : undefined;
    const onOuterAbort = () => controller.abort(signal.reason instanceof Error ? signal.reason : new SafetyError('EXECUTOR_ABORTED'));
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    if (signal?.aborted) onOuterAbort();
    const startedAt = performance.now();
    try {
      const url = `${target.scheme}://${target.host}${target.port ? `:${target.port}` : ''}${target.path}`;
      lease?.assertLiveBeforeEffect?.({ signal });
      const response = await this.#fetchImpl(url, {
        method: target.method,
        ...(target.headers ? { headers: target.headers } : {}),
        ...(target.body !== undefined && target.method !== 'GET' && target.method !== 'HEAD' ? { body: target.body } : {}),
        redirect: 'manual',
        signal: controller.signal
      });
      responseReceived = true;
      if (headersTimer) clearTimeout(headersTimer);
      if (REDIRECT_STATUSES.has(response.status)) {
        const redirectError = new SafetyError(SAFETY_ERROR_CODES.NETWORK_REDIRECT_FORBIDDEN, `${target.scheme}://${target.host}${target.path}`);
        redirectError.redirectStatus = response.status;
        const rawLocation = typeof response.headers?.get === 'function' ? response.headers.get('location') : response.headers?.location;
        if (typeof rawLocation === 'string' && rawLocation.trim() && !/[\r\n\u0000]/u.test(rawLocation)) {
          redirectError.redirectLocation = rawLocation.trim().slice(0, 2048);
        }
        throw redirectError;
      }
      // DNS rebinding guard: the address that answered may differ from the
      // address we validated. Re-resolve after the response and fail closed
      // when the host now maps into a private or metadata range.
      await this.#assertResolvable(target.host);
      const body = await this.#collectBody(response, { maxResponseBytes, maxResponseChars });
      const aborted = signal?.aborted === true;
      return fitResultBody({
        ok: !timedOut && !aborted && response.status >= 200 && response.status < 300,
        status: response.status,
        aborted,
        timedOut,
        truncated: body.truncated,
        body: body.text,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        action: ACTIONS.NETWORK,
        targetDigest: digest(JSON.stringify({
          host: target.host,
          port: target.port,
          scheme: target.scheme,
          method: target.method,
          path: target.path
        })),
        lease: authorization.lease?.id ?? null
      }, maxResponseBytes, maxResponseChars);
    } catch (error) {
      if (timedOut) {
        const causeCode = extractErrorCauseCode(error)
          ?? timedOutPhase
          ?? (responseReceived ? 'BODY_READ_TIMEOUT' : 'HEADERS_WAIT_TIMEOUT');
        return {
          ok: false,
          status: null,
          aborted: signal?.aborted === true,
          timedOut: true,
          timeoutMs: effectiveTimeoutMs,
          errorCode: 'EXECUTOR_NETWORK_TIMEOUT',
          causeCode,
          message: `网络请求超时（${effectiveTimeoutMs}ms），未取得响应。`,
          truncated: true,
          body: '',
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
          action: ACTIONS.NETWORK,
          lease: authorization.lease?.id ?? null
        };
      }
      if (error instanceof SafetyError) throw error;
      if (error?.name === 'AbortError' || controller.signal.aborted) {
        const aborted = signal?.aborted === true;
        return {
          ok: false,
          status: null,
          aborted,
          timedOut,
          timeoutMs,
          errorCode: aborted ? 'EXECUTOR_ABORTED' : 'EXECUTOR_NETWORK_ABORTED',
          message: aborted ? '网络请求已被任务中止。' : '网络请求被中断，未取得响应。',
          truncated: true,
          body: '',
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
          action: ACTIONS.NETWORK,
          lease: authorization.lease?.id ?? null
        };
      }
      const cause = extractErrorCauseCode(error);
      const causeTimedOut = Boolean(cause && TIMEOUT_CAUSE_CODES.has(cause));
      const detail = cause ? `（${cause}）` : '';
      const networkError = new SafetyError('EXECUTOR_NETWORK_FAILED', `网络请求失败，未取得响应。${detail}`);
      if (cause) networkError.causeCode = cause;
      if (causeTimedOut) networkError.timedOut = true;
      networkError.timeoutMs = timeoutMs;
      throw networkError;
    } finally {
      clearTimeout(timer);
      if (headersTimer) clearTimeout(headersTimer);
      signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  async #assertResolvable(host) {
    if (!this.#lookup) return;
    let records;
    for (let attempt = 0; ; attempt += 1) {
      try {
        records = await this.#lookup(host, { all: true });
        break;
      } catch (error) {
        if (TRANSIENT_DNS_CODES.has(error?.code) && attempt < DNS_RETRY_DELAYS_MS.length) {
          await new Promise((resolve) => setTimeout(resolve, DNS_RETRY_DELAYS_MS[attempt]));
          continue;
        }
        const dnsError = new SafetyError(SAFETY_ERROR_CODES.NETWORK_RESOLVED_FORBIDDEN, host);
        const dnsCode = extractErrorCauseCode(error);
        if (dnsCode) dnsError.causeCode = dnsCode;
        if (dnsCode && TIMEOUT_CAUSE_CODES.has(dnsCode)) dnsError.timedOut = true;
        throw dnsError;
      }
    }
    const addresses = (Array.isArray(records) ? records : [records])
      .map((record) => typeof record === 'string' ? record : record?.address)
      .filter((value) => typeof value === 'string' && value);
    if (!addresses.length) throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_RESOLVED_FORBIDDEN, host);
    for (const address of addresses) {
      if (isPrivateNetworkAddress(address)) {
        const privateIpError = new SafetyError(SAFETY_ERROR_CODES.NETWORK_RESOLVED_FORBIDDEN, host);
        privateIpError.causeCode = 'PRIVATE_IP_BLOCKED';
        throw privateIpError;
      }
    }
  }

  async #collectBody(response, { maxResponseBytes, maxResponseChars }) {
    const stream = response?.body;
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      const chunks = [];
      let received = 0;
      let truncated = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value ?? []);
        received += chunk.byteLength;
        if (received > maxResponseBytes) {
          chunks.push(chunk.subarray(0, Math.max(0, chunk.byteLength - (received - maxResponseBytes))));
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(chunk);
      }
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const bounded = boundOutput(bodyText, {
        maxOutputBytes: maxResponseBytes,
        maxOutputChars: maxResponseChars
      });
      return { text: bounded.text, truncated: truncated || bounded.truncated };
    }
    const text = await response.text();
    return boundOutput(text, { maxOutputBytes: maxResponseBytes, maxOutputChars: maxResponseChars });
  }
}

export const createRestrictedNetworkAdapter = (options) => new RestrictedNetworkAdapter(options);
