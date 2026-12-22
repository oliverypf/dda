import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolRegistry } from '../src/tool-registry.mjs';
import { registerExecutorTools } from '../src/controlled-tools.mjs';
import { loadMcpConfig } from '../src/mcp-host.mjs';
import { registerPlaywrightTools } from '../src/playwright-host.mjs';
import { applyTextPatch, textDigest, unifiedTextDiff } from '../src/text-patch.mjs';

test('text patch is exact, digest guarded, and produces a unified diff', () => {
  const before = 'one\ntwo\n';
  const after = applyTextPatch(before, [{ oldText: 'two', newText: 'three' }], textDigest(before));
  assert.equal(after, 'one\nthree\n');
  assert.match(unifiedTextDiff(before, after, 'README.md'), /--- a\/README\.md/);
  assert.throws(() => applyTextPatch(before, [{ oldText: 'two', newText: 'three' }], 'sha256:stale'), /PATCH_STALE_DIGEST/);
});

test('text patch reports structured line numbers and CRLF hints on PATCH_MATCH_COUNT', () => {
  const repeated = 'header\n- note\nmiddle\n- note\n';
  assert.throws(
    () => applyTextPatch(repeated, [{ oldText: '- note', newText: '- updated' }]),
    (err) => {
      assert.equal(err.code, 'PATCH_MATCH_COUNT');
      assert.match(err.message, /expected 1, found 2 \(lines 2, 4\)/u);
      assert.deepEqual(err.details, {
        replacementIndex: 0,
        matchCount: 2,
        expectedCount: 1,
        matchLines: [2, 4]
      });
      return true;
    }
  );
  const crlf = 'line1\r\nline2\r\n';
  // Unambiguous LF patch against a uniform CRLF file aligns deterministically and preserves CRLF.
  assert.equal(applyTextPatch(crlf, [{ oldText: 'line1\nline2', newText: 'line1\nline3' }]), 'line1\r\nline3\r\n');
  // Strict mode (normalizeLineEndings: false) or mixed-EOL files still report structured CRLF vs LF mismatch.
  assert.throws(
    () => applyTextPatch(crlf, [{ oldText: 'line1\nline2', newText: 'line1\nline3' }], undefined, { normalizeLineEndings: false }),
    (err) => {
      assert.equal(err.code, 'PATCH_MATCH_COUNT');
      assert.match(err.message, /CRLF vs LF/u);
      assert.equal(err.details.matchCount, 0);
      assert.equal(err.details.lineEndingMismatch, true);
      return true;
    }
  );
  const mixedEol = 'line1\r\nline2\nline3\r\n';
  assert.throws(
    () => applyTextPatch(mixedEol, [{ oldText: 'line1\nline2', newText: 'line1\nlineX' }]),
    (err) => {
      assert.equal(err.code, 'PATCH_MATCH_COUNT');
      assert.match(err.message, /CRLF vs LF/u);
      assert.equal(err.details.matchCount, 0);
      assert.equal(err.details.lineEndingMismatch, true);
      return true;
    }
  );
});

test('file.patch and file.diff stay behind the existing executor lease path', async () => {
  let content = 'alpha\nbeta\n';
  const workspace = { read: async (path) => ({ path, content, digest: textDigest(content) }) };
  const executor = {
    shell: async () => ({}), test: async () => ({}),
    writeFile: async ({ path, content: next }, { lease }) => {
      content = next;
      return { ok: true, action: 'write_file', path, bytesWritten: Buffer.byteLength(next), contentDigest: textDigest(next), lease: lease?.id ?? null };
    }
  };
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerExecutorTools(registry, executor, { workspace, leaseProvider: async () => ({ id: 'lease-1' }) });
  const diff = await registry.invoke('file.diff', { path: 'README.md', baseContent: 'alpha\ngamma\n' });
  assert.equal(diff.changed, true);
  const patched = await registry.invoke('file.patch', {
    path: 'README.md', expectedDigest: textDigest(content),
    replacements: [{ oldText: 'beta', newText: 'gamma' }]
  });
  assert.equal(patched.action, 'patch_file');
  assert.equal(content, 'alpha\ngamma\n');
});

test('MCP config is static and rejects credentials or arbitrary server shapes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hmcodex-mcp-config-'));
  const path = join(directory, 'mcp.json');
  await writeFile(path, JSON.stringify({ servers: [{ id: 'docs', transport: 'http', url: 'https://docs.example.test/mcp', readOnlyTools: ['search'] }] }));
  const config = await loadMcpConfig(path);
  assert.equal(config.servers[0].id, 'docs');
  await writeFile(path, JSON.stringify({ servers: [{ id: 'bad', transport: 'stdio', command: 'node', env: { API_KEY: 'secret' } }] }));
  await assert.rejects(loadMcpConfig(path), /MCP_CONFIG_INVALID/);
  await writeFile(path, JSON.stringify({ servers: [{ id: 'private', transport: 'http', url: 'http://127.0.0.1:8080/mcp' }] }));
  await assert.rejects(loadMcpConfig(path), /MCP_CONFIG_INVALID/);
});

test('browser.open uses the isolated worker interface and host allowlist', async () => {
  const calls = [];
  const worker = { open: async (input) => { calls.push(input); return { ok: true, url: input.url, text: 'docs' }; } };
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerPlaywrightTools(registry, worker, {
    leaseProvider: async () => ({ id: 'network-lease' }),
    runId: 'run-1', targets: [{ host: 'docs.example.test', scheme: 'https', methods: ['GET'] }]
  });
  const result = await registry.invoke('browser.open', { url: 'https://docs.example.test/start' });
  assert.equal(result.text, 'docs');
  assert.equal(calls[0].runId, 'run-1');
  // Host allowlist refusals keep their structured domain code (playwright-host.mjs)
  // instead of collapsing to the generic TOOL_HANDLER_FAILED.
  await assert.rejects(registry.invoke('browser.open', { url: 'https://other.example.test/' }), /BROWSER_TARGET_FORBIDDEN/);
  const open = new ToolRegistry({ allowSideEffects: true });
  const publicCalls = [];
  registerPlaywrightTools(open, {
    open: async (input) => { publicCalls.push(input); return { ok: true, url: input.url, text: 'page' }; }
  }, {
    leaseProvider: async () => ({ id: 'network-lease' }),
    runId: 'run-2',
    targets: [{ host: '*' }]
  });
  assert.equal((await open.invoke('browser.open', { url: 'https://cloud.tencent.com/product/hunyuan' })).text, 'page');
  assert.equal(publicCalls[0].url, 'https://cloud.tencent.com/product/hunyuan');
  await assert.rejects(open.invoke('browser.open', { url: 'http://127.0.0.1/' }), /BROWSER_TARGET_FORBIDDEN/);
  await assert.rejects(open.invoke('browser.open', { url: 'http://localhost/' }), /BROWSER_TARGET_FORBIDDEN/);
  const missing = new ToolRegistry({ allowSideEffects: true });
  registerPlaywrightTools(missing, {
    open: async () => {
      throw new Error("browserType.launch: Executable doesn't exist at C:\\\\ms-playwright\\\\chrome-headless-shell.exe\nPlease run the following command to download new browsers:\n    npx playwright install");
    }
  }, {
    leaseProvider: async () => ({ id: 'network-lease' }),
    runId: 'run-3',
    targets: [{ host: '*' }]
  });
  await assert.rejects(
    missing.invoke('browser.open', { url: 'https://cloud.tencent.com/document/product/1729/97731' }),
    (error) => {
      assert.equal(error.code, 'BROWSER_NOT_INSTALLED');
      assert.match(error.message, /npx playwright install chromium/);
      return true;
    }
  );
});
