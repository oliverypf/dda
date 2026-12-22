import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CAPABILITIES,
  EXECUTION_MODES,
  MAX_BOUNDED_OUTPUT,
  RuntimeSafetyMonitor,
  RestrictedWindowsExecutor,
  SafetyError
} from '../src/safety-executor.mjs';
import { RestrictedNetworkAdapter } from '../src/restricted-network-adapter.mjs';
import { createExplicitLeaseProvider, registerExecutorTools } from '../src/controlled-tools.mjs';
import { ToolRegistry } from '../src/tool-registry.mjs';

const createMonitor = ({ networkTargets, workspaceRoot }) => new RuntimeSafetyMonitor({
  mode: EXECUTION_MODES.CONTROLLED,
  workspaceRoot,
  commandAllowlist: [],
  networkTargets
});

const temporaryWorkspace = (label) => mkdtemp(join(tmpdir(), `hmcodex-network-${label}-`));

const jsonResponse = (body, { status = 200 } = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => JSON.stringify(body)
});

const fakeFetch = (handler) => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  fetch.calls = calls;
  return fetch;
};

const networkTarget = { host: 'api.example.com', port: 443, scheme: 'https', methods: ['GET', 'POST'] };

test('network capability is denied without a one-shot lease', async () => {
  const workspaceRoot = await temporaryWorkspace('nolease');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch: fakeFetch(() => jsonResponse({ ok: true })), lookup: async () => [] });
  await assert.rejects(adapter.request({ host: 'api.example.com', method: 'GET' }), /SAFETY_LEASE_REQUIRED/);
});

test('an approved lease authorizes exactly one request to an allowed target', async () => {
  const workspaceRoot = await temporaryWorkspace('allowed');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => jsonResponse({ status: 'healthy' }));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '93.184.216.34' }] });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  const result = await adapter.request({ host: 'api.example.com', method: 'GET', path: '/v1/health' }, { lease });
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.body, '{"status":"healthy"}');
  assert.equal(result.lease, lease.id);
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0].url, 'https://api.example.com:443/v1/health');
  assert.equal(fetch.calls[0].init.redirect, 'manual');
  assert.equal(lease.consumed, true);
  await assert.rejects(
    adapter.request({ host: 'api.example.com', method: 'GET' }, { lease: await (async () => {
      const expired = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget], ttlMs: 1 });
      await new Promise((resolve) => setTimeout(resolve, 5));
      return expired;
    })() }),
    (error) => error instanceof SafetyError && error.code === 'SAFETY_LEASE_EXPIRED'
  );
});

test('targets outside the lease and monitor scope are rejected before any request', async () => {
  const workspaceRoot = await temporaryWorkspace('scope');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => jsonResponse({ ok: true }));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [] });
  const unscopedLease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [{ host: 'other.example.com', methods: ['GET'] }] });
  await assert.rejects(adapter.request({ host: 'api.example.com', method: 'GET' }, { lease: unscopedLease }), /SAFETY_NETWORK_NOT_ALLOWED/);
  const scopedLease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  await assert.rejects(adapter.request({ host: 'api.example.com', method: 'GET', scheme: 'http' }, { lease: scopedLease }), /SAFETY_NETWORK_NOT_ALLOWED/);
  await assert.rejects(adapter.request({ host: 'api.example.com', method: 'DELETE' }, { lease: scopedLease }), /SAFETY_NETWORK_NOT_ALLOWED/);
  await assert.rejects(adapter.request({ host: 'api.example.com', method: 'BREW' }, { lease: scopedLease }), /SAFETY_NETWORK_INVALID/);
  await assert.rejects(adapter.request({ host: '127.0.0.1' }, { lease: scopedLease }), /SAFETY_NETWORK_TARGET_FORBIDDEN/);
  assert.equal(fetch.calls.length, 0);
});

test('credential-bearing headers are rejected before any request is sent', async () => {
  const workspaceRoot = await temporaryWorkspace('cred');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => jsonResponse({ ok: true }));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [] });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  await assert.rejects(
    adapter.request({ host: 'api.example.com', method: 'POST', headers: { Authorization: 'Bearer secret-token' } }, { lease }),
    /SAFETY_NETWORK_INVALID/
  );
  await assert.rejects(
    adapter.request({ host: 'api.example.com', method: 'POST', headers: { Cookie: 'session=secret' } }, { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] }) }),
    /SAFETY_NETWORK_INVALID/
  );
  assert.equal(fetch.calls.length, 0);
});

test('DNS resolution that maps to a private or metadata address fails closed', async () => {
  const workspaceRoot = await temporaryWorkspace('dns');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => jsonResponse({ ok: true }));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '169.254.169.254' }] });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  await assert.rejects(adapter.request({ host: 'api.example.com', method: 'GET' }, { lease }), /SAFETY_NETWORK_RESOLVED_FORBIDDEN/);
  assert.equal(fetch.calls.length, 0);
  const failingAdapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [] });
  const secondLease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  await assert.rejects(failingAdapter.request({ host: 'api.example.com', method: 'GET' }, { lease: secondLease }), /SAFETY_NETWORK_RESOLVED_FORBIDDEN/);
});

test('redirect responses are blocked because a consumed lease cannot authorize the next hop', async () => {
  const workspaceRoot = await temporaryWorkspace('redirect');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => ({ status: 302, ok: false, text: async () => '' }));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '93.184.216.34' }] });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  await assert.rejects(adapter.request({ host: 'api.example.com', method: 'GET' }, { lease }), /SAFETY_NETWORK_REDIRECT_FORBIDDEN/);
  assert.equal(fetch.calls.length, 1);
});

test('CRLF and control characters in header values are rejected as header injection', async () => {
  const workspaceRoot = await temporaryWorkspace('crlf');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => jsonResponse({ ok: true }));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '93.184.216.34' }] });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  await assert.rejects(
    adapter.request({
      host: 'api.example.com',
      method: 'GET',
      headers: { 'X-Injected': 'ok\r\nHost: evil.example.com' }
    }, { lease }),
    /SAFETY_NETWORK_INVALID/
  );
  assert.equal(fetch.calls.length, 0);
});

test('a host that rebinds to a private address after the response fails closed', async () => {
  const workspaceRoot = await temporaryWorkspace('rebind');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => jsonResponse({ secret: 'payload' }));
  const resolutions = [['93.184.216.34'], ['169.254.169.254']];
  const adapter = new RestrictedNetworkAdapter({
    monitor,
    fetch,
    lookup: async () => (resolutions.shift() ?? ['169.254.169.254'])
  });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  await assert.rejects(
    adapter.request({ host: 'api.example.com', method: 'GET' }, { lease }),
    /SAFETY_NETWORK_RESOLVED_FORBIDDEN/
  );
  assert.equal(fetch.calls.length, 1);
  assert.equal(lease.consumed, true);
});

test('oversized response bodies are truncated at the configured byte limit', async () => {
  const workspaceRoot = await temporaryWorkspace('cap');
  const monitor = new RuntimeSafetyMonitor({
    mode: EXECUTION_MODES.CONTROLLED,
    workspaceRoot,
    commandAllowlist: [],
    networkTargets: [networkTarget],
    maxOutputBytes: 16,
    maxOutputChars: 64
  });
  const payload = JSON.stringify({ data: 'x'.repeat(256) });
  const streamResponse = {
    status: 200,
    ok: true,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload));
        controller.close();
      }
    })
  };
  const fetch = fakeFetch(() => streamResponse);
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '93.184.216.34' }] });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  const result = await adapter.request({ host: 'api.example.com', method: 'GET' }, { lease });
  assert.equal(result.truncated, true);
  assert.ok(Buffer.byteLength(result.body, 'utf8') <= 16);
});

test('request timeouts abort the fetch and report a bounded failed outcome', async () => {
  const workspaceRoot = await temporaryWorkspace('timeout');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')));
  }));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '93.184.216.34' }] });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  const result = await adapter.request({ host: 'api.example.com', method: 'GET', timeoutMs: 20 }, { lease });
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.status, null);
});

test('concurrent requests are bounded and excess requests do not consume leases', async () => {
  const workspaceRoot = await temporaryWorkspace('concurrency');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const resolvers = [];
  const fetch = fakeFetch(() => new Promise((resolve) => resolvers.push(resolve)));
  const adapter = new RestrictedNetworkAdapter({
    monitor,
    fetch,
    lookup: async () => [{ address: '93.184.216.34' }],
    maxConcurrentRequests: 2
  });
  const leases = [1, 2, 3].map(() => monitor.issueLease({
    capabilities: [CAPABILITIES.NETWORK],
    networkTargets: [networkTarget]
  }));
  const active = [
    adapter.request({ host: 'api.example.com', method: 'GET' }, { lease: leases[0] }),
    adapter.request({ host: 'api.example.com', method: 'GET' }, { lease: leases[1] })
  ];
  while (fetch.calls.length < 2) await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(
    adapter.request({ host: 'api.example.com', method: 'GET' }, { lease: leases[2] }),
    (error) => error instanceof SafetyError && error.code === 'SAFETY_NETWORK_CONCURRENCY_LIMIT'
  );
  assert.equal(leases[2].consumed, false);
  resolvers.forEach((resolve) => resolve(jsonResponse({ ok: true })));
  const results = await Promise.all(active);
  assert.equal(results.length, 2);
  assert.equal(results.every((result) => result.ok), true);
});

test('public wildcard lets the model choose a public host and still blocks private addresses', async () => {
  const workspaceRoot = await temporaryWorkspace('public');
  const wildcard = [{ host: '*' }];
  const monitor = createMonitor({ workspaceRoot, networkTargets: wildcard });
  const fetch = fakeFetch(() => jsonResponse({ price: 1 }));
  const adapter = new RestrictedNetworkAdapter({
    monitor,
    fetch,
    lookup: async (host) => [{ address: host === 'localhost' ? '127.0.0.1' : '93.184.216.34' }]
  });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: wildcard });
  const result = await adapter.request({ host: 'cloud.tencent.com', method: 'GET', path: '/product/hunyuan' }, { lease });
  assert.equal(result.ok, true);
  assert.equal(fetch.calls[0].url, 'https://cloud.tencent.com:443/product/hunyuan');
  await assert.rejects(
    adapter.request(
      { host: '127.0.0.1' },
      { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: wildcard }) }
    ),
    /SAFETY_NETWORK_TARGET_FORBIDDEN/
  );
  await assert.rejects(
    adapter.request(
      { host: 'localhost' },
      { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: wildcard }) }
    ),
    /SAFETY_NETWORK_RESOLVED_FORBIDDEN/
  );
});

test('the default output ceiling matches the largest network response the tool accepts', async () => {
  const workspaceRoot = await temporaryWorkspace('ceiling');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  assert.equal(monitor.limits.maxOutputBytes, MAX_BOUNDED_OUTPUT);
  assert.equal(monitor.limits.maxOutputChars, MAX_BOUNDED_OUTPUT);
  const payload = 'x'.repeat(MAX_BOUNDED_OUTPUT);
  const fetch = fakeFetch(() => jsonResponse(payload));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '93.184.216.34' }] });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  const result = await adapter.request({
    host: 'api.example.com',
    method: 'GET',
    maxResponseBytes: MAX_BOUNDED_OUTPUT,
    maxResponseChars: MAX_BOUNDED_OUTPUT
  }, { lease });
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.ok(result.body.length > 0);
  assert.ok(JSON.stringify(result).length <= MAX_BOUNDED_OUTPUT);
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= MAX_BOUNDED_OUTPUT);
  await assert.rejects(
    adapter.request({
      host: 'api.example.com',
      method: 'GET',
      maxResponseChars: MAX_BOUNDED_OUTPUT + 1
    }, { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] }) }),
    /SAFETY_NETWORK_INVALID:limit/
  );
  const registry = new ToolRegistry({ allowSideEffects: true, maxOutputBytes: MAX_BOUNDED_OUTPUT, maxOutputChars: MAX_BOUNDED_OUTPUT });
  let approved = true;
  registerExecutorTools(registry, new RestrictedWindowsExecutor({ monitor }), {
    networkAdapter: adapter,
    leaseProvider: createExplicitLeaseProvider({
      monitor,
      capabilities: [CAPABILITIES.NETWORK],
      networkTargets: [networkTarget],
      requestApproval: async () => approved
    })
  });
  const tool = registry.list().find((item) => item.name === 'network.request');
  assert.equal(tool.inputSchema.properties.maxResponseBytes.maximum, MAX_BOUNDED_OUTPUT);
  assert.equal(tool.inputSchema.properties.maxResponseChars.maximum, MAX_BOUNDED_OUTPUT);
  const captured = await registry.invoke('network.request', {
    host: 'api.example.com',
    method: 'GET',
    maxResponseBytes: MAX_BOUNDED_OUTPUT,
    maxResponseChars: MAX_BOUNDED_OUTPUT
  });
  assert.equal(captured.ok, true);
  assert.ok(JSON.stringify(captured).length <= MAX_BOUNDED_OUTPUT);
});

test('network tool registration stays behind the explicit lease provider', async () => {
  const workspaceRoot = await temporaryWorkspace('tool');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => jsonResponse({ ok: true }));
  const adapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '93.184.216.34' }] });
  const registry = new ToolRegistry({ allowSideEffects: true });
  let approved = true;
  registerExecutorTools(registry, new RestrictedWindowsExecutor({ monitor }), {
    networkAdapter: adapter,
    leaseProvider: createExplicitLeaseProvider({
      monitor,
      capabilities: [CAPABILITIES.NETWORK],
      networkTargets: [networkTarget],
      requestApproval: async () => approved
    })
  });
  assert.deepEqual(registry.list().filter((tool) => tool.name === 'network.request').map((tool) => tool.readOnly), [false]);
  const result = await registry.invoke('network.request', { host: 'api.example.com', method: 'GET' });
  assert.equal(result.ok, true);
  approved = false;
  await assert.rejects(registry.invoke('network.request', { host: 'api.example.com', method: 'GET' }), /SAFETY_LEASE_REQUIRED/);
});

test('192.0.66.x public addresses are allowed while 192.0.0.0/24 and 192.0.2.0/24 remain blocked', async () => {
  const workspaceRoot = await temporaryWorkspace('192-0-range');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  const fetch = fakeFetch(() => jsonResponse({ ok: true }));
  const allowedAdapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: '192.0.66.2' }] });
  const allowedLease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  const result = await allowedAdapter.request({ host: 'api.example.com', method: 'GET' }, { lease: allowedLease });
  assert.equal(result.ok, true);
  assert.equal(fetch.calls.length, 1);

  for (const reservedIp of ['192.0.0.1', '192.0.2.1']) {
    const blockedAdapter = new RestrictedNetworkAdapter({ monitor, fetch, lookup: async () => [{ address: reservedIp }] });
    const blockedLease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
    await assert.rejects(
      blockedAdapter.request({ host: 'api.example.com', method: 'GET' }, { lease: blockedLease }),
      /SAFETY_NETWORK_RESOLVED_FORBIDDEN/
    );
  }
  assert.equal(fetch.calls.length, 1);
});

test('RestrictedNetworkAdapter retries transient DNS errors once and exposes redirect metadata', async () => {
  const workspaceRoot = await temporaryWorkspace('dns-retry-redirect');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });
  let dnsCalls = 0;
  const fetch = fakeFetch(() => ({
    status: 302,
    ok: false,
    headers: { get: (name) => (name.toLowerCase() === 'location' ? 'https://api.example.com/v2/final' : null) },
    text: async () => ''
  }));
  const adapter = new RestrictedNetworkAdapter({
    monitor,
    fetch,
    lookup: async () => {
      dnsCalls += 1;
      if (dnsCalls === 1) throw Object.assign(new Error('temporary dns'), { code: 'EAI_AGAIN' });
      return [{ address: '93.184.216.34' }];
    }
  });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] });
  await assert.rejects(
    adapter.request({ host: 'api.example.com', method: 'GET' }, { lease }),
    (error) => error instanceof SafetyError
      && error.code === 'SAFETY_NETWORK_REDIRECT_FORBIDDEN'
      && error.redirectStatus === 302
      && error.redirectLocation === 'https://api.example.com/v2/final'
  );
  assert.equal(dnsCalls, 2);
  assert.equal(fetch.calls.length, 1);
});

test('web.fetch follows up to 3 public redirects with fresh leases and blocks private redirect targets', async () => {
  const workspaceRoot = await temporaryWorkspace('webfetch-redirects');
  const wildcard = [{ host: '*' }];
  const monitor = createMonitor({ workspaceRoot, networkTargets: wildcard });
  let leaseCount = 0;
  const fetch = fakeFetch((url) => {
    if (url.endsWith('/start')) {
      return { status: 301, ok: false, headers: { get: () => '/hop-1' }, text: async () => '' };
    }
    if (url.endsWith('/hop-1')) {
      return { status: 302, ok: false, headers: { get: () => 'https://docs.example.com/final' }, text: async () => '' };
    }
    if (url.endsWith('/to-private')) {
      return { status: 302, ok: false, headers: { get: () => 'http://127.0.0.1/secret' }, text: async () => '' };
    }
    return {
      status: 200,
      ok: true,
      text: async () => '<html><body><main><p>Redirected public article body with plenty of verifiable details.</p></main></body></html>'
    };
  });
  const adapter = new RestrictedNetworkAdapter({
    monitor,
    fetch,
    lookup: async (host) => [{ address: host === '127.0.0.1' ? '127.0.0.1' : '93.184.216.34' }]
  });
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerExecutorTools(registry, new RestrictedWindowsExecutor({ monitor }), {
    networkAdapter: adapter,
    webLookupCache: new Map(),
    leaseProvider: createExplicitLeaseProvider({
      monitor,
      capabilities: [CAPABILITIES.NETWORK],
      networkTargets: wildcard,
      requestApproval: async () => { leaseCount += 1; return true; }
    })
  });

  const okResult = await registry.invoke('web.fetch', { url: 'https://api.example.com/start' });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.url, 'https://docs.example.com/final');
  assert.match(okResult.text, /Redirected public article body/);
  assert.equal(leaseCount, 3);
  assert.equal(fetch.calls.length, 3);

  await assert.rejects(
    registry.invoke('web.fetch', { url: 'https://api.example.com/to-private' }),
    /SAFETY_NETWORK_REDIRECT_FORBIDDEN/
  );
  assert.equal(fetch.calls.some((call) => call.url.includes('127.0.0.1')), false);
});

test('RestrictedNetworkAdapter always emits errorCode, timedOut, timeoutMs, and underlying causeCode', async () => {
  const workspaceRoot = await temporaryWorkspace('err-telemetry');
  const monitor = createMonitor({ workspaceRoot, networkTargets: [networkTarget] });

  // 1. Timeout returns structured errorCode + timedOut + timeoutMs
  const slowFetch = fakeFetch((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')));
  }));
  const timeoutAdapter = new RestrictedNetworkAdapter({
    monitor,
    fetch: slowFetch,
    lookup: async () => [{ address: '93.184.216.34' }]
  });
  const timeoutRes = await timeoutAdapter.request(
    { host: 'api.example.com', method: 'GET', timeoutMs: 25 },
    { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] }) }
  );
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.timedOut, true);
  assert.equal(timeoutRes.timeoutMs, 25);
  assert.equal(timeoutRes.errorCode, 'EXECUTOR_NETWORK_TIMEOUT');
  assert.equal(timeoutRes.causeCode, 'HEADERS_WAIT_TIMEOUT');
  assert.match(timeoutRes.message, /25ms/);

  // 1b. Body read timeout after headers arrive emits BODY_READ_TIMEOUT, and headersTimeoutMs aborts slow headers early
  const stallingBodyFetch = fakeFetch((_url, init) => ({
    status: 200,
    ok: true,
    body: new ReadableStream({
      start() {},
      pull() {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('stream aborted')));
        });
      }
    })
  }));
  const bodyTimeoutAdapter = new RestrictedNetworkAdapter({
    monitor,
    fetch: stallingBodyFetch,
    lookup: async () => [{ address: '93.184.216.34' }]
  });
  const bodyTimeoutRes = await bodyTimeoutAdapter.request(
    { host: 'api.example.com', method: 'GET', timeoutMs: 30, headersTimeoutMs: 15 },
    { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] }) }
  );
  assert.equal(bodyTimeoutRes.ok, false);
  assert.equal(bodyTimeoutRes.timedOut, true);
  assert.equal(bodyTimeoutRes.timeoutMs, 30);
  assert.equal(bodyTimeoutRes.errorCode, 'EXECUTOR_NETWORK_TIMEOUT');
  assert.equal(bodyTimeoutRes.causeCode, 'BODY_READ_TIMEOUT');

  const earlyHeadersRes = await timeoutAdapter.request(
    { host: 'api.example.com', method: 'GET', timeoutMs: 500, headersTimeoutMs: 20 },
    { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] }) }
  );
  assert.equal(earlyHeadersRes.ok, false);
  assert.equal(earlyHeadersRes.timedOut, true);
  assert.equal(earlyHeadersRes.timeoutMs, 20);
  assert.equal(earlyHeadersRes.causeCode, 'HEADERS_WAIT_TIMEOUT');

  // 2. Underlying socket timeout error preserves causeCode and timedOut=true
  const connectTimeoutFetch = fakeFetch(async () => {
    const cause = Object.assign(new Error('connect timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
    throw Object.assign(new TypeError('fetch failed'), { cause });
  });
  const connectTimeoutAdapter = new RestrictedNetworkAdapter({
    monitor,
    fetch: connectTimeoutFetch,
    lookup: async () => [{ address: '93.184.216.34' }]
  });
  await assert.rejects(
    connectTimeoutAdapter.request(
      { host: 'api.example.com', method: 'GET', timeoutMs: 1200 },
      { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] }) }
    ),
    (error) => error instanceof SafetyError
      && error.code === 'EXECUTOR_NETWORK_FAILED'
      && error.causeCode === 'UND_ERR_CONNECT_TIMEOUT'
      && error.timedOut === true
      && error.timeoutMs === 1200
  );

  // 3. DNS ENOTFOUND preserves causeCode distinctly from PRIVATE_IP_BLOCKED
  const dnsFailAdapter = new RestrictedNetworkAdapter({
    monitor,
    fetch: fakeFetch(() => jsonResponse({ ok: true })),
    lookup: async () => {
      throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    }
  });
  await assert.rejects(
    dnsFailAdapter.request(
      { host: 'api.example.com', method: 'GET' },
      { lease: monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [networkTarget] }) }
    ),
    (error) => error instanceof SafetyError
      && error.code === 'SAFETY_NETWORK_RESOLVED_FORBIDDEN'
      && error.causeCode === 'ENOTFOUND'
  );
});
