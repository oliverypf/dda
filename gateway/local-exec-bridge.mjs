#!/usr/bin/env node
import http from 'node:http';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 18765;
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_TIMEOUT_MS = 600000;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 128 * 1024;
export const DISCOVERY_FILENAME = '.dda-bridge.json';

export function writeDiscoveryFile(rootDir, info) {
  const filePath = path.join(path.resolve(rootDir), DISCOVERY_FILENAME);
  const payload = JSON.stringify({
    version: 1,
    url: info.url,
    token: info.token || '',
    pid: process.pid,
    root: path.resolve(rootDir),
    nodeVersion: process.version,
    platform: process.platform,
    startedAtMs: Date.now()
  }, null, 2) + '\n';
  fs.writeFileSync(filePath, payload, { encoding: 'utf8', mode: 0o600 });
  return filePath;
}

export function removeDiscoveryFile(rootDir, expectedPid = process.pid) {
  const filePath = path.join(path.resolve(rootDir), DISCOVERY_FILENAME);
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.pid && parsed.pid !== expectedPid) {
      return;
    }
    fs.unlinkSync(filePath);
  } catch (_) {
    // Ignore missing or already-removed discovery file.
  }
}

function constantTimeEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

const SENSITIVE_ENV_NAMES = new Set([
  'DDA_BRIDGE_TOKEN',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENCODE_GO_API_KEY',
  'AWS_SECRET_ACCESS_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN'
]);
const SENSITIVE_ENV_PATTERN = /(?:_API_KEY|_SECRET_KEY|_ACCESS_TOKEN)$/i;
const HARMONY_SANDBOX_CWD_PATTERN = /^\/data\/storage\//;

function isLoopbackHost(host) {
  const normalized = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function extractHostWithoutPort(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) { return ''; }
  if (raw.startsWith('[')) {
    const closeBracket = raw.indexOf(']');
    if (closeBracket < 0) { return ''; }
    return raw.slice(1, closeBracket);
  }
  const colonIndex = raw.indexOf(':');
  return colonIndex >= 0 ? raw.slice(0, colonIndex) : raw;
}

function killProcessTree(child, signal = 'SIGTERM') {
  if (!child || !child.pid) { return; }
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
      killer.unref();
    } catch (_) {
      try { child.kill(); } catch (_) {}
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (_) {
    try { child.kill(signal); } catch (_) {}
  }
}

function buildExecutionEnv(extraPathPrefixes = []) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (SENSITIVE_ENV_NAMES.has(key.toUpperCase()) || SENSITIVE_ENV_PATTERN.test(key)) {
      continue;
    }
    env[key] = value;
  }
  const sep = process.platform === 'win32' ? ';' : ':';
  const candidates = [
    ...extraPathPrefixes,
    '/data/service/hnp/bin',
    path.join(os.homedir(), 'deveco-linux', 'tools', 'node', 'bin')
  ];
  const existing = (env.PATH || '').split(sep).filter(Boolean);
  const prepended = [];
  for (const dir of candidates) {
    if (!dir) { continue; }
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory() && !existing.includes(dir) && !prepended.includes(dir)) {
        prepended.push(dir);
      }
    } catch (_) {
      // Ignore inaccessible candidate paths.
    }
  }
  if (prepended.length > 0) {
    env.PATH = [...prepended, ...existing].join(sep);
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GCM_INTERACTIVE = 'never';
  return env;
}

function isGitBinaryCommand(command) {
  const stem = path.basename(String(command || '').trim()).replace(/\.exe$/i, '').toLowerCase();
  return stem === 'git';
}

async function withScopedGitAskPass(baseEnv, gitToken, fn) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dda-git-askpass-'));
  try {
    const scriptPath = path.join(tempDir, 'askpass.js');
    const scriptSource = [
      "const prompt = String(process.argv[2] || '');",
      "if (/username/i.test(prompt)) {",
      "  process.stdout.write('x-access-token\\n');",
      "} else {",
      "  process.stdout.write((process.env.DDA_GIT_ASKPASS_SECRET || '') + '\\n');",
      "}"
    ].join('\n') + '\n';
    let askPassPath = scriptPath;
    if (process.platform === 'win32') {
      fs.writeFileSync(scriptPath, scriptSource, { encoding: 'utf8', mode: 0o600 });
      const cmdPath = path.join(tempDir, 'askpass.cmd');
      fs.writeFileSync(cmdPath, `@"${process.execPath}" "%~dp0askpass.js" %*\r\n`, { encoding: 'utf8', mode: 0o700 });
      askPassPath = cmdPath;
    } else {
      fs.writeFileSync(scriptPath, '#!/usr/bin/env node\n' + scriptSource, { encoding: 'utf8', mode: 0o700 });
    }
    const gitEnv = {
      ...baseEnv,
      GIT_ASKPASS: askPassPath,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      SSH_ASKPASS_REQUIRE: 'never',
      DDA_GIT_ASKPASS_SECRET: gitToken
    };
    return await fn(gitEnv);
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {
      // Best-effort cleanup of temporary askpass helper directory.
    }
  }
}

async function applyWindowsProxyFallback(env) {
  if (process.platform !== 'win32') {
    return env;
  }
  const hasProxy = Boolean(env.HTTP_PROXY || env.HTTPS_PROXY || env.http_proxy || env.https_proxy);
  if (hasProxy) {
    return env;
  }
  try {
    const mod = await import('../runtime/src/platform/windows-proxy.mjs');
    if (mod && typeof mod.resolveWindowsSystemProxyEnv === 'function') {
      const proxyEnv = await mod.resolveWindowsSystemProxyEnv();
      if (proxyEnv && typeof proxyEnv === 'object') {
        for (const [k, v] of Object.entries(proxyEnv)) {
          if (typeof v === 'string' && v.trim() && !env[k]) {
            env[k] = v;
          }
        }
      }
    }
  } catch (_) {
    // Best-effort optional helper; ignore when runtime module is unavailable.
  }
  return env;
}

function resolveSafeCwd(rootDir, requestedCwd) {
  let realRoot;
  try {
    realRoot = fs.realpathSync(path.resolve(rootDir));
  } catch (_) {
    return null;
  }
  if (!requestedCwd || typeof requestedCwd !== 'string' || !requestedCwd.trim()) {
    return realRoot;
  }
  const trimmed = requestedCwd.trim();
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(realRoot, trimmed);
  let realCandidate;
  try {
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
      return null;
    }
    realCandidate = fs.realpathSync(candidate);
  } catch (_) {
    return null;
  }
  const rel = path.relative(realRoot, realCandidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return realCandidate;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body exceeds limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch (err) {
        reject(new Error('Invalid JSON body: ' + err.message));
      }
    });
    req.on('error', reject);
  });
}

function writeJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function executeProcess(command, args, cwd, env, timeoutMs, maxOutputBytes, abortSignal) {
  return new Promise((resolve) => {
    const startMs = Date.now();
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks = [];
    const stderrChunks = [];
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let killTimer = null;

    const finish = (exitCode, extraStderr = '') => {
      if (settled) { return; }
      settled = true;
      clearTimeout(timer);
      if (killTimer) { clearTimeout(killTimer); }
      if (abortSignal) {
        abortSignal.removeEventListener('abort', onAbort);
      }
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      let stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (extraStderr) {
        stderr = stderr ? `${stderr}\n${extraStderr}` : extraStderr;
      }
      resolve({
        ok: true,
        exitCode,
        stdout,
        stderr,
        truncated,
        durationMs: Math.max(1, Date.now() - startMs)
      });
    };

    const terminateTree = () => {
      killProcessTree(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        killProcessTree(child, 'SIGKILL');
      }, 2000);
      killTimer.unref();
    };

    const onAbort = () => {
      aborted = true;
      terminateTree();
    };

    if (abortSignal && abortSignal.aborted) {
      finish(130, 'Request aborted by client');
      return;
    }

    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (err) {
      finish(127, `Failed to spawn ${command}: ${err.message}`);
      return;
    }

    if (abortSignal) {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      terminateTree();
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdoutBytes >= maxOutputBytes) {
        truncated = true;
        return;
      }
      const remaining = maxOutputBytes - stdoutBytes;
      if (chunk.length > remaining) {
        stdoutChunks.push(chunk.subarray(0, remaining));
        stdoutBytes = maxOutputBytes;
        truncated = true;
      } else {
        stdoutChunks.push(chunk);
        stdoutBytes += chunk.length;
      }
    });

    child.stderr.on('data', (chunk) => {
      if (stderrBytes >= maxOutputBytes) {
        truncated = true;
        return;
      }
      const remaining = maxOutputBytes - stderrBytes;
      if (chunk.length > remaining) {
        stderrChunks.push(chunk.subarray(0, remaining));
        stderrBytes = maxOutputBytes;
        truncated = true;
      } else {
        stderrChunks.push(chunk);
        stderrBytes += chunk.length;
      }
    });

    child.on('error', (err) => {
      const code = err && err.code === 'ENOENT' ? 127 : 1;
      finish(code, `Command error (${command}): ${err.message}`);
    });

    child.on('close', (code, signal) => {
      if (aborted) {
        finish(130, 'Request aborted by client');
        return;
      }
      if (timedOut) {
        finish(124, `Command timed out after ${timeoutMs}ms`);
        return;
      }
      const exitCode = typeof code === 'number' ? code : (signal ? 128 : 1);
      finish(exitCode, signal ? `Terminated by signal ${signal}` : '');
    });
  });
}

export function createExecBridgeServer(options = {}) {
  const rootDir = path.resolve(options.root || process.cwd());
  const token = options.token !== undefined ? String(options.token) : '';
  const hostGitToken = String(options.gitToken ?? process.env.DDA_GIT_TOKEN ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? '').trim();
  const listenHost = options.host || DEFAULT_HOST;
  const loopbackOnly = isLoopbackHost(listenHost);
  const maxOutputBytes = Number.isSafeInteger(options.maxOutputBytes) && options.maxOutputBytes > 0
    ? options.maxOutputBytes
    : MAX_OUTPUT_BYTES;
  const env = buildExecutionEnv(options.prependPath || []);
  void applyWindowsProxyFallback(env);

  const checkAuth = (req) => {
    if (!token) {
      return true;
    }
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.startsWith('Bearer ')) {
      return false;
    }
    return constantTimeEqual(authHeader.slice(7).trim(), token);
  };

  const server = http.createServer(async (req, res) => {
    if (loopbackOnly && req.headers.host) {
      const reqHost = extractHostWithoutPort(req.headers.host);
      if (!isLoopbackHost(reqHost)) {
        writeJson(res, 403, { ok: false, error: 'Forbidden: invalid Host header' });
        return;
      }
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && reqUrl.pathname === '/health') {
      const hasAuthHeader = Boolean(req.headers.authorization);
      const authValid = checkAuth(req);
      if (token && hasAuthHeader && !authValid) {
        writeJson(res, 401, { ok: false, error: 'Invalid bridge token' });
        return;
      }
      const healthPayload = {
        ok: true,
        service: 'dda-local-exec-bridge',
        version: '1.0.0',
        nodeVersion: process.version,
        platform: process.platform,
        authRequired: Boolean(token),
        authValid: token ? (hasAuthHeader ? authValid : false) : true
      };
      if (!token || authValid) {
        healthPayload.root = rootDir;
        healthPayload.pid = process.pid;
        healthPayload.hasGitToken = Boolean(hostGitToken);
      }
      writeJson(res, 200, healthPayload);
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/exec') {
      if (req.headers.origin !== undefined) {
        writeJson(res, 403, { ok: false, error: 'Forbidden: Origin header is not allowed' });
        return;
      }
      const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
      if (secFetchSite === 'cross-site' || secFetchSite === 'same-site') {
        writeJson(res, 403, { ok: false, error: 'Forbidden: cross-site/same-site browser requests are not allowed' });
        return;
      }
      const contentType = String(req.headers['content-type'] || '').trim().toLowerCase();
      if (!contentType.startsWith('application/json')) {
        writeJson(res, 415, { ok: false, error: 'Unsupported Media Type: Content-Type must be application/json' });
        return;
      }
      if (!checkAuth(req)) {
        writeJson(res, 401, { ok: false, error: 'Unauthorized: missing or invalid Bearer token' });
        return;
      }
      let payload;
      try {
        payload = await readJsonBody(req);
      } catch (err) {
        writeJson(res, 400, { ok: false, error: err.message });
        return;
      }
      const command = typeof payload.command === 'string' ? payload.command.trim() : '';
      const args = Array.isArray(payload.args) ? payload.args.map((item) => String(item)) : [];
      if (!command) {
        writeJson(res, 400, { ok: false, error: 'command must be a non-empty string' });
        return;
      }
      let effectiveCwd = resolveSafeCwd(rootDir, payload.cwd);
      if (!effectiveCwd) {
        const rawCwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : '';
        if (HARMONY_SANDBOX_CWD_PATTERN.test(rawCwd)) {
          effectiveCwd = resolveSafeCwd(rootDir, '');
          if (!effectiveCwd) {
            writeJson(res, 400, { ok: false, error: 'Workspace root directory does not exist' });
            return;
          }
        } else {
          writeJson(res, 400, { ok: false, error: 'Invalid cwd outside workspace root' });
          return;
        }
      }
      const timeoutMs = Number.isSafeInteger(payload.timeoutMs) && payload.timeoutMs > 0
        ? Math.min(MAX_TIMEOUT_MS, payload.timeoutMs)
        : DEFAULT_TIMEOUT_MS;
      const abortController = new AbortController();
      const onClientClose = () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      };
      res.on('close', onClientClose);
      const reqGitToken = typeof payload.gitToken === 'string' ? payload.gitToken.trim() : '';
      const effectiveGitToken = isGitBinaryCommand(command) ? (reqGitToken || hostGitToken) : '';
      try {
        const result = effectiveGitToken
          ? await withScopedGitAskPass(env, effectiveGitToken, (gitEnv) =>
            executeProcess(command, args, effectiveCwd, gitEnv, timeoutMs, maxOutputBytes, abortController.signal))
          : await executeProcess(command, args, effectiveCwd, env, timeoutMs, maxOutputBytes, abortController.signal);
        if (!res.writableEnded) {
          writeJson(res, 200, result);
        }
      } finally {
        res.off('close', onClientClose);
      }
      return;
    }

    writeJson(res, 404, { ok: false, error: 'Not found' });
  });

  return server;
}

function parseCliArgs(argv) {
  const opts = {
    host: process.env.DDA_BRIDGE_HOST || DEFAULT_HOST,
    port: Number(process.env.DDA_BRIDGE_PORT || DEFAULT_PORT),
    root: process.env.DDA_BRIDGE_ROOT || process.cwd(),
    token: process.env.DDA_BRIDGE_TOKEN,
    noAuth: false,
    allowRemoteHttp: false,
    prependPath: []
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--host' && argv[i + 1]) { opts.host = argv[++i]; }
    else if (arg === '--port' && argv[i + 1]) { opts.port = Number(argv[++i]); }
    else if (arg === '--root' && argv[i + 1]) { opts.root = argv[++i]; }
    else if (arg === '--token' && argv[i + 1]) { opts.token = argv[++i]; }
    else if (arg === '--prepend-path' && argv[i + 1]) { opts.prependPath.push(argv[++i]); }
    else if (arg === '--no-auth') { opts.noAuth = true; }
    else if (arg === '--allow-remote-http') { opts.allowRemoteHttp = true; }
    else if (arg === '--help' || arg === '-h') {
      console.log([
        'Usage: node gateway/local-exec-bridge.mjs [options]',
        '',
        'Options:',
        '  --host <ip>           Listen host (default: 127.0.0.1)',
        '  --port <port>         Listen port (default: 18765)',
        '  --root <dir>          Project root directory (default: cwd)',
        '  --token <secret>      Bearer token (default: auto-generated)',
        '  --no-auth             Disable token auth (loopback only)',
        '  --allow-remote-http   Explicitly allow cleartext HTTP on non-loopback host',
        '  --prepend-path <dir>  Prepend directory to child PATH'
      ].join('\n'));
      process.exit(0);
    }
  }
  if (!Number.isSafeInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
    throw new Error('Invalid --port value');
  }
  if (!isLoopbackHost(opts.host) && !opts.allowRemoteHttp) {
    throw new Error('Refusing to listen on non-loopback host over cleartext HTTP without --allow-remote-http');
  }
  if (opts.noAuth) {
    if (!isLoopbackHost(opts.host)) {
      throw new Error('--no-auth is only allowed on loopback hosts');
    }
    opts.token = '';
  } else if (!opts.token) {
    opts.token = crypto.randomBytes(16).toString('hex');
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  const server = createExecBridgeServer(opts);
  server.listen(opts.port, opts.host, () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : opts.port;
    const url = `http://${opts.host}:${port}`;
    let discoveryPath = '';
    try {
      discoveryPath = writeDiscoveryFile(opts.root, { url, token: opts.token });
    } catch (err) {
      console.error('Warning: failed to write discovery file:', err.message);
    }
    console.log('======================================================');
    console.log('dda Local Exec Bridge is running');
    console.log(`  URL   : ${url}`);
    console.log(`  Root  : ${path.resolve(opts.root)}`);
    console.log(`  Node  : ${process.version} (${process.platform})`);
    if (opts.token) {
      if (process.stdout.isTTY) {
        console.log(`  Token : ${opts.token}`);
      } else {
        const masked = opts.token.length >= 8
          ? `${opts.token.slice(0, 4)}...${opts.token.slice(-4)} (redacted in non-TTY output; see ${DISCOVERY_FILENAME})`
          : `(redacted in non-TTY output; see ${DISCOVERY_FILENAME})`;
        console.log(`  Token : ${masked}`);
      }
    } else {
      console.log('  Token : (disabled - loopback only)');
    }
    if (discoveryPath) {
      console.log(`  State : ${discoveryPath} (auto-discovered by HarmonyOS dda)`);
    }
    console.log('======================================================');
    console.log('HarmonyOS dda will auto-discover this bridge when the project is open.');
  });
  const cleanup = () => {
    removeDiscoveryFile(opts.root, process.pid);
    try { server.close(); } catch (_) {}
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}
