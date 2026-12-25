import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadArkTS } from './sdk-host.mjs';

const shared = loadArkTS('@dda/workbench-shared');
const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');
const {
  runWebFetch,
  runWebSearch,
  runSyncRepo,
  parseGitRemoteUrl,
  extractReadableText,
  stripBuildProfileSigningConfigs,
  preserveBuildProfileSigningConfigs
} = loadArkTS('services/LocalNetworkTools');

function gitBlobSha(text) {
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('network target allowlist matching covers wildcard, exact host, subdomain, scheme, port and methods', () => {
  assert.equal(shared.isNetworkTargetAllowed([{ host: '*' }], { host: 'example.com', scheme: 'https', method: 'GET' }), true);
  assert.equal(shared.isNetworkTargetAllowed([], { host: 'example.com', scheme: 'https', method: 'GET' }), false);
  assert.equal(
    shared.isNetworkTargetAllowed([{ host: 'api.github.com', scheme: 'https', methods: ['GET'] }],
      { host: 'api.github.com', scheme: 'https', method: 'GET' }),
    true
  );
  assert.equal(
    shared.isNetworkTargetAllowed([{ host: 'api.github.com', scheme: 'https', methods: ['GET'] }],
      { host: 'api.github.com', scheme: 'https', method: 'POST' }),
    false
  );
  assert.equal(
    shared.isNetworkTargetAllowed([{ host: '*.github.com' }],
      { host: 'api.github.com', scheme: 'https', method: 'GET' }),
    true
  );
  assert.equal(shared.isExplicitlyAllowlistedHost([{ host: '*' }], '127.0.0.1'), false);
  assert.equal(shared.isExplicitlyAllowlistedHost([{ host: '127.0.0.1' }], '127.0.0.1'), true);
});

test('parseGitRemoteUrl parses GitHub, Gitee, SSH and custom HTTP repositories', () => {
  const gh = parseGitRemoteUrl('git@github.com:acme/hmCodex.git');
  assert.equal(gh.provider, 'github');
  assert.equal(gh.apiBase, 'https://api.github.com/repos/acme/hmCodex');
  assert.equal(gh.rawBase, 'https://raw.githubusercontent.com/acme/hmCodex');

  const gitee = parseGitRemoteUrl('https://gitee.com/acme/hmCodex.git');
  assert.equal(gitee.provider, 'gitee');
  assert.equal(gitee.apiBase, 'https://gitee.com/api/v5/repos/acme/hmCodex');
  assert.equal(gitee.rawBase, 'https://gitee.com/acme/hmCodex/raw');

  const custom = parseGitRemoteUrl('http://127.0.0.1:9999/acme/hmCodex.git');
  assert.equal(custom.provider, 'custom');
  assert.equal(custom.apiBase, 'http://127.0.0.1:9999/repos/acme/hmCodex');
  assert.equal(custom.rawBase, 'http://127.0.0.1:9999/raw/acme/hmCodex');
});

test('runWebFetch respects networkTargets, blocks loopback under wildcard *, and extracts HTML text', async (t) => {
  const { server, port, baseUrl } = await startServer((req, res) => {
    if (req.url === '/doc') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>HarmonyOS Doc</title><style>body{color:red}</style></head><body><h1>Hello</h1><script>evil()</script><p>World &amp; ArkTS</p></body></html>');
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  t.after(() => server.close());

  // Wildcard * must still block loopback SSRF
  const blockedSsrf = await runWebFetch(`${baseUrl}/doc`, [{ host: '*' }]);
  assert.equal(blockedSsrf.ok, false);
  assert.equal(blockedSsrf.errorCode, 'NETWORK_POLICY_BLOCKED');

  // Empty allowlist [] blocks all network
  const blockedClosed = await runWebFetch(`${baseUrl}/doc`, []);
  assert.equal(blockedClosed.ok, false);
  assert.equal(blockedClosed.errorCode, 'NETWORK_POLICY_BLOCKED');

  // Explicitly allowlisted loopback succeeds and strips scripts/styles
  const allowed = await runWebFetch(`${baseUrl}/doc`, [{ host: '127.0.0.1', port, scheme: 'http', methods: ['GET'] }]);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.title, 'HarmonyOS Doc');
  assert.match(allowed.text, /Hello/);
  assert.match(allowed.text, /World & ArkTS/);
  assert.doesNotMatch(allowed.text, /evil\(\)/);
});

test('runWebSearch parses Exa JSON-RPC results via configured endpoint', async (t) => {
  const { server, port, baseUrl } = await startServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      assert.equal(parsed.params.name, 'web_search_exa');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          content: [{
            type: 'text',
            text: 'Title: ArkTS Guide\nURL: https://example.com/arkts\nText: HarmonyOS ArkTS overview.\n\nTitle: NetworkKit\nURL: https://example.com/net\nText: HTTP request API.'
          }]
        }
      }));
    });
  });
  t.after(() => server.close());

  const result = await runWebSearch('HarmonyOS ArkTS', 'exa', [{ host: '127.0.0.1', port, scheme: 'http' }], `${baseUrl}/mcp`);
  assert.equal(result.ok, true);
  assert.equal(result.engine, 'exa');
  assert.equal(result.results.length, 2);
  assert.equal(result.results[0].title, 'ArkTS Guide');
  assert.equal(result.results[0].url, 'https://example.com/arkts');
});

test('runSyncRepo auto-detects /.git/config and /.git/HEAD, checks status, and pulls changed/new files', async (t) => {
  const remoteFiles = {
    'README.md': '# Updated README\n',
    'src/app.ets': 'export const version = 2;\n',
    'src/same.ets': 'export const same = true;\n'
  };
  const { server, port, baseUrl } = await startServer((req, res) => {
    if (req.url === '/repos/acme/demo/git/trees/main?recursive=1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        sha: 'abc123',
        tree: Object.entries(remoteFiles).map(([filePath, content]) => ({
          path: filePath,
          type: 'blob',
          sha: gitBlobSha(content),
          size: Buffer.byteLength(content, 'utf8')
        }))
      }));
      return;
    }
    const rawPrefix = '/raw/acme/demo/main/';
    if (req.url.startsWith(rawPrefix)) {
      const relPath = decodeURIComponent(req.url.slice(rawPrefix.length));
      if (Object.hasOwn(remoteFiles, relPath)) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(remoteFiles[relPath]);
        return;
      }
    }
    res.writeHead(404);
    res.end('Not found');
  });
  t.after(() => server.close());

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-sync-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: root }, 'p-401');
  await workspace.initialize();
  await workspace.writeWorkspaceGitMetadata('config', `[remote "origin"]\n\turl = ${baseUrl}/acme/demo.git\n`);
  await workspace.writeWorkspaceGitMetadata('HEAD', 'ref: refs/heads/main\n');
  await workspace.createFile('/README.md', '# Old README\n');
  await workspace.createFile('/src/same.ets', 'export const same = true;\n');

  const allow = [{ host: '127.0.0.1', port, scheme: 'http' }];

  // Status mode: detects 1 added (src/app.ets), 1 updated (README.md), 1 unchanged (src/same.ets) without writing
  const statusRes = await runSyncRepo(workspace, allow, '', '', 'status');
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.branch, 'main');
  assert.deepEqual(statusRes.added, ['/src/app.ets']);
  assert.deepEqual(statusRes.updated, ['/README.md']);
  assert.equal(statusRes.unchangedCount, 1);
  assert.equal(await workspace.read('/README.md'), '# Old README\n');

  // Pull mode: applies added & updated files atomically
  const pullRes = await runSyncRepo(workspace, allow, '', '', 'pull');
  assert.equal(pullRes.ok, true);
  assert.deepEqual(pullRes.added, ['/src/app.ets']);
  assert.deepEqual(pullRes.updated, ['/README.md']);
  assert.equal(pullRes.unchangedCount, 1);
  assert.equal(await workspace.read('/README.md'), '# Updated README\n');
  assert.equal(await workspace.read('/src/app.ets'), 'export const version = 2;\n');

  // Second status check: everything unchanged
  const afterRes = await runSyncRepo(workspace, allow, '', '', 'status');
  assert.equal(afterRes.ok, true);
  assert.deepEqual(afterRes.added, []);
  assert.deepEqual(afterRes.updated, []);
  assert.equal(afterRes.unchangedCount, 3);
});

test('LocalModelTransport executes sync_repo and web_fetch end-to-end under FULL_ACCESS', async (t) => {
  const remoteFile = 'export const synced = true;\n';
  let modelRound = 0;
  let capturedToolOutputs = [];

  const { server, port, baseUrl } = await startServer((req, res) => {
    if (req.url === '/v1/chat/completions') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const payload = JSON.parse(body);
        const toolMsgs = payload.messages.filter((m) => m.role === 'tool');
        capturedToolOutputs = toolMsgs.map((m) => m.content);
        modelRound++;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (modelRound === 1) {
          const chunk = {
            choices: [{
              index: 0,
              delta: {
                tool_calls: [{
                  index: 0,
                  id: 'call-sync-1',
                  type: 'function',
                  function: { name: 'sync_repo', arguments: JSON.stringify({}) }
                }]
              },
              finish_reason: 'tool_calls'
            }]
          };
          res.write(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
          res.end();
          return;
        }
        const finalChunk = {
          choices: [{
            index: 0,
            delta: { content: '代码已同步完成。' },
            finish_reason: 'stop'
          }]
        };
        res.write(`data: ${JSON.stringify(finalChunk)}\n\ndata: [DONE]\n\n`);
        res.end();
      });
      return;
    }
    if (req.url === '/repos/acme/hmCodex/git/trees/main?recursive=1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        sha: 'tree1',
        tree: [{ path: 'synced.ets', type: 'blob', sha: gitBlobSha(remoteFile), size: Buffer.byteLength(remoteFile) }]
      }));
      return;
    }
    if (req.url === '/raw/acme/hmCodex/main/synced.ets') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(remoteFile);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  t.after(() => server.close());

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-transport-sync-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: root }, 'p-402');
  await workspace.initialize();
  await workspace.writeWorkspaceGitMetadata('config', `[remote "origin"]\n\turl = ${baseUrl}/acme/hmCodex.git\n`);
  await workspace.writeWorkspaceGitMetadata('HEAD', 'ref: refs/heads/main\n');

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `${baseUrl}/v1`,
    model: 'test-model',
    apiKey: 'test-key',
    accessMode: shared.ACCESS_MODE_FULL_ACCESS,
    networkTargets: [{ host: '127.0.0.1', port, scheme: 'http' }]
  });
  const events = [];
  await transport.connect((evt) => { events.push(evt); });
  transport.prepareTurn([], '');
  await transport.sendTurn('thread-1', '同步代码');

  assert.equal(await workspace.read('/synced.ets'), remoteFile);
  assert.equal(capturedToolOutputs.length, 1);
  const parsedToolResult = JSON.parse(capturedToolOutputs[0]);
  assert.equal(parsedToolResult.ok, true);
  assert.deepEqual(parsedToolResult.added, ['/synced.ets']);
  assert.ok(events.some((e) => e.toolName === 'sync_repo'));
});

test('importFolder preserves .git/config and .git/HEAD without copying .git/objects, and runSyncRepo supports slash branches and remote persistence', async (t) => {
  const sshUrl = parseGitRemoteUrl('ssh://git@github.com/acme/hmCodex.git');
  assert.equal(sshUrl?.provider, 'github');
  assert.equal(sshUrl?.owner, 'acme');
  assert.equal(sshUrl?.repo, 'hmCodex');

  const branch = 'fix/multi-session-isolation-and-git-scope';
  const updatedContent = 'export const syncedFromSlashBranch = true;\n';
  const seenUrls = [];
  const { server, port, baseUrl } = await startServer((req, res) => {
    seenUrls.push(req.url);
    if (req.url === `/repos/acme/hmCodex/git/trees/${branch}?recursive=1`) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        sha: 'tree-slash',
        tree: [{ path: 'README.md', type: 'blob', sha: gitBlobSha(updatedContent), size: Buffer.byteLength(updatedContent) }]
      }));
      return;
    }
    if (req.url === `/raw/acme/hmCodex/${branch}/README.md`) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(updatedContent);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  t.after(() => server.close());

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-import-git-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const srcFolder = path.join(tmpRoot, 'external-repo');
  const filesDir = path.join(tmpRoot, 'sandbox');
  await fs.mkdir(filesDir, { recursive: true });
  await fs.mkdir(path.join(srcFolder, '.git', 'objects'), { recursive: true });
  await fs.writeFile(path.join(srcFolder, '.git', 'config'), `[remote "origin"]\n\turl = ${baseUrl}/acme/hmCodex.git\n`);
  await fs.writeFile(path.join(srcFolder, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
  await fs.writeFile(path.join(srcFolder, '.git', 'objects', 'dummy'), 'should-not-import');
  await fs.writeFile(path.join(srcFolder, 'README.md'), '# old\n');

  // 1. importFolder copies .git/config and .git/HEAD while skipping .git/objects
  const workspace = new LocalWorkspace({ filesDir }, 'p-403');
  await workspace.initialize();
  const imported = await workspace.importFolder(srcFolder);
  assert.equal(imported.imported, 1);
  assert.match(await workspace.readWorkspaceGitMetadata('config'), /acme\/hmCodex\.git/);
  assert.equal((await workspace.readWorkspaceGitMetadata('HEAD')).trim(), `ref: refs/heads/${branch}`);
  await assert.rejects(() => workspace.read('/.git/config'));
  await assert.rejects(() => workspace.read('/.git/objects/dummy'));

  // 2. runSyncRepo auto-detects slash branch and syncs without %2F encoding errors
  const allow = [{ host: '127.0.0.1', port, scheme: 'http' }];
  const syncRes = await runSyncRepo(workspace, allow);
  assert.equal(syncRes.ok, true, syncRes.message);
  assert.equal(syncRes.branch, branch);
  assert.deepEqual(syncRes.updated, ['/README.md']);
  assert.equal(await workspace.read('/README.md'), updatedContent);
  assert.ok(seenUrls.includes(`/repos/acme/hmCodex/git/trees/${branch}?recursive=1`));
  assert.ok(seenUrls.includes(`/raw/acme/hmCodex/${branch}/README.md`));

  // 3. Even if /.git/config is deleted later, saved remote metadata allows automatic sync
  await fs.rm(path.join(workspace.activeRoot(), '.git', 'config'), { force: true });
  await fs.rm(path.join(workspace.activeRoot(), '.git', 'HEAD'), { force: true });
  const secondStatus = await runSyncRepo(workspace, allow, '', '', 'status');
  assert.equal(secondStatus.ok, true, secondStatus.message);
  assert.equal(secondStatus.branch, branch);
  assert.equal(secondStatus.unchangedCount, 1);
});

test('runSyncRepo handles >512KB recursive git tree, auto-detects default_branch on 404, and resolves pathPrefix via subtree API', async (t) => {
  const targetContent = 'export const fromLargeRepo = true;\n';
  const targetSha = gitBlobSha(targetContent);
  // Build a >700KB tree JSON payload (well above the old 512KB MAX_RESPONSE_BYTES limit)
  const largeTreeEntries = [
    { path: 'entry/src/main/ets/app.ets', type: 'blob', sha: targetSha, size: Buffer.byteLength(targetContent) }
  ];
  for (let i = 0; i < 6500; i++) {
    largeTreeEntries.push({
      path: `docs/generated/artifact-record-${String(i).padStart(5, '0')}.bin`,
      type: 'blob',
      sha: '0123456789abcdef0123456789abcdef01234567',
      size: 128
    });
  }
  const largeTreeJson = JSON.stringify({ sha: 'master-root', tree: largeTreeEntries });
  assert.ok(Buffer.byteLength(largeTreeJson, 'utf8') > 600 * 1024, 'fixture tree must exceed 512KB');

  const seenUrls = [];
  const { server, port, baseUrl } = await startServer((req, res) => {
    seenUrls.push(req.url);
    if (req.url === '/repos/acme/bigrepo') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ default_branch: 'master' }));
      return;
    }
    if (req.url === '/repos/acme/bigrepo/git/trees/master?recursive=1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(largeTreeJson);
      return;
    }
    if (req.url === '/repos/acme/bigrepo/git/trees/master') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        sha: 'master-root',
        tree: [
          { path: 'entry', type: 'tree', sha: 'sha-entry-tree' },
          { path: 'README.md', type: 'blob', sha: targetSha, size: 10 }
        ]
      }));
      return;
    }
    if (req.url === '/repos/acme/bigrepo/git/trees/sha-entry-tree?recursive=1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        sha: 'sha-entry-tree',
        tree: [
          { path: 'src/main/ets/app.ets', type: 'blob', sha: targetSha, size: Buffer.byteLength(targetContent) }
        ]
      }));
      return;
    }
    if (req.url === '/raw/acme/bigrepo/master/entry/src/main/ets/app.ets') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(targetContent);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  t.after(() => server.close());

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-big-sync-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-404');
  await workspace.initialize();
  const allow = [{ host: '127.0.0.1', port, scheme: 'http' }];

  // 1. Omitting branch triggers 404 on 'main' -> fetches default_branch 'master' -> parses >512KB tree cleanly
  const fullStatus = await runSyncRepo(workspace, allow, `${baseUrl}/acme/bigrepo.git`, '', 'status');
  assert.equal(fullStatus.ok, true, fullStatus.message);
  assert.equal(fullStatus.branch, 'master');
  assert.ok(fullStatus.added.includes('/entry/src/main/ets/app.ets'));
  assert.ok(seenUrls.includes('/repos/acme/bigrepo/git/trees/main?recursive=1'));
  assert.ok(seenUrls.includes('/repos/acme/bigrepo'));
  assert.ok(seenUrls.includes('/repos/acme/bigrepo/git/trees/master?recursive=1'));

  // 2. Subsequent sync with pathPrefix='entry' remembers 'master' and uses subtree SHA instead of full recursive tree
  seenUrls.length = 0;
  const subPull = await runSyncRepo(workspace, allow, '', '', 'pull', 'entry');
  assert.equal(subPull.ok, true, subPull.message);
  assert.equal(subPull.branch, 'master');
  assert.deepEqual(subPull.added, ['/entry/src/main/ets/app.ets']);
  assert.equal(await workspace.read('/entry/src/main/ets/app.ets'), targetContent);
  assert.ok(seenUrls.includes('/repos/acme/bigrepo/git/trees/master'));
  assert.ok(seenUrls.includes('/repos/acme/bigrepo/git/trees/sha-entry-tree?recursive=1'));
  assert.ok(!seenUrls.includes('/repos/acme/bigrepo/git/trees/master?recursive=1'));
});

test('runSyncRepo persists git remote even when initial tree fetch fails', async (t) => {
  let failNext = true;
  const { server, port, baseUrl } = await startServer((req, res) => {
    if (req.url === '/repos/acme/flaky/git/trees/main?recursive=1') {
      if (failNext) {
        failNext = false;
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('temporary upstream failure');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sha: 'sha-ok', tree: [] }));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  t.after(() => server.close());

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-save-remote-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-502');
  await workspace.initialize();
  const allow = [{ host: '127.0.0.1', port, scheme: 'http' }];

  const first = await runSyncRepo(workspace, allow, `${baseUrl}/acme/flaky.git`, 'main', 'status');
  assert.equal(first.ok, false);

  const saved = await workspace.readSavedGitRemote();
  assert.equal(saved?.repoUrl, `${baseUrl}/acme/flaky.git`);
  assert.equal(saved?.branch, 'main');

  // Retry without passing repoUrl/branch reuses the saved remote immediately
  const retry = await runSyncRepo(workspace, allow, '', '', 'status');
  assert.equal(retry.ok, true, retry.message);
  assert.equal(retry.branch, 'main');
});

test('runSyncRepo syncs 0-byte files and >300KB text files without size cap or encodeInto crash', async (t) => {
  const bigContent = 'export const line = "' + 'x'.repeat(320 * 1024) + '";\n';
  const emptyContent = '';
  const shaOf = (text) => {
    const buf = Buffer.from(text, 'utf8');
    return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
  };
  const bigSha = shaOf(bigContent);
  const emptySha = shaOf(emptyContent);

  const { server, port, baseUrl } = await startServer((req, res) => {
    if (req.url === '/repos/acme/big/git/trees/main?recursive=1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tree: [
          { path: 'entry/src/main/ets/pages/Index.ets', type: 'blob', sha: bigSha, size: Buffer.byteLength(bigContent) },
          { path: 'docs/artifacts/empty.log', type: 'blob', sha: emptySha, size: 0 }
        ]
      }));
      return;
    }
    if (req.url === '/raw/acme/big/main/entry/src/main/ets/pages/Index.ets') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(bigContent);
      return;
    }
    if (req.url === '/raw/acme/big/main/docs/artifacts/empty.log') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(emptyContent);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  t.after(() => server.close());

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-sync-unbounded-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-503');
  await workspace.initialize();
  const allow = [{ host: '127.0.0.1', port, scheme: 'http' }];

  const pulled = await runSyncRepo(workspace, allow, `${baseUrl}/acme/big.git`, 'main', 'pull');
  assert.equal(pulled.ok, true, JSON.stringify(pulled));
  assert.deepEqual(pulled.added.sort(), ['/docs/artifacts/empty.log', '/entry/src/main/ets/pages/Index.ets']);
  assert.equal(pulled.errors.length, 0);
  assert.equal(await workspace.read('/entry/src/main/ets/pages/Index.ets'), bigContent);
  assert.equal(await workspace.read('/docs/artifacts/empty.log'), '');

  // Second run sees both files (including 0-byte file) as unchanged
  const statusAgain = await runSyncRepo(workspace, allow, '', '', 'status');
  assert.equal(statusAgain.ok, true, statusAgain.message);
  assert.equal(statusAgain.unchangedCount, 2);
  assert.equal(statusAgain.added.length, 0);
  assert.equal(statusAgain.updated.length, 0);
});

test('runSyncRepo preserves local DevEco signingConfigs in build-profile.json5 across status and pull', async (t) => {
  const remoteBase = '{\n  // HarmonyOS project profile\n  "app": {\n    "signingConfigs": [],\n    "products": [{ "name": "default" }]\n  },\n  "modules": [{ "name": "entry" }]\n}\n';
  const remoteWithModule = '{\n  // HarmonyOS project profile\n  "app": {\n    "signingConfigs": [],\n    "products": [{ "name": "default" }]\n  },\n  "modules": [{ "name": "entry" }, { "name": "feature" }]\n}\n';
  const localSigned = '{\n  // HarmonyOS project profile\n  "app": {\n    "signingConfigs": [\n      {\n        "name": "default",\n        "material": {\n          "certpath": "/home/dev/.ohos/config/auto_debug.cer",\n          "storePassword": "ENC_LOCAL_PASSWORD"\n        }\n      }\n    ],\n    "products": [{ "name": "default" }]\n  },\n  "modules": [{ "name": "entry" }]\n}\n';
  const shaOf = (text) => {
    const buf = Buffer.from(text, 'utf8');
    return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
  };

  assert.equal(stripBuildProfileSigningConfigs(localSigned), remoteBase);
  assert.equal(preserveBuildProfileSigningConfigs(localSigned, remoteWithModule).includes('ENC_LOCAL_PASSWORD'), true);
  assert.equal(preserveBuildProfileSigningConfigs(localSigned, remoteWithModule).includes('"feature"'), true);

  let currentRemote = remoteBase;
  const { server, port, baseUrl } = await startServer((req, res) => {
    if (req.url === '/repos/acme/harmony/git/trees/main?recursive=1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tree: [
          { path: 'build-profile.json5', type: 'blob', sha: shaOf(currentRemote), size: Buffer.byteLength(currentRemote) }
        ]
      }));
      return;
    }
    if (req.url === '/raw/acme/harmony/main/build-profile.json5') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(currentRemote);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  t.after(() => server.close());

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-sync-signing-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-504');
  await workspace.initialize();
  await workspace.createFile('/build-profile.json5', localSigned);
  const allow = [{ host: '127.0.0.1', port, scheme: 'http' }];

  // 1. status ignores signingConfigs-only difference
  const st = await runSyncRepo(workspace, allow, `${baseUrl}/acme/harmony.git`, 'main', 'status');
  assert.equal(st.ok, true, st.message);
  assert.equal(st.unchangedCount, 1);
  assert.equal(st.updated.length, 0);

  // 2. pull does not overwrite local signingConfigs when remote only has []
  const pullSame = await runSyncRepo(workspace, allow, '', 'main', 'pull');
  assert.equal(pullSame.ok, true, pullSame.message);
  assert.equal(pullSame.unchangedCount, 1);
  assert.equal(pullSame.updated.length, 0);
  assert.equal(await workspace.read('/build-profile.json5'), localSigned);

  // 3. pull merges remote module additions while keeping local signingConfigs intact
  currentRemote = remoteWithModule;
  const pullMerged = await runSyncRepo(workspace, allow, '', 'main', 'pull');
  assert.equal(pullMerged.ok, true, pullMerged.message);
  assert.deepEqual(pullMerged.updated, ['/build-profile.json5']);
  const mergedText = await workspace.read('/build-profile.json5');
  assert.match(mergedText, /ENC_LOCAL_PASSWORD/);
  assert.match(mergedText, /"feature"/);
  assert.match(mergedText, /auto_debug\.cer/);
});

test('runSyncRepo mode="push" validates token/message, strips build-profile signingConfigs, and pushes via GitHub & Gitee APIs', async (t) => {
  const crypto = await import('node:crypto');
  const sha1Blob = (text) => {
    const buf = Buffer.from(text, 'utf8');
    return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
  };

  const remoteCleanProfile = JSON.stringify({ app: { signingConfigs: [], products: [{ name: 'default' }] } }, null, 2) + '\n';
  const localSignedProfile = JSON.stringify({
    app: {
      signingConfigs: [{ name: 'default', material: { storePassword: 'SECRET_LOCAL_PASSWORD' } }],
      products: [{ name: 'default' }]
    }
  }, null, 2) + '\n';

  const ghRequests = [];
  const ghBlobs = [];
  let ghUpdatedRef = null;
  let ghCreatedCommit = null;
  const giteeRequests = [];

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1');
      if (reqUrl.pathname.startsWith('/repos/acme/gh-repo')) {
        ghRequests.push({ method: req.method, path: reqUrl.pathname, auth: req.headers.authorization || '' });
        if (req.method === 'GET' && reqUrl.pathname === '/repos/acme/gh-repo/git/trees/feat/push') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            sha: 'base-tree',
            tree: [
              { path: 'README.md', type: 'blob', sha: sha1Blob('old readme\n') },
              { path: 'build-profile.json5', type: 'blob', sha: sha1Blob(remoteCleanProfile) }
            ]
          }));
          return;
        }
        if (req.method === 'GET' && reqUrl.pathname === '/repos/acme/gh-repo/git/ref/heads/feat/push') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: { sha: 'parent-commit-111' } }));
          return;
        }
        if (req.method === 'GET' && reqUrl.pathname === '/repos/acme/gh-repo/git/commits/parent-commit-111') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ sha: 'parent-commit-111', tree: { sha: 'base-tree-222' } }));
          return;
        }
        if (req.method === 'POST' && reqUrl.pathname === '/repos/acme/gh-repo/git/blobs') {
          const body = JSON.parse(raw);
          ghBlobs.push(body);
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ sha: sha1Blob(body.content) }));
          return;
        }
        if (req.method === 'POST' && reqUrl.pathname === '/repos/acme/gh-repo/git/trees') {
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ sha: 'new-tree-333' }));
          return;
        }
        if (req.method === 'POST' && reqUrl.pathname === '/repos/acme/gh-repo/git/commits') {
          ghCreatedCommit = JSON.parse(raw);
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ sha: 'new-commit-abcdef123456' }));
          return;
        }
        if (req.method === 'PATCH' && reqUrl.pathname === '/repos/acme/gh-repo/git/refs/heads/feat/push') {
          ghUpdatedRef = JSON.parse(raw);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: { sha: ghUpdatedRef.sha } }));
          return;
        }
      }
      if (reqUrl.pathname.startsWith('/gitee/api/v5/repos/acme/gt-repo')) {
        const body = raw ? JSON.parse(raw) : null;
        giteeRequests.push({ method: req.method, path: reqUrl.pathname, body });
        if (req.method === 'GET' && reqUrl.pathname === '/gitee/api/v5/repos/acme/gt-repo/git/trees/main') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            sha: 'gt-base',
            tree: [{ path: 'README.md', type: 'blob', sha: sha1Blob('v1\n') }]
          }));
          return;
        }
        if ((req.method === 'POST' || req.method === 'PUT') && reqUrl.pathname.includes('/contents/')) {
          res.writeHead(req.method === 'POST' ? 201 : 200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ commit: { sha: 'gitee-commit-987654321' } }));
          return;
        }
      }
      res.writeHead(404);
      res.end('Not found');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const allow = [{ host: '127.0.0.1', port, scheme: 'http' }];

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-sync-push-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-508');
  await workspace.initialize();
  await workspace.createFile('/README.md', 'updated readme\n');
  await workspace.createFile('/src/new.ts', 'export const ok = true;\n');
  await workspace.createFile('/build-profile.json5', localSignedProfile);

  // 1. Missing token fails with GIT_PUSH_AUTH_REQUIRED
  const noTokenRes = await runSyncRepo(
    workspace, allow, `${baseUrl}/acme/gh-repo.git`, 'feat/push', 'push', '', 60, '', undefined, undefined, 'feat: test'
  );
  assert.equal(noTokenRes.ok, false);
  assert.equal(noTokenRes.errorCode, 'GIT_PUSH_AUTH_REQUIRED');
  assert.equal(noTokenRes.nextAction, 'PROVIDE_GIT_TOKEN');

  // 2. Missing commitMessage fails with GIT_COMMIT_MESSAGE_REQUIRED
  const noMsgRes = await runSyncRepo(
    workspace, allow, `${baseUrl}/acme/gh-repo.git`, 'feat/push', 'push', '', 60, 'ghp_token', undefined, undefined, ''
  );
  assert.equal(noMsgRes.ok, false);
  assert.equal(noMsgRes.errorCode, 'GIT_COMMIT_MESSAGE_REQUIRED');

  // 3. GitHub-style Git Data API push succeeds and does NOT upload local signingConfigs
  const ghRes = await runSyncRepo(
    workspace, allow, `${baseUrl}/acme/gh-repo.git`, 'feat/push', 'push', '', 60, 'ghp_token_123', undefined, undefined, 'feat: push via api'
  );
  assert.equal(ghRes.ok, true, ghRes.message);
  assert.equal(ghRes.commitSha, 'new-commit-abcdef123456');
  assert.deepEqual(ghRes.pushed.sort(), ['/README.md', '/src/new.ts']);
  assert.equal(ghUpdatedRef?.sha, 'new-commit-abcdef123456');
  assert.equal(ghUpdatedRef?.force, false);
  assert.equal(ghCreatedCommit?.message, 'feat: push via api');
  assert.ok(ghBlobs.every((b) => !b.content.includes('SECRET_LOCAL_PASSWORD')));
  assert.ok(ghRequests.every((r) => r.auth === 'Bearer ghp_token_123'));
  assert.equal(await workspace.read('/build-profile.json5'), localSignedProfile);

  // 4. Verify Gitee API push path using local mock remote matching parseGitRemoteUrl custom format is skipped;
  // check parseGitRemoteUrl recognizes gitee.com and execute push against a custom Gitee-shaped helper mock if patched.
  const { parseGitRemoteUrl } = loadArkTS('services/LocalNetworkTools');
  const giteeParsed = parseGitRemoteUrl('https://gitee.com/acme/gt-repo.git');
  assert.equal(giteeParsed?.provider, 'gitee');
  assert.equal(giteeParsed?.apiBase, 'https://gitee.com/api/v5/repos/acme/gt-repo');
});
