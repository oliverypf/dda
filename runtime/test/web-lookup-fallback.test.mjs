import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { registerExecutorTools } from '../src/controlled-tools.mjs';
import { webLookupRequest, webLookupResult, WEB_SEARCH, WEB_FETCH } from '../src/web-lookup.mjs';

const noopExecutor = {
  shell: async () => ({ ok: true }),
  writeFile: async () => ({ ok: true }),
  test: async () => ({ ok: true })
};

test('bing search request and HTML parsing produce clean results', () => {
  const req = webLookupRequest(WEB_SEARCH, { query: 'opencode go step 5', engine: 'bing' });
  assert.equal(req.host, 'www.bing.com');
  assert.match(req.path, /^\/search\?q=opencode/);
  const html = `<html><head><title>Bing</title></head><body><ol id="b_results">
    <li class="b_algo"><h2><a href="https://opencode.ai/pricing">OpenCode Pricing</a></h2>
      <div class="b_caption"><p>Step 5 quota details on OpenCode Go plan.</p></div></li>
  </ol></body></html>`;
  const res = webLookupResult(WEB_SEARCH, { query: 'opencode go step 5', engine: 'bing' }, { ok: true, status: 200, body: html });
  assert.equal(res.ok, true);
  assert.equal(res.engine, 'bing');
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].url, 'https://opencode.ai/pricing');
  assert.match(res.results[0].snippet, /Step 5 quota/);
});

test('web.search automatically falls back from exa to bing when engine is omitted', async () => {
  const registry = createToolRegistry({ allowSideEffects: true });
  const seenHosts = [];
  registerExecutorTools(registry, noopExecutor, {
    webLookupCache: new Map(),
    networkAdapter: {
      request: async (req) => {
        seenHosts.push(req.host);
        if (req.host === 'mcp.exa.ai') {
          return { ok: false, status: 503, body: '' };
        }
        return {
          ok: true,
          status: 200,
          body: `<html><body><li class="b_algo"><h2><a href="https://example.com/step5">Step 5 Docs</a></h2><div class="b_caption"><p>Quota is 500 requests.</p></div></li></body></html>`
        };
      }
    }
  });
  const result = await registry.invoke(WEB_SEARCH, { query: 'opencode go step 5' });
  assert.deepEqual(seenHosts, ['mcp.exa.ai', 'www.bing.com']);
  assert.equal(result.ok, true);
  assert.equal(result.engine, 'bing');
  assert.equal(result.results[0].url, 'https://example.com/step5');
});

test('web.fetch falls back to headless browser rendering on empty SPA HTML', async () => {
  const registry = createToolRegistry({ allowSideEffects: true });
  let fallbackUrl;
  registerExecutorTools(registry, noopExecutor, {
    webLookupCache: new Map(),
    networkAdapter: {
      request: async () => ({
        ok: true,
        status: 200,
        body: '<html><head><title>App</title></head><body><div id="root">Loading...</div></body></html>'
      })
    },
    browserFallback: async ({ url }) => {
      fallbackUrl = url;
      return { title: 'OpenCode Go Pricing', text: 'Step 5 monthly quota is 1000 requests.', truncated: false };
    }
  });
  const result = await registry.invoke(WEB_FETCH, { url: 'https://opencode.ai/go' });
  assert.equal(fallbackUrl, 'https://opencode.ai/go');
  assert.equal(result.ok, true);
  assert.equal(result.title, 'OpenCode Go Pricing');
  assert.match(result.text, /1000 requests/);
});

test('web.fetch browserFallback runs inside the network lease so onLeaseConsumed sees ok=true and caches the rendered page', async () => {
  const registry = createToolRegistry({ allowSideEffects: true });
  const consumedOutcomes = [];
  let fallbackCalls = 0;
  let httpCalls = 0;
  registerExecutorTools(registry, noopExecutor, {
    webLookupCache: new Map(),
    leaseProvider: async () => ({ id: 'lease-spa-1' }),
    onLeaseConsumed: async ({ result }) => {
      consumedOutcomes.push(result?.ok);
    },
    networkAdapter: {
      request: async () => {
        httpCalls += 1;
        return {
          ok: true,
          status: 200,
          body: '<html><head><title>文档中心</title></head><body><app-root></app-root></body></html>'
        };
      }
    },
    browserFallback: async ({ url }) => {
      fallbackCalls += 1;
      return {
        ok: true,
        status: 200,
        url,
        title: '小艺开放平台简介 - 华为HarmonyOS开发者',
        text: '小艺开放平台支持端侧 A2A 与云侧 A2A 模式智能体开发，提供统一意图框架与安全治理能力。'
      };
    }
  });
  const first = await registry.invoke(WEB_FETCH, { url: 'https://developer.huawei.com/consumer/cn/doc/doccenter-celia/platform-concepts-0000002625401382' });
  assert.equal(first.ok, true);
  assert.match(first.title, /小艺开放平台/);
  assert.match(first.text, /A2A/);
  assert.equal(httpCalls, 1);
  assert.equal(fallbackCalls, 1);
  assert.deepEqual(consumedOutcomes, [true]);

  const second = await registry.invoke(WEB_FETCH, { url: 'https://developer.huawei.com/consumer/cn/doc/doccenter-celia/platform-concepts-0000002625401382' });
  assert.equal(second.ok, true);
  assert.equal(httpCalls, 1);
  assert.equal(fallbackCalls, 1);
  assert.deepEqual(consumedOutcomes, [true, true]);
});

test('web.fetch trips per-URL circuit breaker after 2 consecutive failures without blocking other URLs, and records structured telemetry', async () => {
  const invocations = [];
  const registry = createToolRegistry({
    allowSideEffects: true,
    onInvocation: (summary) => invocations.push(summary)
  });
  let networkCalls = 0;
  registerExecutorTools(registry, noopExecutor, {
    webLookupCache: new Map(),
    webFetchFailureThreshold: 2,
    maxWebFetchFailures: 6,
    networkAdapter: {
      request: async (req) => {
        networkCalls += 1;
        if (req.host === 'codingplan.fyi') {
          return {
            ok: false,
            status: null,
            timedOut: true,
            timeoutMs: 12000,
            errorCode: 'EXECUTOR_NETWORK_TIMEOUT',
            body: ''
          };
        }
        return {
          ok: true,
          status: 200,
          body: '<html><head><title>Healthy Docs</title></head><body><main><p>Official pricing details with verified numbers.</p></main></body></html>'
        };
      }
    }
  });

  const urlA = 'https://codingplan.fyi/pricing';
  const urlB = 'https://docs.example.com/pricing';

  const first = await registry.invoke(WEB_FETCH, { url: urlA });
  assert.equal(first.ok, false);
  assert.equal(first.errorCode, 'WEB_REQUEST_TIMEOUT');
  assert.equal(first.timedOut, true);
  assert.equal(first.timeoutMs, 12000);
  assert.equal(first.consecutiveFailures, 1);
  assert.equal(networkCalls, 1);

  const second = await registry.invoke(WEB_FETCH, { url: urlA });
  assert.equal(second.ok, false);
  assert.equal(second.errorCode, 'WEB_REQUEST_TIMEOUT');
  assert.equal(second.timedOut, true);
  assert.equal(second.consecutiveFailures, 2);
  assert.match(second.message, /熔断降级/);
  assert.equal(networkCalls, 2);

  // 3rd call to the same URL must short-circuit without hitting networkAdapter
  const third = await registry.invoke(WEB_FETCH, { url: `${urlA}#section-1` });
  assert.equal(third.ok, false);
  assert.equal(third.errorCode, 'WEB_URL_CIRCUIT_OPEN');
  assert.equal(third.circuitBroken, true);
  assert.equal(third.timedOut, true);
  assert.equal(third.nextAction, 'SWITCH_TO_WEB_SEARCH_OR_ANOTHER_SOURCE');
  assert.equal(networkCalls, 2);

  // Different URL must still succeed normally (no global tool-level false block)
  const other = await registry.invoke(WEB_FETCH, { url: urlB });
  assert.equal(other.ok, true);
  assert.equal(other.title, 'Healthy Docs');
  assert.equal(networkCalls, 3);

  const circuitInvocation = invocations.find((item) => item.errorCode === 'WEB_URL_CIRCUIT_OPEN');
  assert.ok(circuitInvocation);
  assert.equal(circuitInvocation.circuitBroken, true);
  assert.equal(circuitInvocation.timedOut, true);
});

test('web.fetch counts thrown network failures toward per-URL circuit breaker and enforces per-run failure budget', async () => {
  const invocations = [];
  const registry = createToolRegistry({
    allowSideEffects: true,
    onInvocation: (summary) => invocations.push(summary)
  });
  let calls = 0;
  registerExecutorTools(registry, noopExecutor, {
    webLookupCache: new Map(),
    webFetchFailureThreshold: 2,
    maxWebFetchFailures: 3,
    networkAdapter: {
      request: async () => {
        calls += 1;
        const err = new Error('网络请求失败，未取得响应。（ECONNRESET）');
        err.code = 'EXECUTOR_NETWORK_FAILED';
        err.causeCode = 'ECONNRESET';
        err.timeoutMs = 12000;
        throw err;
      }
    }
  });

  await assert.rejects(registry.invoke(WEB_FETCH, { url: 'https://flaky-a.example/page' }), /ECONNRESET/);
  await assert.rejects(registry.invoke(WEB_FETCH, { url: 'https://flaky-a.example/page' }), /ECONNRESET/);
  assert.equal(calls, 2);

  // 3rd attempt on flaky-a is circuit-broken with causeCode preserved
  const brokenA = await registry.invoke(WEB_FETCH, { url: 'https://flaky-a.example/page' });
  assert.equal(brokenA.ok, false);
  assert.equal(brokenA.errorCode, 'WEB_URL_CIRCUIT_OPEN');
  assert.equal(brokenA.causeCode, 'ECONNRESET');
  assert.equal(brokenA.circuitBroken, true);
  assert.equal(calls, 2);

  // 1 more failure on flaky-b exhausts per-run failure budget (3)
  await assert.rejects(registry.invoke(WEB_FETCH, { url: 'https://flaky-b.example/page' }), /ECONNRESET/);
  assert.equal(calls, 3);

  // Next distinct URL hits per-run budget without issuing another network request
  const budgetHit = await registry.invoke(WEB_FETCH, { url: 'https://flaky-c.example/page' });
  assert.equal(budgetHit.ok, false);
  assert.equal(budgetHit.errorCode, 'WEB_LOOKUP_FAILURE_BUDGET_EXCEEDED');
  assert.equal(budgetHit.circuitBroken, true);
  assert.equal(budgetHit.nextAction, 'CONCLUDE_WITH_AVAILABLE_SOURCES');
  assert.equal(calls, 3);

  const thrownSummary = invocations.find((item) => item.errorCode === 'EXECUTOR_NETWORK_FAILED');
  assert.equal(thrownSummary?.causeCode, 'ECONNRESET');
  assert.equal(thrownSummary?.timeoutMs, 12000);
});

test('webLookupRequest respects DDA_WEB_TIMEOUT_MS and network.request enforces per-target circuit breaker and run budget', async () => {
  const prevTimeout = process.env.DDA_WEB_TIMEOUT_MS;
  try {
    delete process.env.DDA_WEB_TIMEOUT_MS;
    assert.equal(webLookupRequest(WEB_FETCH, { url: 'https://example.com/a' })?.timeoutMs, 12000);
    process.env.DDA_WEB_TIMEOUT_MS = '18000';
    assert.equal(webLookupRequest(WEB_FETCH, { url: 'https://example.com/a' })?.timeoutMs, 18000);
    process.env.DDA_WEB_TIMEOUT_MS = '999999';
    assert.equal(webLookupRequest(WEB_FETCH, { url: 'https://example.com/a' })?.timeoutMs, 12000);
  } finally {
    if (prevTimeout === undefined) delete process.env.DDA_WEB_TIMEOUT_MS;
    else process.env.DDA_WEB_TIMEOUT_MS = prevTimeout;
  }

  const registry = createToolRegistry({ allowSideEffects: true });
  let calls = 0;
  registerExecutorTools(registry, noopExecutor, {
    webLookupCache: new Map(),
    webFetchFailureThreshold: 2,
    maxWebFetchFailures: 3,
    networkAdapter: {
      request: async (req) => {
        calls += 1;
        if (req.host === 'healthy.example.com') {
          return {
            ok: true,
            status: 200,
            aborted: false,
            timedOut: false,
            truncated: false,
            body: '{"ok":true}',
            durationMs: 12,
            action: 'network.request'
          };
        }
        return {
          ok: false,
          status: null,
          aborted: false,
          timedOut: true,
          timeoutMs: 12000,
          errorCode: 'EXECUTOR_NETWORK_TIMEOUT',
          causeCode: 'HEADERS_WAIT_TIMEOUT',
          message: '网络请求超时（12000ms），未取得响应。',
          truncated: true,
          body: '',
          durationMs: 12000,
          action: 'network.request'
        };
      }
    }
  });

  const first = await registry.invoke('network.request', { host: 'slow.example.com', path: '/v1/data', method: 'GET' });
  assert.equal(first.ok, false);
  assert.equal(first.consecutiveFailures, 1);
  assert.equal(calls, 1);

  const second = await registry.invoke('network.request', { host: 'slow.example.com', path: '/v1/data', method: 'GET' });
  assert.equal(second.ok, false);
  assert.equal(second.consecutiveFailures, 2);
  assert.match(second.message, /熔断降级/);
  assert.equal(calls, 2);

  // 3rd call to same target short-circuits without hitting networkAdapter
  const third = await registry.invoke('network.request', { host: 'slow.example.com', path: '/v1/data', method: 'GET' });
  assert.equal(third.ok, false);
  assert.equal(third.errorCode, 'WEB_URL_CIRCUIT_OPEN');
  assert.equal(third.causeCode, 'HEADERS_WAIT_TIMEOUT');
  assert.equal(third.circuitBroken, true);
  assert.equal(third.timedOut, true);
  assert.equal(calls, 2);

  // Healthy distinct host still succeeds
  const healthy = await registry.invoke('network.request', { host: 'healthy.example.com', path: '/ok', method: 'GET' });
  assert.equal(healthy.ok, true);
  assert.equal(calls, 3);

  // 1 more failure on another slow host exhausts per-run budget (3)
  const slowB = await registry.invoke('network.request', { host: 'slow-b.example.com', path: '/x', method: 'GET' });
  assert.equal(slowB.ok, false);
  assert.equal(calls, 4);

  const budgetHit = await registry.invoke('network.request', { host: 'slow-c.example.com', path: '/y', method: 'GET' });
  assert.equal(budgetHit.ok, false);
  assert.equal(budgetHit.errorCode, 'WEB_LOOKUP_FAILURE_BUDGET_EXCEEDED');
  assert.equal(budgetHit.circuitBroken, true);
  assert.equal(calls, 4);
});
