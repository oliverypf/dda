import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';

export const PROXY_ENV_KEYS = Object.freeze([
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy'
]);

const INTERNET_SETTINGS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const REG_QUERY_TIMEOUT_MS = 500;
const PAC_FETCH_TIMEOUT_MS = 500;
const TCP_PROBE_TIMEOUT_MS = 250;
const MAX_PAC_BYTES = 2 * 1024 * 1024;
const DEFAULT_CACHE_TTL_MS = 15 * 1000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

let cachedResolution = null;

export const clearWindowsSystemProxyCache = () => {
  cachedResolution = null;
};

export const isSafeProxyValue = (value) => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1024 || /[\0\r\n]/u.test(trimmed) || trimmed.includes('@')) return false;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`);
    if (!parsed.hostname || parsed.username || parsed.password) return false;
    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return false;
    }
    return true;
  } catch {
    return false;
  }
};

const normalizeProxyUrl = (raw, defaultScheme = 'http') => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed) ? trimmed : `${defaultScheme}://${trimmed}`;
  if (!isSafeProxyValue(candidate)) return null;
  try {
    const parsed = new URL(candidate);
    const scheme = parsed.protocol.replace(/:$/u, '').toLowerCase();
    if (!['http', 'https', 'socks', 'socks4', 'socks4a', 'socks5', 'socks5h'].includes(scheme)) return null;
    const hostPort = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    return `${scheme}://${hostPort}`;
  } catch {
    return null;
  }
};

const extractHostPort = (proxyUrl) => {
  try {
    const parsed = new URL(proxyUrl);
    const host = parsed.hostname.replace(/^\[|\]$/gu, '');
    const port = parsed.port
      ? Number(parsed.port)
      : parsed.protocol === 'https:' ? 443 : 80;
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  } catch {
    return null;
  }
};

export const parseInternetSettingsRegOutput = (stdout) => {
  const result = {
    proxyEnable: 0,
    proxyServer: '',
    proxyOverride: '',
    autoConfigUrl: ''
  };
  for (const rawLine of String(stdout ?? '').split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(ProxyEnable|ProxyServer|ProxyOverride|AutoConfigURL)\s+REG_[A-Z_]+\s+(.*)$/iu.exec(line);
    if (!match) continue;
    const name = match[1].toLowerCase();
    const value = match[2].trim();
    if (name === 'proxyenable') {
      const parsed = value.toLowerCase().startsWith('0x')
        ? Number.parseInt(value, 16)
        : Number.parseInt(value, 10);
      if (Number.isFinite(parsed)) result.proxyEnable = parsed;
    } else if (name === 'proxyserver') {
      result.proxyServer = value;
    } else if (name === 'proxyoverride') {
      result.proxyOverride = value;
    } else if (name === 'autoconfigurl') {
      result.autoConfigUrl = value;
    }
  }
  return result;
};

export const parseWindowsProxyServer = (proxyServer) => {
  const raw = String(proxyServer ?? '').trim();
  if (!raw) return {};
  const mapped = {};
  if (raw.includes('=')) {
    for (const part of raw.split(';')) {
      const trimmed = part.trim();
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim().toLowerCase();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!val) continue;
      if (key === 'http') {
        const url = normalizeProxyUrl(val, 'http');
        if (url) mapped.http = url;
      } else if (key === 'https') {
        const url = normalizeProxyUrl(val, 'http');
        if (url) mapped.https = url;
      } else if (key === 'socks' || key === 'socks5') {
        const url = normalizeProxyUrl(val, 'socks5h');
        if (url) mapped.all = url;
      }
    }
    return mapped;
  }
  const url = normalizeProxyUrl(raw, 'http');
  if (!url) return {};
  if (/^socks/iu.test(url)) {
    return { all: url };
  }
  return { http: url, https: url };
};

export const parsePacProxyDirectives = (pacText) => {
  const text = String(pacText ?? '');
  if (!text) return [];
  const candidates = [];
  const seen = new Set();
  const re = /\b(PROXY|HTTPS|SOCKS5|SOCKS)\s+((?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):\d{1,5})\b/giu;
  let match;
  while ((match = re.exec(text)) !== null) {
    const directive = match[1].toUpperCase();
    const endpoint = match[2];
    const scheme = directive === 'PROXY'
      ? 'http'
      : directive === 'HTTPS'
        ? 'https'
        : 'socks5h';
    const url = normalizeProxyUrl(endpoint, scheme);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    candidates.push({ directive, url });
    if (candidates.length >= 16) break;
  }
  // Prefer HTTP/HTTPS proxies over SOCKS since git, npm, cargo, curl, and Node
  // handle HTTP CONNECT proxies consistently.
  candidates.sort((a, b) => {
    const rank = (item) => (item.directive === 'PROXY' ? 0 : item.directive === 'HTTPS' ? 1 : 2);
    return rank(a) - rank(b);
  });
  return candidates;
};

export const parseWindowsProxyOverride = (proxyOverride) => {
  const items = new Set(['localhost', '127.0.0.1', '::1']);
  for (const part of String(proxyOverride ?? '').split(/[;,]/u)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.toLowerCase() === '<local>') {
      items.add('localhost');
      items.add('127.0.0.1');
      items.add('::1');
      continue;
    }
    if (/[\0\r\n\s]/u.test(trimmed) || trimmed.length > 256) continue;
    items.add(trimmed);
  }
  return [...items].join(',');
};

const readWindowsInternetSettings = () => new Promise((resolve) => {
  let child;
  try {
    child = spawn('reg.exe', ['query', INTERNET_SETTINGS_KEY], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    resolve(null);
    return;
  }
  let stdout = '';
  let settled = false;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(value);
  };
  const timer = setTimeout(() => {
    try { child.kill(); } catch { /* ignore */ }
    finish(null);
  }, REG_QUERY_TIMEOUT_MS);
  timer.unref?.();
  child.stdout?.on('data', (chunk) => {
    if (stdout.length < 32 * 1024) stdout += chunk.toString('utf8');
  });
  child.once('error', () => finish(null));
  child.once('close', (code) => {
    if (code !== 0 || !stdout) {
      finish(null);
      return;
    }
    finish(parseInternetSettingsRegOutput(stdout));
  });
});

const fetchLoopbackPacText = (autoConfigUrl) => new Promise((resolve) => {
  let parsed;
  try {
    parsed = new URL(String(autoConfigUrl ?? '').trim());
  } catch {
    resolve('');
    return;
  }
  if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    resolve('');
    return;
  }
  let settled = false;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(value);
  };
  const req = httpRequest(parsed, { method: 'GET', agent: false }, (res) => {
    if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
      res.resume();
      finish('');
      return;
    }
    let bytes = 0;
    const chunks = [];
    res.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.byteLength;
      if (bytes <= MAX_PAC_BYTES) chunks.push(buf);
      else {
        req.destroy();
        finish('');
      }
    });
    res.once('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    res.once('error', () => finish(''));
  });
  const timer = setTimeout(() => {
    req.destroy();
    finish('');
  }, PAC_FETCH_TIMEOUT_MS);
  timer.unref?.();
  req.once('error', () => finish(''));
  req.end();
});

const defaultProbeTcp = (host, port) => new Promise((resolve) => {
  let settled = false;
  const finish = (ok) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    socket.destroy();
    resolve(ok);
  };
  const socket = createConnection({ host, port });
  const timer = setTimeout(() => finish(false), TCP_PROBE_TIMEOUT_MS);
  timer.unref?.();
  socket.once('connect', () => finish(true));
  socket.once('error', () => finish(false));
});

const hasExplicitProxyEnv = (env) => {
  if (!env || typeof env !== 'object') return false;
  return PROXY_ENV_KEYS.some((key) => typeof env[key] === 'string' && env[key].trim().length > 0);
};

const toProxyEnvRecord = (resolved, proxyOverride) => {
  const out = {};
  if (resolved.http) {
    out.HTTP_PROXY = resolved.http;
    out.http_proxy = resolved.http;
  }
  if (resolved.https) {
    out.HTTPS_PROXY = resolved.https;
    out.https_proxy = resolved.https;
  }
  if (resolved.all) {
    out.ALL_PROXY = resolved.all;
    out.all_proxy = resolved.all;
  }
  if (Object.keys(out).length > 0) {
    const noProxy = parseWindowsProxyOverride(proxyOverride);
    out.NO_PROXY = noProxy;
    out.no_proxy = noProxy;
  }
  return out;
};

const filterReachableProxies = async (mapped, probeTcp) => {
  const checked = new Map();
  const isLive = async (proxyUrl) => {
    if (!proxyUrl) return false;
    if (checked.has(proxyUrl)) return checked.get(proxyUrl);
    const endpoint = extractHostPort(proxyUrl);
    if (!endpoint) {
      checked.set(proxyUrl, false);
      return false;
    }
    const live = await probeTcp(endpoint.host, endpoint.port).catch(() => false);
    checked.set(proxyUrl, live);
    return live;
  };
  const live = {};
  if (mapped.http && await isLive(mapped.http)) live.http = mapped.http;
  if (mapped.https && await isLive(mapped.https)) live.https = mapped.https;
  if (mapped.all && await isLive(mapped.all)) live.all = mapped.all;
  return live;
};

const isLoopbackPacUrl = (autoConfigUrl) => {
  try {
    const parsed = new URL(String(autoConfigUrl ?? '').trim());
    return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
};

const toLoopbackFallbackProxyUrl = (proxyUrl) => {
  if (!proxyUrl) return undefined;
  try {
    const parsed = new URL(proxyUrl);
    if (!parsed.port || LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return undefined;
    const scheme = parsed.protocol.replace(/:$/u, '').toLowerCase();
    return `${scheme}://127.0.0.1:${parsed.port}`;
  } catch {
    return undefined;
  }
};

const toLoopbackFallbackMapped = (mapped) => {
  const out = {};
  const http = toLoopbackFallbackProxyUrl(mapped.http);
  const https = toLoopbackFallbackProxyUrl(mapped.https);
  const all = toLoopbackFallbackProxyUrl(mapped.all);
  if (http) out.http = http;
  if (https) out.https = https;
  if (all) out.all = all;
  return out;
};

/**
 * Discover active Windows system proxy (manual ProxyServer or loopback PAC
 * AutoConfigURL) when no explicit proxy environment variable is configured.
 * Verifies TCP reachability of the discovered proxy endpoint so stale registry
 * entries never break direct connections.
 */
export const resolveWindowsSystemProxyEnv = async ({
  platform = process.platform,
  env = process.env,
  readSettings = readWindowsInternetSettings,
  fetchPac = fetchLoopbackPacText,
  probeTcp = defaultProbeTcp,
  now = () => Date.now(),
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  useCache = readSettings === readWindowsInternetSettings
    && fetchPac === fetchLoopbackPacText
    && probeTcp === defaultProbeTcp
} = {}) => {
  if (platform !== 'win32') return {};
  if (env?.DDA_DISABLE_SYSTEM_PROXY === '1') return {};
  if (hasExplicitProxyEnv(env)) return {};

  const timestamp = now();
  if (useCache && cachedResolution && timestamp - cachedResolution.atMs < cacheTtlMs) {
    return { ...cachedResolution.env };
  }

  let resolvedEnv = {};
  const settings = await readSettings().catch(() => null);
  if (settings) {
    if (settings.proxyEnable === 1 && settings.proxyServer) {
      const mapped = parseWindowsProxyServer(settings.proxyServer);
      const live = await filterReachableProxies(mapped, probeTcp);
      resolvedEnv = toProxyEnvRecord(live, settings.proxyOverride);
    } else if (settings.autoConfigUrl) {
      const pacText = await fetchPac(settings.autoConfigUrl).catch(() => '');
      const candidates = parsePacProxyDirectives(pacText);
      for (const candidate of candidates) {
        const mapped = /^socks/iu.test(candidate.url)
          ? { all: candidate.url }
          : { http: candidate.url, https: candidate.url };
        const live = await filterReachableProxies(mapped, probeTcp);
        if (Object.keys(live).length > 0) {
          resolvedEnv = toProxyEnvRecord(live, settings.proxyOverride);
          break;
        }
      }
      if (Object.keys(resolvedEnv).length === 0 && settings.proxyServer) {
        const mapped = parseWindowsProxyServer(settings.proxyServer);
        let live = await filterReachableProxies(mapped, probeTcp);
        if (Object.keys(live).length === 0 && isLoopbackPacUrl(settings.autoConfigUrl)) {
          live = await filterReachableProxies(toLoopbackFallbackMapped(mapped), probeTcp);
        }
        if (Object.keys(live).length > 0) {
          resolvedEnv = toProxyEnvRecord(live, settings.proxyOverride);
        }
      }
    }
  }

  if (useCache) {
    cachedResolution = { atMs: timestamp, env: resolvedEnv };
  }
  return { ...resolvedEnv };
};
