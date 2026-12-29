import { spawn } from 'node:child_process';

const MACHINE_ENV_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
const USER_ENV_KEY = 'HKCU\\Environment';
const REG_QUERY_TIMEOUT_MS = 1200;
const MAX_REG_STDOUT_BYTES = 1024 * 1024;
const DEFAULT_CACHE_TTL_MS = 5000;

const RESERVED_DDA_KEYS = new Set([
  'DDA_PLATFORM',
  'DDA_RELEASE_CHANNEL',
  'DDA_BAKED_RELEASE_CHANNEL',
  'DDA_APP_VERSION',
  'DDA_RESIDENT_KERNEL',
  'DDA_KERNEL_SANDBOX',
  'DDA_KERNEL_EFFECT_JOURNAL',
  'DDA_KERNEL_SESSION_STORE',
  'DDA_HOST_INJECTED_SECRET_ENVS',
  'DDA_DISABLE_SYSTEM_PROXY',
  'DDA_DISABLE_SYSTEM_ENV_REFRESH',
  'DDA_ENABLE_SYSTEM_ENV_IN_TESTS',
  'DDA_NODE',
  'DDA_MODEL_CONFIG',
  'DDA_DATA_DIR',
  'DDA_CODE_CELLS_ENABLED',
  'DDA_CODE_CELLS_SOCKET',
  'DDA_CODE_CELLS_TOKEN'
]);

let cachedSnapshot = null;
let initialBaseline = null;

export const clearWindowsSystemEnvCache = () => {
  cachedSnapshot = null;
  initialBaseline = null;
};

export const isDesktopReservedDdaKey = (name) => RESERVED_DDA_KEYS.has(String(name ?? '').toUpperCase());

export const parseHostInjectedSecretEnvs = (env = process.env) => {
  const raw = typeof env?.DDA_HOST_INJECTED_SECRET_ENVS === 'string'
    ? env.DDA_HOST_INJECTED_SECRET_ENVS
    : '';
  const names = new Set();
  for (const part of raw.split(',')) {
    const clean = part.trim();
    if (clean) names.add(clean.toLowerCase());
  }
  return names;
};

export const decodeRegistryBuffer = (buffer) => {
  if (!buffer || buffer.length === 0) return '';
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return bytes.toString('utf8');
    }
  }
};

export const parseRegEnvOutput = (stdout) => {
  const entries = [];
  for (const rawLine of String(stdout ?? '').split(/\r?\n/u)) {
    const match = /^\s{2,}([^\r\n]+?)\s+(REG_SZ|REG_EXPAND_SZ)\s+(.*)$/u.exec(rawLine);
    if (!match) continue;
    const name = match[1].trim();
    const type = match[2];
    const value = match[3] ?? '';
    if (!name || name.includes('\0') || value.includes('\0')) continue;
    entries.push({ name, value, expand: type === 'REG_EXPAND_SZ' });
  }
  return entries;
};

export const expandWindowsEnvPlaceholders = (input, lookup) => {
  const text = String(input ?? '');
  if (!text.includes('%')) return text;
  return text.replace(/%([^%\r\n]+)%/gu, (match, varName) => {
    const resolved = lookup(varName);
    return typeof resolved === 'string' ? resolved : match;
  });
};

const normalizePathSegmentKey = (segment) => {
  const trimmed = String(segment ?? '').trim().replaceAll('/', '\\');
  const stripped = trimmed.replace(/\\+$/u, '');
  if (/^[A-Za-z]:$/u.test(stripped)) return `${stripped.toLowerCase()}\\`;
  return stripped.toLowerCase();
};

export const mergeWindowsPath = (processPath, machinePath, userPath) => {
  const seen = new Set();
  const segments = [];
  for (const source of [processPath, machinePath, userPath]) {
    if (typeof source !== 'string' || !source) continue;
    for (const part of source.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const key = normalizePathSegmentKey(trimmed);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      segments.push(trimmed);
    }
  }
  return segments.length > 0 ? segments.join(';') : undefined;
};

export const buildRegistryEnvSnapshot = (machineEntries = [], userEntries = [], baseEnv = {}) => {
  let rawMachinePath;
  let rawUserPath;
  const rawMap = new Map();

  for (const entry of machineEntries) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string') continue;
    if (entry.name.includes('\0') || entry.value.includes('\0')) continue;
    if (entry.name.toLowerCase() === 'path') {
      rawMachinePath = entry.value;
      continue;
    }
    rawMap.set(entry.name.toLowerCase(), {
      name: entry.name,
      value: entry.value,
      expand: entry.expand === true
    });
  }

  for (const entry of userEntries) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string') continue;
    if (entry.name.includes('\0') || entry.value.includes('\0')) continue;
    if (entry.name.toLowerCase() === 'path') {
      rawUserPath = entry.value;
      continue;
    }
    rawMap.set(entry.name.toLowerCase(), {
      name: entry.name,
      value: entry.value,
      expand: entry.expand === true
    });
  }

  const lookupMap = new Map();
  if (baseEnv && typeof baseEnv === 'object') {
    for (const [key, value] of Object.entries(baseEnv)) {
      if (typeof value === 'string') lookupMap.set(key.toLowerCase(), value);
    }
  }
  for (const [lower, item] of rawMap.entries()) {
    lookupMap.set(lower, item.value);
  }
  const lookup = (varName) => lookupMap.get(String(varName ?? '').toLowerCase());

  const merged = {};
  for (const [lower, item] of rawMap.entries()) {
    const resolved = item.expand ? expandWindowsEnvPlaceholders(item.value, lookup) : item.value;
    lookupMap.set(lower, resolved);
    merged[item.name] = resolved;
  }

  const machinePath = rawMachinePath === undefined
    ? undefined
    : expandWindowsEnvPlaceholders(rawMachinePath, lookup);
  const userPath = rawUserPath === undefined
    ? undefined
    : expandWindowsEnvPlaceholders(rawUserPath, lookup);

  return { merged, machinePath, userPath };
};

const readRegKey = (keyPath) => new Promise((resolve) => {
  let child;
  try {
    child = spawn('reg.exe', ['query', keyPath], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    resolve([]);
    return;
  }
  const chunks = [];
  let bytes = 0;
  let settled = false;
  const finish = (entries) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(entries);
  };
  const timer = setTimeout(() => {
    try { child.kill(); } catch { /* ignore */ }
    finish([]);
  }, REG_QUERY_TIMEOUT_MS);
  timer.unref?.();
  child.stdout?.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (bytes + buf.byteLength <= MAX_REG_STDOUT_BYTES) {
      chunks.push(buf);
      bytes += buf.byteLength;
    }
  });
  child.once('error', () => finish([]));
  child.once('close', (code) => {
    if (code !== 0 || chunks.length === 0) {
      finish([]);
      return;
    }
    const text = decodeRegistryBuffer(Buffer.concat(chunks));
    finish(parseRegEnvOutput(text));
  });
});

const defaultReadRegistry = async () => {
  const [machineEntries, userEntries] = await Promise.all([
    readRegKey(MACHINE_ENV_KEY),
    readRegKey(USER_ENV_KEY)
  ]);
  return { machineEntries, userEntries };
};

const isSystemEnvRefreshDisabled = ({ platform, env }) => {
  if (platform !== 'win32') return true;
  if (env?.DDA_DISABLE_SYSTEM_ENV_REFRESH === '1') return true;
  if (env?.NODE_TEST_CONTEXT && env?.DDA_ENABLE_SYSTEM_ENV_IN_TESTS !== '1') return true;
  if (env?.DDA_PLATFORM === 'linux-cli' || env?.DDA_PLATFORM === 'harmonyos-cli') return true;
  return false;
};

export const resolveWindowsSystemEnv = async ({
  platform = process.platform,
  env = process.env,
  readRegistry = defaultReadRegistry,
  now = () => Date.now(),
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  useCache = readRegistry === defaultReadRegistry
} = {}) => {
  if (readRegistry === defaultReadRegistry && isSystemEnvRefreshDisabled({ platform, env })) {
    return { merged: {}, machinePath: undefined, userPath: undefined };
  }
  const timestamp = now();
  if (useCache && cachedSnapshot && timestamp - cachedSnapshot.atMs < cacheTtlMs) {
    return cachedSnapshot.snapshot;
  }
  const raw = await readRegistry().catch(() => ({ machineEntries: [], userEntries: [] }));
  const snapshot = buildRegistryEnvSnapshot(raw?.machineEntries ?? [], raw?.userEntries ?? [], env);
  if (useCache) {
    if (!initialBaseline) initialBaseline = snapshot;
    cachedSnapshot = { atMs: timestamp, snapshot };
  }
  return snapshot;
};

const findKeyCaseInsensitive = (obj, targetName) => {
  const lower = String(targetName ?? '').toLowerCase();
  return Object.keys(obj).find((key) => key.toLowerCase() === lower);
};

export const getCachedWindowsSystemEnv = () => cachedSnapshot?.snapshot ?? {
  merged: {},
  machinePath: undefined,
  userPath: undefined
};

export const syncProcessEnvFromWindowsRegistry = async (options = {}) => {
  const targetEnv = options.env ?? process.env;
  const baseline = options.baseline ?? initialBaseline;
  const snapshot = await resolveWindowsSystemEnv(options);
  const hostInjected = parseHostInjectedSecretEnvs(targetEnv);
  const updatedKeys = [];

  const pathKey = findKeyCaseInsensitive(targetEnv, 'Path') ?? 'Path';
  const mergedPath = mergeWindowsPath(targetEnv[pathKey], snapshot.machinePath, snapshot.userPath);
  if (mergedPath && targetEnv[pathKey] !== mergedPath) {
    targetEnv[pathKey] = mergedPath;
    updatedKeys.push(pathKey);
  }

  for (const [regKey, regVal] of Object.entries(snapshot.merged ?? {})) {
    if (isDesktopReservedDdaKey(regKey) || hostInjected.has(regKey.toLowerCase())) continue;
    const existingKey = findKeyCaseInsensitive(targetEnv, regKey);
    const currentVal = existingKey ? targetEnv[existingKey] : undefined;
    if (currentVal === undefined || currentVal.trim() === '') {
      if (regVal !== '') {
        targetEnv[existingKey ?? regKey] = regVal;
        updatedKeys.push(existingKey ?? regKey);
      }
      continue;
    }
    if (baseline?.merged) {
      const baseKey = findKeyCaseInsensitive(baseline.merged, regKey);
      if (baseKey && baseline.merged[baseKey] === currentVal && regVal !== currentVal) {
        targetEnv[existingKey] = regVal;
        updatedKeys.push(existingKey);
      }
    }
  }

  return { snapshot, updatedKeys };
};

export const readEnvWithWindowsFallback = async (name, env = process.env, options = {}) => {
  const clean = String(name ?? '').trim();
  if (!clean) return undefined;
  const direct = typeof env?.[clean] === 'string' ? env[clean].trim() : '';
  if (direct) return direct;
  const snapshot = await resolveWindowsSystemEnv({ ...options, env });
  const regKey = findKeyCaseInsensitive(snapshot.merged ?? {}, clean);
  if (!regKey) return undefined;
  const raw = snapshot.merged[regKey];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (env && !isDesktopReservedDdaKey(clean) && !parseHostInjectedSecretEnvs(env).has(clean.toLowerCase())) {
    env[clean] = raw;
  }
  return trimmed;
};
