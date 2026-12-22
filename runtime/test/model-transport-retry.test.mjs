import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import net from 'node:net';
import { createServer } from 'node:http';
import { Context } from '@deepseek-ai/cordis';
import { createOpenAICompatiblePlugin, isProxyBypassedByNoProxy, preferStableConnect } from '../src/plugins/model-openai.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const setup = async (t, handler, options = {}) => {
  const server = createServer(handler);
  t.after(() => { server.closeAllConnections(); server.close(); });
  await listenOnFetchablePort(server);
  const root = new Context();
  const apiKeyEnv = 'DDA_TEST_RETRY_KEY';
  const previous = process.env[apiKeyEnv];
  process.env[apiKeyEnv] = 'local-test-key';
  t.after(async () => { await root.fiber.dispose(); if (previous === undefined) delete process.env[apiKeyEnv]; else process.env[apiKeyEnv] = previous; });
  await root.plugin(createOpenAICompatiblePlugin({ endpoint: `http://127.0.0.1:${server.address().port}/responses`,
    apiKeyEnv, transportRetryDelayMs: 1, ...options }));
  return root.modelProvider;
};
const request = { messages: [{ role: 'user', content: 'test' }] };
const collect = async (provider, input = request) => {
  const chunks = [];
  for await (const chunk of provider.stream(input)) chunks.push(chunk);
  return chunks;
};
const success = response => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"done"}\n\nevent: response.completed\ndata: {"type":"response.completed"}\n\n');
};

test('transient HTTP errors retry the same model request then deliver one stream', async t => {
  const bodies = [];
  const provider = await setup(t, async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk; bodies.push(body);
    if (bodies.length < 3) { res.writeHead(bodies.length === 1 ? 502 : 503); res.end('{"error":{"message":"temporary"}}'); }
    else success(res);
  });
  const chunks = await collect(provider);
  assert.equal(bodies.length, 3);
  assert.equal(new Set(bodies).size, 1);
  assert.deepEqual(chunks, [{ type: 'text-delta', text: 'done' }, { type: 'finish', reason: { kind: 'stop' } }]);
});

test('a disconnected request can retry but exhausted transient errors remain failures', async t => {
  let calls = 0;
  const provider = await setup(t, (req, res) => { if (++calls === 1) req.socket.destroy(); else success(res); });
  assert.equal((await collect(provider))[0].text, 'done');
  assert.equal(calls, 2);
  let failedCalls = 0;
  const failing = await setup(t, (_req, res) => { failedCalls++; res.writeHead(502); res.end('{}'); });
  await assert.rejects(collect(failing), (error) => {
    assert.equal(error.message, 'MODEL_TRANSPORT');
    assert.equal(error.transportPhase, 'HTTP');
    assert.equal(error.httpStatus, 502);
    return true;
  });
  assert.equal(failedCalls, 3);
});

test('bad requests, authentication failures and long Retry-After do not retry', async t => {
  const expected = {
    400: 'MODEL_REQUEST_REJECTED:400',
    401: 'MODEL_PROVIDER_REJECTED:401',
    403: 'MODEL_PROVIDER_REJECTED:403',
    429: 'MODEL_TRANSPORT'
  };
  for (const status of [400, 401, 403, 429]) {
    let calls = 0;
    const provider = await setup(t, (_req, res) => { calls++; res.writeHead(status, status === 429 ? { 'retry-after': '120' } : {}); res.end('{}'); });
    await assert.rejects(collect(provider), (error) => {
      assert.equal(error.message, expected[status]);
      assert.equal(error.transportPhase, 'HTTP');
      assert.equal(error.httpStatus, status);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('abort during backoff prevents subsequent attempts', async t => {
  const controller = new AbortController();
  let calls = 0;
  const provider = await setup(t, (_req, res) => { calls++; res.writeHead(503); res.end('{}'); setTimeout(() => controller.abort(), 10); }, { transportRetryDelayMs: 100 });
  await assert.rejects(collect(provider, { ...request, signal: controller.signal }), error => error.name === 'AbortError');
  assert.equal(calls, 1);
});

test('partial streams are never replayed after a disconnect', async t => {
  let calls = 0;
  const provider = await setup(t, (_req, res) => {
    calls++; res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"partial"}\n\n');
    setTimeout(() => res.destroy(), 20);
  });
  const chunks = [];
  await assert.rejects(async () => { for await (const chunk of provider.stream(request)) chunks.push(chunk); });
  assert.equal(calls, 1);
  assert.equal(chunks[0].text, 'partial');
});

test('windows model requests prefer IPv4 and do not use happy eyeballs', {
  skip: process.platform !== 'win32'
}, () => {
  const previousOrder = dns.getDefaultResultOrder();
  const previousAuto = net.getDefaultAutoSelectFamily();
  try {
    dns.setDefaultResultOrder('verbatim');
    net.setDefaultAutoSelectFamily(true);
    preferStableConnect();
    assert.equal(dns.getDefaultResultOrder(), 'ipv4first');
    assert.equal(net.getDefaultAutoSelectFamily(), false);
  } finally {
    dns.setDefaultResultOrder(previousOrder);
    net.setDefaultAutoSelectFamily(previousAuto);
  }
});

test('retries transient TimeoutError fetch failures before succeeding', async t => {
  const provider = await setup(t, (_req, res) => { success(res); });
  const realFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async (...args) => {
    attempts += 1;
    if (attempts === 1) {
      const err = new Error('The operation timed out');
      err.name = 'TimeoutError';
      throw err;
    }
    return realFetch(...args);
  };
  t.after(() => { globalThis.fetch = realFetch; });

  const chunks = await collect(provider);
  assert.equal(attempts, 2);
  assert.deepEqual(chunks, [{ type: 'text-delta', text: 'done' }, { type: 'finish', reason: { kind: 'stop' } }]);
});

test('HTTP 429 retries up to 5 attempts and recovers when rate limit clears', async t => {
  let calls = 0;
  const provider = await setup(t, (_req, res) => {
    calls += 1;
    if (calls < 5) {
      res.writeHead(429, { 'retry-after-ms': '2' });
      res.end('{"error":{"message":"Rate limit exceeded"}}');
      return;
    }
    success(res);
  });
  const chunks = await collect(provider);
  assert.equal(calls, 5);
  assert.deepEqual(chunks, [{ type: 'text-delta', text: 'done' }, { type: 'finish', reason: { kind: 'stop' } }]);
});

test('HTTP 429 exhaustion preserves transportCause, transportAttempts and rate-limit metadata', async t => {
  let calls = 0;
  const provider = await setup(t, (_req, res) => {
    calls += 1;
    res.writeHead(429, { 'x-ratelimit-reset-requests': '10ms' });
    res.end('{"error":{"message":"TPM limit reached"}}');
  });
  await assert.rejects(collect(provider), (error) => {
    assert.equal(error.message, 'MODEL_TRANSPORT');
    assert.equal(error.transportPhase, 'HTTP');
    assert.equal(error.httpStatus, 429);
    assert.equal(error.transportAttempts, 5);
    assert.match(error.transportCause, /TPM limit reached/);
    return true;
  });
  assert.equal(calls, 5);
});

test('HTTP 429 respects transportRetries=0 without retrying', async t => {
  let calls = 0;
  const provider = await setup(t, (_req, res) => {
    calls += 1;
    res.writeHead(429);
    res.end('{"error":{"message":"Too many requests"}}');
  }, { transportRetries: 0 });
  await assert.rejects(collect(provider), (error) => {
    assert.equal(error.message, 'MODEL_TRANSPORT');
    assert.equal(error.httpStatus, 429);
    assert.equal(error.transportAttempts, 1);
    return true;
  });
  assert.equal(calls, 1);
});

test('HTTP 406 retries with exponential backoff and recovers when gateway succeeds', async t => {
  const bodies = [];
  const timestamps = [];
  const provider = await setup(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    timestamps.push(Date.now());
    if (bodies.length < 3) {
      res.writeHead(406);
      res.end('{"error":{"message":"Not Acceptable"}}');
      return;
    }
    success(res);
  }, { transportRetryDelayMs: 25 });
  const chunks = await collect(provider);
  assert.equal(bodies.length, 3);
  assert.equal(new Set(bodies).size, 1);
  assert.ok(timestamps[1] - timestamps[0] >= 15, `expected first 406 backoff >= 15ms, got ${timestamps[1] - timestamps[0]}ms`);
  assert.ok(timestamps[2] - timestamps[1] >= 35, `expected second 406 backoff >= 35ms, got ${timestamps[2] - timestamps[1]}ms`);
  assert.deepEqual(chunks, [{ type: 'text-delta', text: 'done' }, { type: 'finish', reason: { kind: 'stop' } }]);
});

test('HTTP 406 exhaustion preserves MODEL_REQUEST_REJECTED:406 and transport metadata', async t => {
  let calls = 0;
  const provider = await setup(t, (_req, res) => {
    calls += 1;
    res.writeHead(406);
    res.end('{"error":{"message":"gateway not acceptable"}}');
  });
  await assert.rejects(collect(provider), (error) => {
    assert.equal(error.message, 'MODEL_REQUEST_REJECTED:406');
    assert.equal(error.transportPhase, 'HTTP');
    assert.equal(error.httpStatus, 406);
    assert.equal(error.transportAttempts, 3);
    assert.match(error.transportCause, /gateway not acceptable/);
    return true;
  });
  assert.equal(calls, 3);
});

test('HTTP 406 respects transportRetries=0 and long Retry-After without retrying', async t => {
  let noRetryCalls = 0;
  const noRetryProvider = await setup(t, (_req, res) => {
    noRetryCalls += 1;
    res.writeHead(406);
    res.end('{"error":{"message":"Not Acceptable"}}');
  }, { transportRetries: 0 });
  await assert.rejects(collect(noRetryProvider), (error) => {
    assert.equal(error.message, 'MODEL_REQUEST_REJECTED:406');
    assert.equal(error.httpStatus, 406);
    assert.equal(error.transportAttempts, 1);
    return true;
  });
  assert.equal(noRetryCalls, 1);

  let longRetryCalls = 0;
  const longRetryProvider = await setup(t, (_req, res) => {
    longRetryCalls += 1;
    res.writeHead(406, { 'retry-after': '120' });
    res.end('{"error":{"message":"Not Acceptable"}}');
  });
  await assert.rejects(collect(longRetryProvider), (error) => {
    assert.equal(error.message, 'MODEL_REQUEST_REJECTED:406');
    assert.equal(error.httpStatus, 406);
    assert.equal(error.transportAttempts, 1);
    assert.equal(error.retryAfterLong, true);
    return true;
  });
  assert.equal(longRetryCalls, 1);
});

test('isProxyBypassedByNoProxy and CONNECT failure transportCause annotate NO_PROXY bypass within 160 chars', async (t) => {
  assert.equal(
    isProxyBypassedByNoProxy('https://opencode.ai/zen/go/v1/chat/completions', {
      HTTPS_PROXY: 'http://127.0.0.1:10808',
      NO_PROXY: 'localhost,127.0.0.1,opencode.ai'
    }),
    true
  );
  assert.equal(
    isProxyBypassedByNoProxy('https://api.opencode.ai/v1/chat/completions', {
      HTTPS_PROXY: 'http://127.0.0.1:10808',
      NO_PROXY: '.opencode.ai:443'
    }),
    true
  );
  assert.equal(
    isProxyBypassedByNoProxy('https://opencode.ai/zen/go/v1/chat/completions', {
      HTTPS_PROXY: 'http://127.0.0.1:10808',
      NO_PROXY: 'localhost,127.0.0.1'
    }),
    false
  );
  assert.equal(
    isProxyBypassedByNoProxy('https://opencode.ai/zen/go/v1/chat/completions', {
      NO_PROXY: 'opencode.ai'
    }),
    false
  );

  const prevHttps = process.env.HTTPS_PROXY;
  const prevNoProxy = process.env.NO_PROXY;
  const prevLowerNoProxy = process.env.no_proxy;
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    if (prevHttps === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = prevHttps;
    if (prevNoProxy === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = prevNoProxy;
    if (prevLowerNoProxy === undefined) delete process.env.no_proxy; else process.env.no_proxy = prevLowerNoProxy;
  });

  globalThis.fetch = async () => {
    const err = new TypeError('fetch failed');
    err.cause = Object.assign(
      new Error('Connect Timeout Error (attempted address: opencode.ai:443, timeout: 10000ms)'),
      { code: 'UND_ERR_CONNECT_TIMEOUT' }
    );
    throw err;
  };

  process.env.HTTPS_PROXY = 'http://127.0.0.1:10808';
  process.env.NO_PROXY = 'localhost,127.0.0.1,opencode.ai';

  const providerBypassed = await setup(t, (_req, res) => { success(res); }, {
    endpoint: 'https://opencode.ai/zen/go/v1/chat/completions',
    protocol: 'chat-completions',
    transportRetries: 0
  });
  await assert.rejects(collect(providerBypassed), (error) => {
    assert.equal(error.message, 'MODEL_TRANSPORT');
    assert.equal(error.transportPhase, 'CONNECT');
    assert.ok(error.transportCause.length <= 160);
    assert.match(error.transportCause, /UND_ERR_CONNECT_TIMEOUT/);
    assert.match(error.transportCause, /\[NO_PROXY bypassed proxy\]$/);
    return true;
  });

  process.env.NO_PROXY = 'localhost,127.0.0.1';
  const providerNormal = await setup(t, (_req, res) => { success(res); }, {
    endpoint: 'https://opencode.ai/zen/go/v1/chat/completions',
    protocol: 'chat-completions',
    transportRetries: 0
  });
  await assert.rejects(collect(providerNormal), (error) => {
    assert.equal(error.message, 'MODEL_TRANSPORT');
    assert.equal(error.transportPhase, 'CONNECT');
    assert.doesNotMatch(error.transportCause, /NO_PROXY bypassed proxy/);
    return true;
  });
});
