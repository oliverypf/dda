import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { createPlatformPaths } from './platform/paths.mjs';
import {
  redactConnectorSecrets,
  validatePublicConnectorUrl
} from './connector-store.mjs';

export const WECHAT_SCHEMA_VERSION = '1.0';
export const DEFAULT_WECHAT_ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com';
export const DEFAULT_WECHAT_POLLER_TTL_MS = 60_000;
export const MAX_WECHAT_SEEN_KEYS = 200;
export const MAX_WECHAT_RECENT_MESSAGES = 30;
export const MAX_WECHAT_ALLOWED_USERS = 64;
export const WECHAT_THREAD_MODES = Object.freeze(['reuse_thread', 'new_thread', 'superagent', 'bothub']);
export const WECHAT_REASONING_EFFORTS = Object.freeze(['auto', 'off', 'low', 'medium', 'high', 'max']);

export class WechatStoreError extends Error {
  constructor(code, message = '') {
    super(message ? `${code}:${message}` : code);
    this.name = 'WechatStoreError';
    this.code = code;
  }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export const defaultWechatConfigPath = (env = process.env) => createPlatformPaths(env).wechatConfigPath();
export const defaultWechatSecretsPath = (env = process.env) => createPlatformPaths(env).wechatSecretsPath();
export const defaultWechatStatePath = (env = process.env) => createPlatformPaths(env).wechatStatePath();

export const defaultWechatConfig = (nowMs = Date.now()) => ({
  schemaVersion: WECHAT_SCHEMA_VERSION,
  enabled: false,
  allowWrite: true,
  remoteApproval: true,
  baseUrl: DEFAULT_WECHAT_ILINK_BASE_URL,
  botId: '',
  ownerUserId: '',
  allowedUsers: [],
  workspacePath: '',
  unboundProject: true,
  threadMode: 'reuse_thread',
  model: '',
  reasoningEffort: 'auto',
  createdAtMs: nowMs,
  updatedAtMs: nowMs
});

export const defaultWechatState = () => ({
  schemaVersion: WECHAT_SCHEMA_VERSION,
  getUpdatesBuf: '',
  seenMessageKeys: [],
  userSessions: {},
  tokenExpired: false,
  lastPollAtMs: null,
  lastError: '',
  activePoller: null,
  recentMessages: []
});

function validateWechatBaseUrl(rawUrl, { allowPrivateHostsForTest = false } = {}) {
  const candidate = typeof rawUrl === 'string' && rawUrl.trim()
    ? rawUrl.trim()
    : DEFAULT_WECHAT_ILINK_BASE_URL;
  if (allowPrivateHostsForTest) {
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new WechatStoreError('WECHAT_CONFIG_INVALID', 'baseUrl is not a valid URL');
    }
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new WechatStoreError('WECHAT_CONFIG_INVALID', 'baseUrl must be http/https without embedded credentials');
    }
    return parsed.toString().replace(/\/+$/u, '');
  }
  try {
    return validatePublicConnectorUrl(candidate, 'baseUrl');
  } catch (error) {
    throw new WechatStoreError('WECHAT_URL_FORBIDDEN', error instanceof Error ? error.message : String(error));
  }
}

function normalizeStringList(raw, maxItems = MAX_WECHAT_ALLOWED_USERS) {
  if (raw === undefined || raw === null) return [];
  const items = Array.isArray(raw)
    ? raw
    : String(raw).split(/[,\n]/u);
  const unique = [];
  for (const item of items) {
    const clean = String(item ?? '').trim();
    if (!clean || clean.length > 160 || /[\u0000-\u001f\u007f]/u.test(clean)) continue;
    if (!unique.includes(clean)) unique.push(clean);
    if (unique.length >= maxItems) break;
  }
  return unique;
}

export function normalizeWechatConfig(raw, { nowMs = Date.now(), allowPrivateHostsForTest = false } = {}) {
  if (!isPlainObject(raw)) {
    return defaultWechatConfig(nowMs);
  }
  if (typeof raw.botToken === 'string' || typeof raw.token === 'string' || typeof raw.secret === 'string') {
    throw new WechatStoreError('WECHAT_SECRET_INLINE_FORBIDDEN', 'botToken must be stored in wechat-secrets.json, never wechat.json');
  }
  const baseUrl = validateWechatBaseUrl(raw.baseUrl, { allowPrivateHostsForTest });
  const workspacePath = typeof raw.workspacePath === 'string' ? raw.workspacePath.trim().slice(0, 1024) : '';
  const unboundProject = raw.unboundProject === undefined ? !workspacePath : Boolean(raw.unboundProject || !workspacePath);
  const threadMode = WECHAT_THREAD_MODES.includes(raw.threadMode) ? raw.threadMode : 'reuse_thread';
  const reasoningEffort = WECHAT_REASONING_EFFORTS.includes(raw.reasoningEffort) ? raw.reasoningEffort : 'auto';
  return {
    schemaVersion: WECHAT_SCHEMA_VERSION,
    enabled: raw.enabled === true,
    allowWrite: raw.allowWrite !== false,
    remoteApproval: raw.remoteApproval !== false,
    baseUrl,
    botId: typeof raw.botId === 'string' ? raw.botId.trim().slice(0, 160) : '',
    ownerUserId: typeof raw.ownerUserId === 'string' ? raw.ownerUserId.trim().slice(0, 160) : '',
    allowedUsers: normalizeStringList(raw.allowedUsers),
    workspacePath: unboundProject ? '' : workspacePath,
    unboundProject,
    threadMode,
    model: typeof raw.model === 'string' ? raw.model.trim().slice(0, 160) : '',
    reasoningEffort,
    createdAtMs: Number.isFinite(raw.createdAtMs) && raw.createdAtMs > 0 ? Math.floor(raw.createdAtMs) : nowMs,
    updatedAtMs: Number.isFinite(raw.updatedAtMs) && raw.updatedAtMs > 0 ? Math.floor(raw.updatedAtMs) : nowMs
  };
}

export function normalizeWechatState(raw) {
  if (!isPlainObject(raw)) return defaultWechatState();
  const userSessions = {};
  if (isPlainObject(raw.userSessions)) {
    for (const [userId, session] of Object.entries(raw.userSessions).slice(0, 128)) {
      if (!userId || !isPlainObject(session)) continue;
      userSessions[userId] = {
        ...(typeof session.threadId === 'string' && session.threadId.trim() ? { threadId: session.threadId.trim() } : {}),
        ...(typeof session.lastContextToken === 'string' && session.lastContextToken ? { lastContextToken: session.lastContextToken } : {}),
        ...(typeof session.typingTicket === 'string' && session.typingTicket ? { typingTicket: session.typingTicket } : {}),
        ...(Number.isFinite(session.typingTicketAtMs) ? { typingTicketAtMs: Math.floor(session.typingTicketAtMs) } : {}),
        ...(Number.isInteger(session.superagentTopicSeq) && session.superagentTopicSeq > 0 ? { superagentTopicSeq: session.superagentTopicSeq } : {}),
        ...(typeof session.superagentThreadKey === 'string' && session.superagentThreadKey.trim() ? { superagentThreadKey: session.superagentThreadKey.trim() } : {}),
        updatedAtMs: Number.isFinite(session.updatedAtMs) ? Math.floor(session.updatedAtMs) : 0
      };
    }
  }
  const activePoller = isPlainObject(raw.activePoller)
    && typeof raw.activePoller.owner === 'string'
    && Number.isFinite(raw.activePoller.leaseUntilMs)
    ? {
        owner: raw.activePoller.owner,
        pid: Number.isInteger(raw.activePoller.pid) ? raw.activePoller.pid : 0,
        leaseUntilMs: Math.floor(raw.activePoller.leaseUntilMs)
      }
    : null;
  return {
    schemaVersion: WECHAT_SCHEMA_VERSION,
    getUpdatesBuf: typeof raw.getUpdatesBuf === 'string' ? raw.getUpdatesBuf : '',
    seenMessageKeys: Array.isArray(raw.seenMessageKeys)
      ? raw.seenMessageKeys.filter((item) => typeof item === 'string' && item).slice(-MAX_WECHAT_SEEN_KEYS)
      : [],
    userSessions,
    tokenExpired: raw.tokenExpired === true,
    lastPollAtMs: Number.isFinite(raw.lastPollAtMs) ? Math.floor(raw.lastPollAtMs) : null,
    lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 400) : '',
    activePoller,
    recentMessages: Array.isArray(raw.recentMessages)
      ? raw.recentMessages.filter((item) => isPlainObject(item) && typeof item.id === 'string').slice(0, MAX_WECHAT_RECENT_MESSAGES)
      : []
  };
}

async function atomicWriteJson(filePath, payload, { secret = false } = {}) {
  if (!filePath) throw new WechatStoreError('WECHAT_STORAGE_UNAVAILABLE', 'storage path unavailable');
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  try {
    await writeFile(tempPath, text, { encoding: 'utf8', mode: secret ? 0o600 : 0o644 });
    if (secret && process.platform !== 'win32') {
      await chmod(tempPath, 0o600).catch(() => {});
    }
    await rename(tempPath, filePath);
    if (secret && process.platform !== 'win32') {
      await chmod(filePath, 0o600).catch(() => {});
    }
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function readJsonOrDefault(filePath, fallbackFactory, errorCode) {
  if (!filePath) return fallbackFactory();
  let rawText;
  try {
    rawText = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return fallbackFactory();
    throw new WechatStoreError(errorCode, error?.message ?? 'read failed');
  }
  try {
    return JSON.parse(rawText);
  } catch {
    throw new WechatStoreError(errorCode, `invalid JSON in ${filePath}`);
  }
}

export async function loadWechatConfig(configPath = defaultWechatConfigPath(), options = {}) {
  const parsed = await readJsonOrDefault(configPath, () => defaultWechatConfig(), 'WECHAT_CONFIG_READ_FAILED');
  return normalizeWechatConfig(parsed, options);
}

export async function saveWechatConfig(config, configPath = defaultWechatConfigPath(), options = {}) {
  const normalized = normalizeWechatConfig(config, options);
  await atomicWriteJson(configPath, normalized, { secret: false });
  return normalized;
}

export async function updateWechatConfig(patch = {}, configPath = defaultWechatConfigPath(), options = {}) {
  const existing = await loadWechatConfig(configPath, options);
  const merged = {
    ...existing,
    ...patch,
    updatedAtMs: Date.now()
  };
  return saveWechatConfig(merged, configPath, options);
}

export async function loadWechatBotSecret(secretsPath = defaultWechatSecretsPath()) {
  const parsed = await readJsonOrDefault(secretsPath, () => ({}), 'WECHAT_SECRETS_READ_FAILED');
  const token = isPlainObject(parsed) && typeof parsed.botToken === 'string' ? parsed.botToken.trim() : '';
  return token;
}

export async function saveWechatBotSecret(botToken, secretsPath = defaultWechatSecretsPath()) {
  const clean = typeof botToken === 'string' ? botToken.trim() : '';
  if (!clean || clean.includes('\0') || clean.length > 4096) {
    throw new WechatStoreError('WECHAT_TOKEN_INVALID', 'botToken must be a non-empty bounded string');
  }
  await atomicWriteJson(secretsPath, {
    schemaVersion: WECHAT_SCHEMA_VERSION,
    botToken: clean,
    updatedAtMs: Date.now()
  }, { secret: true });
  return { stored: true };
}

export async function clearWechatBotSecret(secretsPath = defaultWechatSecretsPath()) {
  if (!secretsPath) return { deleted: false };
  await rm(secretsPath, { force: true }).catch(() => {});
  return { deleted: true };
}

export async function resolveWechatBotToken({
  secretsPath = defaultWechatSecretsPath(),
  env = process.env
} = {}) {
  const stored = await loadWechatBotSecret(secretsPath).catch(() => '');
  if (stored) return { token: stored, source: 'store' };
  const fromEnv = typeof env?.DDA_WECHAT_BOT_TOKEN === 'string' ? env.DDA_WECHAT_BOT_TOKEN.trim() : '';
  if (fromEnv) return { token: fromEnv, source: 'env' };
  return { token: '', source: 'none' };
}

export async function loadWechatState(statePath = defaultWechatStatePath()) {
  const parsed = await readJsonOrDefault(statePath, () => defaultWechatState(), 'WECHAT_STATE_READ_FAILED');
  return normalizeWechatState(parsed);
}

export async function saveWechatState(state, statePath = defaultWechatStatePath()) {
  const normalized = normalizeWechatState(state);
  await atomicWriteJson(statePath, normalized, { secret: false });
  return normalized;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export async function claimWechatPollerLease({
  statePath = defaultWechatStatePath(),
  owner = 'cli-daemon',
  pid = process.pid,
  ttlMs = DEFAULT_WECHAT_POLLER_TTL_MS,
  nowMs = Date.now()
} = {}) {
  const state = await loadWechatState(statePath);
  const current = state.activePoller;
  const isSameHolder = current && current.owner === owner && current.pid === pid;
  const leaseActive = current && current.leaseUntilMs > nowMs && (current.pid === 0 || isProcessAlive(current.pid));
  if (leaseActive && !isSameHolder) {
    return { acquired: false, holder: current, state };
  }
  state.activePoller = {
    owner: String(owner || 'cli-daemon'),
    pid: Number.isInteger(pid) ? pid : 0,
    leaseUntilMs: nowMs + Math.max(5_000, ttlMs)
  };
  await saveWechatState(state, statePath);
  return { acquired: true, holder: state.activePoller, state };
}

export async function releaseWechatPollerLease({
  statePath = defaultWechatStatePath(),
  owner = 'cli-daemon',
  pid = process.pid
} = {}) {
  const state = await loadWechatState(statePath);
  if (!state.activePoller) return { released: false };
  if (state.activePoller.owner === owner && state.activePoller.pid === pid) {
    state.activePoller = null;
    await saveWechatState(state, statePath);
    return { released: true };
  }
  return { released: false };
}

export function appendWechatRecentMessage(state, entry, secretValues = []) {
  const safePreview = redactConnectorSecrets(String(entry.preview ?? ''), secretValues).slice(0, 200);
  const safeError = entry.error
    ? redactConnectorSecrets(String(entry.error), secretValues).slice(0, 240)
    : undefined;
  const record = {
    id: String(entry.id || `wx-${Date.now()}-${randomUUID().slice(0, 8)}`),
    direction: entry.direction === 'OUT' ? 'OUT' : 'IN',
    status: entry.status ?? 'RECEIVED',
    userId: String(entry.userId ?? ''),
    preview: safePreview,
    atMs: Number.isFinite(entry.atMs) ? Math.floor(entry.atMs) : Date.now(),
    ...(entry.threadId ? { threadId: String(entry.threadId) } : {}),
    ...(entry.runId ? { runId: String(entry.runId) } : {}),
    ...(safeError ? { error: safeError } : {})
  };
  state.recentMessages = [record, ...(state.recentMessages ?? [])].slice(0, MAX_WECHAT_RECENT_MESSAGES);
  return record;
}

export function rememberWechatMessageKey(state, key) {
  if (!key) return false;
  if (!Array.isArray(state.seenMessageKeys)) state.seenMessageKeys = [];
  if (state.seenMessageKeys.includes(key)) return false;
  state.seenMessageKeys.push(key);
  if (state.seenMessageKeys.length > MAX_WECHAT_SEEN_KEYS) {
    state.seenMessageKeys = state.seenMessageKeys.slice(-MAX_WECHAT_SEEN_KEYS);
  }
  return true;
}

export function toSanitizedWechatView(config, state, tokenInfo, nowMs = Date.now()) {
  const activePoller = state.activePoller && state.activePoller.leaseUntilMs > nowMs
    ? {
        owner: state.activePoller.owner,
        pid: state.activePoller.pid,
        leaseUntilMs: state.activePoller.leaseUntilMs
      }
    : null;
  const sessionSummary = {};
  for (const [userId, session] of Object.entries(state.userSessions ?? {})) {
    sessionSummary[userId] = {
      ...(session.threadId ? { threadId: session.threadId } : {}),
      hasContextToken: Boolean(session.lastContextToken),
      updatedAtMs: session.updatedAtMs ?? 0
    };
  }
  return {
    config: {
      enabled: config.enabled === true,
      allowWrite: config.allowWrite !== false,
      remoteApproval: config.remoteApproval !== false,
      baseUrl: config.baseUrl,
      botId: config.botId,
      ownerUserId: config.ownerUserId,
      allowedUsers: [...(config.allowedUsers ?? [])],
      workspacePath: config.workspacePath,
      unboundProject: config.unboundProject !== false,
      threadMode: config.threadMode,
      model: config.model,
      reasoningEffort: config.reasoningEffort,
      createdAtMs: config.createdAtMs,
      updatedAtMs: config.updatedAtMs
    },
    state: {
      bound: Boolean(tokenInfo?.token && (config.ownerUserId || config.botId)),
      hasToken: Boolean(tokenInfo?.token),
      tokenSource: tokenInfo?.source ?? 'none',
      tokenExpired: state.tokenExpired === true,
      lastPollAtMs: state.lastPollAtMs ?? null,
      lastError: state.lastError ?? '',
      activePoller,
      userSessions: sessionSummary,
      recentMessages: (state.recentMessages ?? []).slice(0, MAX_WECHAT_RECENT_MESSAGES)
    }
  };
}
