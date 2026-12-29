import { chmod, mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve, win32 } from 'node:path';

/**
 * Path authority for dda stores.
 *
 * Windows keeps the historical `%LOCALAPPDATA%\hmCodex` layout, including when
 * `DDA_DATA_DIR` is set. Portable CLI hosts (`linux-cli`, `harmonyos-cli`,
 * and the explicit `harmonyos` identity) use one XDG root for every store.
 * Host OS alone must not flip the layout: the Windows runtime test suite runs
 * on Linux.
 */

export const LINUX_CLI_PLATFORM = 'linux-cli';
const PORTABLE_CLI_PLATFORMS = new Set(['linux-cli', 'harmonyos-cli', 'harmonyos']);

export const isLinuxCliPlatform = (env = process.env) => PORTABLE_CLI_PLATFORMS.has(env.DDA_PLATFORM);
export const isPortableCliPlatform = isLinuxCliPlatform;

const joinPlatform = (root, ...parts) => {
  if (typeof root === 'string' && root.startsWith('/') && !root.includes('\\')) {
    return posix.join(root, ...parts);
  }
  if (typeof root === 'string' && root.includes('\\') && !root.includes('/')) {
    return [root.replace(/[\\]+$/u, ''), ...parts].join('\\');
  }
  return join(root, ...parts);
};

const resolvePlatform = (value, portable) => {
  if (!portable) return resolve(value);
  if (/^(?:[A-Za-z]:[\\/]|\\\\)/u.test(value)) return win32.resolve(value);
  return posix.resolve(value);
};

const dirnamePlatform = (value, portable) => {
  if (!value) return undefined;
  if (!portable) return dirname(value);
  if (/^(?:[A-Za-z]:[\\/]|\\\\)/u.test(value)) return win32.dirname(value);
  return posix.dirname(value);
};

const homeDirectory = (env) => {
  const configured = typeof env.HOME === 'string' ? env.HOME.trim() : '';
  if (configured) return configured;
  if (!isLinuxCliPlatform(env)) return undefined;
  try {
    return homedir();
  } catch {
    return undefined;
  }
};

const xdgPath = (env, name, homeFallback, leaf, portable = isLinuxCliPlatform(env)) => {
  const configured = typeof env[name] === 'string' ? env[name].trim() : '';
  const base = configured || (() => {
    const home = homeDirectory(env);
    return home ? joinPlatform(home, ...homeFallback) : undefined;
  })();
  return base ? joinPlatform(base, leaf) : undefined;
};

const windowsDataRoot = (env, dataOverride, windowsCli) => {
  if (dataOverride) return dataOverride;
  if (env.LOCALAPPDATA) return env.LOCALAPPDATA;
  if (!windowsCli && env.APPDATA) return env.APPDATA;
  const profile = env.USERPROFILE || env.HOME;
  if (windowsCli && profile) return joinPlatform(profile, 'AppData', 'Local');
  return env.APPDATA;
};

export function createPlatformPaths(env = process.env, options = {}) {
  const requested = options.platform ?? env.DDA_PLATFORM;
  const portable = requested ? PORTABLE_CLI_PLATFORMS.has(requested) : isLinuxCliPlatform(env);
  const windowsCli = requested === 'windows-cli';
  const dataOverride = typeof options.dataDir === 'string' && options.dataDir.trim()
    ? options.dataDir.trim()
    : (typeof env.DDA_DATA_DIR === 'string' ? env.DDA_DATA_DIR.trim() : '');
  const configOverride = typeof options.configPath === 'string' && options.configPath.trim()
    ? options.configPath.trim()
    : (typeof env.DDA_MODEL_CONFIG === 'string' ? env.DDA_MODEL_CONFIG.trim() : '');

  const configDir = () => {
    if (!portable) {
      const root = windowsCli
        ? windowsDataRoot(env, '', true)
        : (env.LOCALAPPDATA ?? env.APPDATA ?? env.XDG_CONFIG_HOME);
      return root ? joinPlatform(root, 'hmCodex') : undefined;
    }
    if (options.configDir) return resolvePlatform(options.configDir, true);
    return xdgPath(env, 'XDG_CONFIG_HOME', ['.config'], 'hmcodex', true);
  };

  const dataDir = () => {
    if (!portable) {
      const root = windowsDataRoot(env, dataOverride, windowsCli);
      return root ? joinPlatform(root, 'hmCodex') : undefined;
    }
    if (dataOverride) return resolvePlatform(dataOverride, true);
    return xdgPath(env, 'XDG_DATA_HOME', ['.local', 'share'], 'hmcodex', true);
  };

  const stateDir = () => {
    if (!portable) return dataDir();
    if (options.stateDir) return resolvePlatform(options.stateDir, true);
    return xdgPath(env, 'XDG_STATE_HOME', ['.local', 'state'], 'hmcodex', true);
  };

  const cacheDir = () => portable
    ? xdgPath(env, 'XDG_CACHE_HOME', ['.cache'], 'hmcodex', true)
    : dataDir();

  const logDir = () => {
    if (!portable) {
      const root = windowsCli
        ? windowsDataRoot(env, '', true)
        : (env.LOCALAPPDATA ?? env.APPDATA ?? env.XDG_CONFIG_HOME);
      return root ? joinPlatform(root, 'hmCodex', 'logs') : undefined;
    }
    const state = stateDir();
    return state ? joinPlatform(state, 'logs') : undefined;
  };

  const pluginDir = () => {
    const data = dataDir();
    return data ? joinPlatform(data, 'plugins') : undefined;
  };

  const skillsDir = () => {
    const data = dataDir();
    return data ? joinPlatform(data, 'skills') : undefined;
  };

  const councilsDir = () => {
    const data = dataDir();
    return data ? joinPlatform(data, 'councils') : undefined;
  };

  const modelConfigPath = () => {
    if (portable && configOverride) return resolvePlatform(configOverride, true);
    if (!portable) {
      const root = windowsCli
        ? windowsDataRoot(env, '', true)
        : (env.LOCALAPPDATA ?? env.APPDATA ?? env.XDG_CONFIG_HOME);
      return root ? joinPlatform(root, 'hmCodex', 'model-config.json') : undefined;
    }
    const dir = configDir();
    return dir ? joinPlatform(dir, 'model-config.json') : undefined;
  };

  const connectorsOverride = typeof options.connectorsConfigPath === 'string' && options.connectorsConfigPath.trim()
    ? options.connectorsConfigPath.trim()
    : (typeof env.DDA_CONNECTORS_CONFIG === 'string' ? env.DDA_CONNECTORS_CONFIG.trim() : '');

  const connectorsConfigPath = () => {
    if (connectorsOverride) return resolvePlatform(connectorsOverride, portable);
    const dir = configDir();
    return dir ? joinPlatform(dir, 'connectors.json') : undefined;
  };

  const connectorSecretsPath = () => {
    const dir = configDir();
    return dir ? joinPlatform(dir, 'connector-secrets.json') : undefined;
  };

  const wechatOverride = typeof options.wechatConfigPath === 'string' && options.wechatConfigPath.trim()
    ? options.wechatConfigPath.trim()
    : (typeof env.DDA_WECHAT_CONFIG === 'string' ? env.DDA_WECHAT_CONFIG.trim() : '');

  const wechatConfigPath = () => {
    if (wechatOverride) return resolvePlatform(wechatOverride, portable);
    const dir = configDir();
    return dir ? joinPlatform(dir, 'wechat.json') : undefined;
  };

  const wechatSecretsPath = () => {
    if (wechatOverride) {
      const dir = dirnamePlatform(wechatOverride, portable);
      return dir ? joinPlatform(dir, 'wechat-secrets.json') : undefined;
    }
    const dir = configDir();
    return dir ? joinPlatform(dir, 'wechat-secrets.json') : undefined;
  };

  const wechatStatePath = () => resolveStore('wechat-state.json');

  const superagentConfigOverride = typeof options.superagentConfigPath === 'string' && options.superagentConfigPath.trim()
    ? options.superagentConfigPath.trim()
    : (typeof env.DDA_SUPERAGENT_CONFIG === 'string' ? env.DDA_SUPERAGENT_CONFIG.trim() : '');

  const superagentConfigPath = () => {
    if (superagentConfigOverride) return resolvePlatform(superagentConfigOverride, portable);
    const dir = configDir();
    return dir ? joinPlatform(dir, 'superagent.json') : undefined;
  };

  const superagentDbOverride = typeof options.superagentDbPath === 'string' && options.superagentDbPath.trim()
    ? options.superagentDbPath.trim()
    : (typeof env.DDA_SUPERAGENT_DB === 'string' ? env.DDA_SUPERAGENT_DB.trim() : '');

  const superagentDbPath = () => {
    if (superagentDbOverride) return resolvePlatform(superagentDbOverride, portable);
    return resolveStore('superagent.sqlite');
  };

  const bothubConfigOverride = typeof options.bothubConfigPath === 'string' && options.bothubConfigPath.trim()
    ? options.bothubConfigPath.trim()
    : (typeof env.DDA_BOTHUB_CONFIG === 'string' ? env.DDA_BOTHUB_CONFIG.trim() : '');

  const bothubConfigPath = () => {
    if (bothubConfigOverride) return resolvePlatform(bothubConfigOverride, portable);
    const dir = configDir();
    return dir ? joinPlatform(dir, 'bothub.json') : undefined;
  };

  const bothubDbOverride = typeof options.bothubDbPath === 'string' && options.bothubDbPath.trim()
    ? options.bothubDbPath.trim()
    : (typeof env.DDA_BOTHUB_DB === 'string' ? env.DDA_BOTHUB_DB.trim() : '');

  const bothubDbPath = () => {
    if (bothubDbOverride) return resolvePlatform(bothubDbOverride, portable);
    return resolveStore('bothub.sqlite');
  };

  const resolveStore = (name) => {
    if (typeof name !== 'string' || !name.trim() || name.includes('\0') || name.includes('/') || name.includes('\\')) {
      throw new Error('STORE_NAME_INVALID');
    }
    const root = dataDir();
    return root ? joinPlatform(root, name) : undefined;
  };

  return {
    platform: requested || (portable ? LINUX_CLI_PLATFORM : 'windows-desktop'),
    configDir,
    dataDir,
    stateDir,
    cacheDir,
    logDir,
    pluginDir,
    skillsDir,
    councilsDir,
    modelConfigPath,
    connectorsConfigPath,
    connectorSecretsPath,
    wechatConfigPath,
    wechatSecretsPath,
    wechatStatePath,
    superagentConfigPath,
    superagentDbPath,
    bothubConfigPath,
    bothubDbPath,
    resolveStore
  };
}

export const resolveStoreFile = (name, env = process.env) => createPlatformPaths(env).resolveStore(name);

const WINDOWS_JOURNAL_IDENTITIES = new Set(['windows-cli', 'windows-desktop']);

const windowsLocalAppData = (env = process.env) => {
  const configured = typeof env.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
  if (configured) return configured;
  if (env.DDA_PLATFORM === 'windows-cli') {
    const profile = (typeof env.USERPROFILE === 'string' && env.USERPROFILE.trim())
      || (typeof env.HOME === 'string' && env.HOME.trim())
      || '';
    if (profile) return joinPlatform(profile, 'AppData', 'Local');
  }
  return undefined;
};

/**
 * Identity journal/session directory for windows-cli and windows-desktop.
 * Never the root `hmCodex\\kernel-effect-journal.json`. Missing LOCALAPPDATA
 * (and, for windows-cli only, a profile fallback) yields undefined so callers
 * report JOURNAL_UNAVAILABLE instead of sharing the other identity's file.
 */
export const windowsIdentityJournalFile = (env = process.env, fileName) => {
  const identity = typeof env.DDA_PLATFORM === 'string' ? env.DDA_PLATFORM.trim() : '';
  if (!WINDOWS_JOURNAL_IDENTITIES.has(identity)) return undefined;
  if (typeof fileName !== 'string' || !fileName.trim() || fileName.includes('/') || fileName.includes('\\')) return undefined;
  const root = windowsLocalAppData(env);
  if (!root) return undefined;
  return joinPlatform(root, 'hmCodex', 'journal', identity, fileName);
};

export const resolveKernelEffectJournalPath = (env = process.env, explicit) => {
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const identity = typeof env.DDA_PLATFORM === 'string' ? env.DDA_PLATFORM.trim() : '';
  if (WINDOWS_JOURNAL_IDENTITIES.has(identity)) {
    return windowsIdentityJournalFile(env, 'kernel-effect-journal.json');
  }
  return resolveStoreFile('kernel-effect-journal.json', env);
};

export const resolveKernelSessionPath = (env = process.env, explicit) => {
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const identity = typeof env.DDA_PLATFORM === 'string' ? env.DDA_PLATFORM.trim() : '';
  if (WINDOWS_JOURNAL_IDENTITIES.has(identity)) {
    return windowsIdentityJournalFile(env, 'kernel-session.json');
  }
  return resolveStoreFile('kernel-session.json', env);
};

/** Legacy root file. windows-cli may migrate it once; windows-desktop must not. */
export const legacyRootKernelEffectJournalPath = (env = process.env) => resolveStoreFile('kernel-effect-journal.json', env);

export async function ensurePlatformDirs(paths) {
  const directories = [paths.configDir(), paths.dataDir(), paths.stateDir(), paths.cacheDir(), paths.logDir(), paths.pluginDir()]
    .filter((dir) => typeof dir === 'string' && dir);
  for (const dir of directories) {
    let created = false;
    try {
      await stat(dir);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      created = true;
    }
    if (!created) continue;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') await chmod(dir, 0o700);
  }
  return directories;
}

export async function directoryPermission(dir) {
  if (!dir) return { exists: false };
  try {
    const info = await stat(dir);
    const mode = info.mode & 0o777;
    return { exists: true, directory: info.isDirectory(), mode, wide: (mode & 0o077) !== 0 };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false };
    return { exists: false, error: error?.code ?? 'STAT_FAILED' };
  }
}
