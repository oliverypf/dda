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
