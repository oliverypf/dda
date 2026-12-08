import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createExecBridgeServer, writeDiscoveryFile } from '../../../gateway/local-exec-bridge.mjs';
import { loadArkTS } from './sdk-host.mjs';

const shared = loadArkTS('@dda/workbench-shared');
const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');
const { discoverExecBridge, probeExecBridge, runBridgeCommand, validateExecBridgeUrl } = loadArkTS('services/LocalExecBridge');

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('validateExecBridgeUrl accepts http/https URLs and rejects invalid schemes', () => {
  assert.equal(validateExecBridgeUrl(''), '');
  assert.equal(validateExecBridgeUrl('http://127.0.0.1:18765/'), 'http://127.0.0.1:18765');
  assert.throws(() => validateExecBridgeUrl('ftp://127.0.0.1:18765'), /http/);
  assert.throws(() => validateExecBridgeUrl('http://user:pass@127.0.0.1:18765'), /用户名或密码/);
});

test('local-exec-bridge enforces Bearer auth, passes health probe, and executes real node command', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-bridge-root-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));

  const token = 'secret-bridge-token-123';
  const bridge = createExecBridgeServer({ root: tmpRoot, token });
  const { baseUrl } = await listenServer(bridge);
  t.after(() => bridge.close());

  // 1. Missing or wrong token fails probe / exec
  const missingTokenProbe = await probeExecBridge(baseUrl, '');
  assert.equal(missingTokenProbe.ok, false);
  assert.match(missingTokenProbe.message, /鉴权|Token/);

  const wrongTokenProbe = await probeExecBridge(baseUrl, 'wrong-token');
  assert.equal(wrongTokenProbe.ok, false);
  assert.match(wrongTokenProbe.message, /401/);

  const wrongTokenExec = await runBridgeCommand(baseUrl, 'wrong-token', process.execPath, ['--version'], tmpRoot);
  assert.equal(wrongTokenExec.exitCode, 1);
  assert.match(wrongTokenExec.stderr, /401/);

  // 2. Valid token passes probe and executes real node --version
  const okProbe = await probeExecBridge(baseUrl, token);
  assert.equal(okProbe.ok, true, okProbe.message);
  assert.equal(okProbe.nodeVersion, process.version);

  const verRes = await runBridgeCommand(baseUrl, token, process.execPath, ['--version'], tmpRoot);
  assert.equal(verRes.exitCode, 0);
  assert.equal(verRes.stdout.trim(), process.version);
});

test('LocalModelTransport routes external commands like node to Local Exec Bridge when configured', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-bridge-e2e-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));

  const token = 'e2e-token-456';
  const bridge = createExecBridgeServer({ root: tmpRoot, token });
  const { baseUrl: bridgeUrl } = await listenServer(bridge);
  t.after(() => bridge.close());

  let modelRound = 0;
  let capturedToolOutputs = [];
  let capturedSystemPrompt = '';
  const modelServer = http.createServer((req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      const sysMsg = payload.messages.find((m) => m.role === 'system');
      if (sysMsg) { capturedSystemPrompt = sysMsg.content; }
      capturedToolOutputs = payload.messages.filter((m) => m.role === 'tool').map((m) => m.content);
      modelRound++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (modelRound === 1) {
        const chunk = {
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call-node-1',
                type: 'function',
                function: {
                  name: 'run_command',
                  arguments: JSON.stringify({ command: process.execPath, args: ['--version'] })
                }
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
          delta: { content: 'Node 版本检查完成。' },
          finish_reason: 'stop'
        }]
      };
      res.write(`data: ${JSON.stringify(finalChunk)}\n\ndata: [DONE]\n\n`);
      res.end();
    });
  });
  const { baseUrl: modelUrl } = await listenServer(modelServer);
  t.after(() => modelServer.close());

  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-501');
  await workspace.initialize();

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `${modelUrl}/v1`,
    model: 'test-model',
    apiKey: 'test-key',
    accessMode: shared.ACCESS_MODE_FULL_ACCESS,
    execBridgeUrl: bridgeUrl,
    execBridgeToken: token
  });
  await transport.connect(() => {});
  transport.prepareTurn([], '');
  await transport.sendTurn('thread-bridge-1', '检查本机 node 版本');

  assert.match(capturedSystemPrompt, /Local Exec Bridge connected/);
  assert.equal(capturedToolOutputs.length, 1);
  const parsedTool = JSON.parse(capturedToolOutputs[0]);
  assert.equal(parsedTool.exitCode, 0);
  assert.equal(parsedTool.stdout.trim(), process.version);
});

test('LocalModelTransport auto-discovers .dda-bridge.json with zero manual settings', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-bridge-auto-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const projectDir = path.join(tmpRoot, 'project');
  const filesDir = path.join(tmpRoot, 'sandbox');
  await fs.mkdir(projectDir, { recursive: true });
  await fs.mkdir(filesDir, { recursive: true });

  const token = 'auto-discovery-token-789';
  const bridge = createExecBridgeServer({ root: projectDir, token });
  const { baseUrl: bridgeUrl } = await listenServer(bridge);
  t.after(() => bridge.close());
  writeDiscoveryFile(projectDir, { url: bridgeUrl, token });

  // Bind LocalWorkspace directly to projectDir (just like external sourcePath on HarmonyOS PC)
  const workspace = new LocalWorkspace({ filesDir }, 'p-502', projectDir);
  await workspace.initialize();

  // Direct discoverExecBridge check with empty manual settings
  const discovered = await discoverExecBridge(workspace, '', '');
  assert.equal(discovered?.source, 'auto-discovered');
  assert.equal(discovered?.url, bridgeUrl);
  assert.equal(discovered?.token, token);

  let modelRound = 0;
  let capturedToolOutputs = [];
  let capturedSystemPrompt = '';
  const modelServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      const sysMsg = payload.messages.find((m) => m.role === 'system');
      if (sysMsg) { capturedSystemPrompt = sysMsg.content; }
      capturedToolOutputs = payload.messages.filter((m) => m.role === 'tool').map((m) => m.content);
      modelRound++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (modelRound === 1) {
        res.write(`data: ${JSON.stringify({
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call-auto-node-1',
                type: 'function',
                function: { name: 'run_command', arguments: JSON.stringify({ command: process.execPath, args: ['--version'] }) }
              }]
            },
            finish_reason: 'tool_calls'
          }]
        })}\n\ndata: [DONE]\n\n`);
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content: '自动发现并执行成功。' }, finish_reason: 'stop' }]
      })}\n\ndata: [DONE]\n\n`);
      res.end();
    });
  });
  const { baseUrl: modelUrl } = await listenServer(modelServer);
  t.after(() => modelServer.close());

  const transport = new LocalModelTransport(workspace);
  // Zero manual execBridgeUrl / execBridgeToken configured!
  transport.configure({
    baseUrl: `${modelUrl}/v1`,
    model: 'test-model',
    apiKey: 'test-key',
    accessMode: shared.ACCESS_MODE_FULL_ACCESS
  });
  await transport.connect(() => {});
  transport.prepareTurn([], '');
  await transport.sendTurn('thread-bridge-auto-1', '检查 node 版本');

  assert.match(capturedSystemPrompt, /Local Exec Bridge connected/);
  assert.equal(capturedToolOutputs.length, 1);
  const parsedTool = JSON.parse(capturedToolOutputs[0]);
  assert.equal(parsedTool.exitCode, 0);
  assert.equal(parsedTool.stdout.trim(), process.version);
});

test('discoverExecBridge probes manual URL and rejects dead bridge or falls back to .dda-bridge.json', async (t) => {
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const { discoverExecBridge } = loadArkTS('services/LocalExecBridge');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-bridge-dead-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-505');
  await workspace.initialize();

  // Closed port: manual URL must NOT be reported as connected
  const probeDead = await discoverExecBridge(workspace, 'http://127.0.0.1:1', 'stale-token');
  assert.equal(probeDead, undefined);

  // Start a real bridge and write .dda-bridge.json; dead manual URL should fall back to live auto-discovery
  const liveToken = 'live-fallback-token';
  const bridgeServer = createExecBridgeServer({ root: workspace.activeRoot(), token: liveToken });
  const { baseUrl: liveUrl } = await listenServer(bridgeServer);
  t.after(() => bridgeServer.close());
  writeDiscoveryFile(workspace.activeRoot(), { url: liveUrl, token: liveToken });

  const resolved = await discoverExecBridge(workspace, 'http://127.0.0.1:1', 'stale-token');
  assert.ok(resolved);
  assert.equal(resolved.url, liveUrl);
  assert.equal(resolved.token, liveToken);
  assert.equal(resolved.source, 'auto-discovered');
});
