import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { dirname } from 'node:path';
import { createPlatformPaths } from './platform/paths.mjs';
import { isPrivateNetworkAddress } from './runtime-safety-monitor.mjs';
import { redactText } from './platform/environment-policy.mjs';

export const CONNECTOR_SCHEMA_VERSION = '1.0';
export const CONNECTOR_TYPES = Object.freeze(['github', 'http', 'mcp']);
export const CONNECTOR_AUTH_TYPES = Object.freeze(['none', 'bearer', 'header', 'basic']);
export const MCP_TRANSPORTS = Object.freeze(['stdio', 'http']);

export const MAX_CONNECTORS = 32;
export const MAX_CONNECTOR_NAME_CHARS = 80;
export const MAX_CONNECTOR_DESCRIPTION_CHARS = 400;
export const MAX_CONNECTOR_HEADERS = 16;
export const MAX_CONNECTOR_ENV = 16;
export const MAX_CONNECTOR_TOOLS = 64;
export const MAX_SECRET_BYTES = 8 * 1024;

const CONNECTOR_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/u;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
const SECRET_REF_PATTERN = /^(?:env:[A-Za-z_][A-Za-z0-9_]{0,127}|store:[a-z0-9][a-z0-9._-]{0,63})$/u;
const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,120}$/u;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
const GITHUB_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const SECRET_KEY_PATTERN = /(?:key|token|secret|password|credential|authorization)/iu;
const RESERVED_HEADER_NAMES = new Set(['authorization', 'host', 'content-length', 'transfer-encoding', 'connection']);

export class ConnectorStoreError extends Error {
  constructor(code, message = '') {
    super(message ? `${code}:${message}` : code);
    this.name = 'ConnectorStoreError';
    this.code = code;
  }
}

export const CONNECTOR_TEMPLATES = Object.freeze([
  Object.freeze({
    templateId: 'github',
    id: 'github',
    name: 'GitHub',
    description: '查询 GitHub 仓库、Issue 与搜索问题；开启写权限后可在人工审批下创建 Issue 或发表评论。',
    type: 'github',
    baseUrl: 'https://api.github.com',
    defaultOwner: '',
    defaultRepo: '',
    auth: Object.freeze({ type: 'bearer', secretRef: 'env:GITHUB_TOKEN' }),
    allowWrite: true
  }),
  Object.freeze({
    templateId: 'http-rest',
    id: 'rest-api',
    name: '通用 REST API',
    description: '连接任意公开 HTTPS/HTTP REST 接口，支持只读 GET 查询及审批后的 POST/PUT/PATCH/DELETE 写入。',
    type: 'http',
    baseUrl: 'https://api.example.com',
    healthPath: '/',
    auth: Object.freeze({ type: 'bearer', secretRef: 'env:API_TOKEN' }),
    allowWrite: false
  }),
  Object.freeze({
    templateId: 'webhook',
    id: 'webhook',
    name: 'Webhook 通知推送',
    description: '接入飞书、钉钉、企业微信或 Slack 等自定义 Webhook 机器人，发送消息前强制经过人工审批。',
    type: 'http',
    baseUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook',
    healthPath: '',
    auth: Object.freeze({ type: 'none' }),
    allowWrite: true
  }),
  Object.freeze({
    templateId: 'mcp-http',
    id: 'remote-mcp',
    name: '远程 MCP 连接器',
    description: '通过 Streamable HTTP 协议连接外部 MCP 服务，支持 Bearer/Header 认证与读写分离治理。',
    type: 'mcp',
    transport: 'http',
    url: 'https://mcp.example.com/mcp',
    auth: Object.freeze({ type: 'bearer', secretRef: 'env:MCP_API_TOKEN' }),
    readOnlyTools: Object.freeze([]),
    allowWrite: false
  }),
  Object.freeze({
    templateId: 'mcp-stdio',
    id: 'local-mcp',
    name: '本地 MCP 连接器',
    description: '通过 Stdio 子进程运行本地 MCP Server，支持隔离环境变量与凭据映射，写工具默认需人工审批。',
    type: 'mcp',
    transport: 'stdio',
    command: 'npx',
    args: Object.freeze(['-y', '@modelcontextprotocol/server-everything']),
    env: Object.freeze({}),
    secretEnv: Object.freeze({}),
    readOnlyTools: Object.freeze([]),
    allowWrite: false
  }),
  Object.freeze({
    templateId: 'deveco-mcp',
    id: 'deveco-mcp',
    name: '鸿蒙 DevEco MCP（语法检查）',
    description: '通过 devecocli serve mcp 启动本地 HarmonyOS MCP 服务，为智能体提供 ArkTS / C++ 只读语法检查（check）能力。',
    type: 'mcp',
    transport: 'stdio',
    command: 'devecocli',
    args: Object.freeze(['serve', 'mcp']),
    env: Object.freeze({}),
    secretEnv: Object.freeze({}),
    readOnlyTools: Object.freeze(['check']),
    allowWrite: false
  })
]);

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export const defaultConnectorsConfigPath = (env = process.env) => createPlatformPaths(env).connectorsConfigPath();
export const defaultConnectorSecretsPath = (env = process.env) => createPlatformPaths(env).connectorSecretsPath();

export function isForbiddenConnectorHost(host) {
  const normalized = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/gu, '');
  if (!normalized) return true;
  if (
    normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized.endsWith('.local')
    || normalized.endsWith('.internal')
    || normalized === 'metadata.google.internal'
  ) {
    return true;
  }
  if (isPrivateNetworkAddress(normalized)) return true;
  if (isIP(normalized) === 4) {
    const octets = normalized.split('.').map(Number);
    return octets[0] === 0
      || octets[0] === 10
      || octets[0] === 127
      || (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127)
      || (octets[0] === 169 && octets[1] === 254)
      || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
      || (octets[0] === 192 && octets[1] === 168);
  }
  if (isIP(normalized) === 6) {
    return normalized === '::'
      || normalized === '::1'
      || normalized.startsWith('fc')
      || normalized.startsWith('fd')
      || normalized.startsWith('fe8')
      || normalized.startsWith('fe9')
      || normalized.startsWith('fea')
      || normalized.startsWith('feb');
  }
  return false;
}

export function validateConnectorId(rawId) {
  const id = typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
  if (!CONNECTOR_ID_PATTERN.test(id)) {
    throw new ConnectorStoreError(
      'CONNECTOR_ID_INVALID',
      'connector id must match /^[a-z0-9][a-z0-9._-]{0,47}$/'
    );
  }
  return id;
}

export function validatePublicConnectorUrl(rawUrl, field = 'url') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.trim().length > 2000) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${field} must be a valid URL`);
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${field} is not a valid URL`);
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${field} must use https or http`);
  }
  if (parsed.username || parsed.password) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${field} must not embed credentials`);
  }
  if (isForbiddenConnectorHost(parsed.hostname)) {
    throw new ConnectorStoreError('CONNECTOR_URL_FORBIDDEN', `${field} host "${parsed.hostname}" is not allowed`);
  }
  return parsed.toString().replace(/\/+$/u, '');
}

const normalizeOptionalString = (value, field, maxLen) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.includes('\0') || value.trim().length > maxLen) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${field} is invalid`);
  }
  const trimmed = value.trim();
  return trimmed || undefined;
};

const normalizeHeaders = (raw) => {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'headers must be an object');
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_CONNECTOR_HEADERS) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'too many headers');
  }
  const headers = {};
  for (const [key, value] of entries) {
    const k = String(key).trim();
    if (!HEADER_NAME_PATTERN.test(k) || RESERVED_HEADER_NAMES.has(k.toLowerCase()) || SECRET_KEY_PATTERN.test(k)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `header "${k}" is invalid or must use auth.secretRef`);
    }
    if (typeof value !== 'string' || value.length > 2048 || /[\r\n\0]/u.test(value)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `header "${k}" value is invalid`);
    }
    headers[k] = value;
  }
  return headers;
};

const normalizeStaticEnv = (raw) => {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'env must be an object');
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_CONNECTOR_ENV) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'too many env entries');
  }
  const env = {};
  for (const [key, value] of entries) {
    if (!ENV_NAME_PATTERN.test(key) || SECRET_KEY_PATTERN.test(key)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `env "${key}" is invalid or must use secretEnv`);
    }
    if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `env "${key}" value is invalid`);
    }
    env[key] = value;
  }
  return env;
};

const normalizeSecretEnv = (raw) => {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'secretEnv must be an object');
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_CONNECTOR_ENV) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'too many secretEnv entries');
  }
  const secretEnv = {};
  for (const [key, ref] of entries) {
    if (!ENV_NAME_PATTERN.test(key)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `secretEnv key "${key}" is invalid`);
    }
    const normalizedRef = typeof ref === 'string' ? ref.trim() : '';
    if (!SECRET_REF_PATTERN.test(normalizedRef)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `secretEnv "${key}" must reference env:<VAR> or store:<id>`);
    }
    secretEnv[key] = normalizedRef;
  }
  return secretEnv;
};

export function normalizeAuthConfig(raw) {
  if (raw === undefined || raw === null) return { type: 'none' };
  if (!isPlainObject(raw)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'auth must be an object');
  }
  const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : 'none';
  if (!CONNECTOR_AUTH_TYPES.includes(type)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `unsupported auth type "${type}"`);
  }
  if (type === 'none') return { type: 'none' };
  if (typeof raw.value === 'string' || typeof raw.secret === 'string' || typeof raw.token === 'string') {
    throw new ConnectorStoreError('CONNECTOR_SECRET_INLINE_FORBIDDEN', 'raw secrets cannot be stored in connectors.json; use secretRef');
  }
  const secretRef = typeof raw.secretRef === 'string' ? raw.secretRef.trim() : '';
  if (secretRef && !SECRET_REF_PATTERN.test(secretRef)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'auth.secretRef must be env:<VAR> or store:<id>');
  }
  const result = { type, ...(secretRef ? { secretRef } : {}) };
  if (type === 'header') {
    const headerName = typeof raw.headerName === 'string' ? raw.headerName.trim() : '';
    if (!HEADER_NAME_PATTERN.test(headerName) || RESERVED_HEADER_NAMES.has(headerName.toLowerCase())) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'auth.headerName is required and must be a valid HTTP header name');
    }
    result.headerName = headerName;
  }
  return result;
}

const normalizeToolList = (raw, field) => {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_CONNECTOR_TOOLS) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${field} must be an array of at most ${MAX_CONNECTOR_TOOLS} tool names`);
  }
  const unique = [];
  for (const item of raw) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (!TOOL_NAME_PATTERN.test(text)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${field} contains invalid tool name "${item}"`);
    }
    if (!unique.includes(text)) unique.push(text);
  }
  return unique;
};

export function normalizeConnectorRecord(raw, { nowMs = Date.now() } = {}) {
  if (!isPlainObject(raw)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'connector record must be an object');
  }
  const id = validateConnectorId(raw.id);
  const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
  if (!CONNECTOR_TYPES.includes(type)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `unsupported connector type "${type}"`);
  }
  const name = normalizeOptionalString(raw.name, 'name', MAX_CONNECTOR_NAME_CHARS) ?? id;
  const description = normalizeOptionalString(raw.description, 'description', MAX_CONNECTOR_DESCRIPTION_CHARS) ?? '';
  const enabled = raw.enabled !== false;
  const allowWrite = raw.allowWrite === true;
  const allowedTools = normalizeToolList(raw.allowedTools, 'allowedTools');
  const createdAtMs = Number.isFinite(raw.createdAtMs) && raw.createdAtMs > 0 ? Math.floor(raw.createdAtMs) : nowMs;
  const updatedAtMs = Number.isFinite(raw.updatedAtMs) && raw.updatedAtMs > 0 ? Math.floor(raw.updatedAtMs) : nowMs;

  if (type === 'github') {
    const baseUrl = validatePublicConnectorUrl(raw.baseUrl ?? 'https://api.github.com', 'baseUrl');
    const defaultOwner = normalizeOptionalString(raw.defaultOwner, 'defaultOwner', 100);
    if (defaultOwner && !GITHUB_SLUG_PATTERN.test(defaultOwner)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'defaultOwner is invalid');
    }
    const defaultRepo = normalizeOptionalString(raw.defaultRepo, 'defaultRepo', 100);
    if (defaultRepo && !GITHUB_SLUG_PATTERN.test(defaultRepo)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'defaultRepo is invalid');
    }
    const auth = normalizeAuthConfig(raw.auth ?? { type: 'bearer', secretRef: 'env:GITHUB_TOKEN' });
    return {
      id,
      name,
      description,
      type,
      enabled,
      baseUrl,
      ...(defaultOwner ? { defaultOwner } : {}),
      ...(defaultRepo ? { defaultRepo } : {}),
      auth,
      allowWrite,
      ...(allowedTools.length ? { allowedTools } : {}),
      createdAtMs,
      updatedAtMs
    };
  }

  if (type === 'http') {
    const baseUrl = validatePublicConnectorUrl(raw.baseUrl, 'baseUrl');
    const headers = normalizeHeaders(raw.headers);
    const healthPath = normalizeOptionalString(raw.healthPath, 'healthPath', 512);
    if (healthPath && (!healthPath.startsWith('/') || /[\s\r\n]/u.test(healthPath))) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'healthPath must start with "/"');
    }
    const auth = normalizeAuthConfig(raw.auth);
    return {
      id,
      name,
      description,
      type,
      enabled,
      baseUrl,
      ...(healthPath ? { healthPath } : {}),
      ...(Object.keys(headers).length ? { headers } : {}),
      auth,
      allowWrite,
      ...(allowedTools.length ? { allowedTools } : {}),
      createdAtMs,
      updatedAtMs
    };
  }

  // type === 'mcp'
  const transport = typeof raw.transport === 'string' ? raw.transport.trim().toLowerCase() : '';
  if (!MCP_TRANSPORTS.includes(transport)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'mcp connector requires transport "stdio" or "http"');
  }
  const readOnlyTools = normalizeToolList(raw.readOnlyTools, 'readOnlyTools');
  if (transport === 'stdio') {
    const command = normalizeOptionalString(raw.command, 'command', 512);
    if (!command) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'mcp stdio connector requires command');
    }
    const args = raw.args === undefined ? [] : raw.args;
    if (!Array.isArray(args) || args.length > 64 || args.some((item) => typeof item !== 'string' || item.length > 512 || item.includes('\0'))) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'mcp stdio args must be an array of short strings');
    }
    const cwd = normalizeOptionalString(raw.cwd, 'cwd', 512);
    const env = normalizeStaticEnv(raw.env);
    const secretEnv = normalizeSecretEnv(raw.secretEnv);
    return {
      id,
      name,
      description,
      type,
      enabled,
      transport,
      command,
      args: [...args],
      ...(cwd ? { cwd } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      ...(Object.keys(secretEnv).length ? { secretEnv } : {}),
      readOnlyTools,
      allowWrite,
      ...(allowedTools.length ? { allowedTools } : {}),
      createdAtMs,
      updatedAtMs
    };
  }

  const url = validatePublicConnectorUrl(raw.url, 'url');
  const headers = normalizeHeaders(raw.headers);
  const auth = normalizeAuthConfig(raw.auth);
  return {
    id,
    name,
    description,
    type,
    enabled,
    transport,
    url,
    ...(Object.keys(headers).length ? { headers } : {}),
    auth,
    readOnlyTools,
    allowWrite,
    ...(allowedTools.length ? { allowedTools } : {}),
    createdAtMs,
    updatedAtMs
  };
}

export function validateConnectorsConfig(raw) {
  if (!isPlainObject(raw)) {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'connectors config must be a JSON object');
  }
  const rawList = raw.connectors ?? [];
  if (!Array.isArray(rawList) || rawList.length > MAX_CONNECTORS) {
    throw new ConnectorStoreError('CONNECTOR_LIMIT_EXCEEDED', `at most ${MAX_CONNECTORS} connectors are allowed`);
  }
  const connectors = rawList.map((entry) => normalizeConnectorRecord(entry));
  const ids = new Set();
  for (const item of connectors) {
    if (ids.has(item.id)) {
      throw new ConnectorStoreError('CONNECTOR_DUPLICATE', `duplicate connector id "${item.id}"`);
    }
    ids.add(item.id);
  }
  return {
    schemaVersion: CONNECTOR_SCHEMA_VERSION,
    connectors
  };
}

async function atomicWriteJson(filePath, payload, { secret = false } = {}) {
  if (!filePath) throw new ConnectorStoreError('CONNECTOR_STORAGE_UNAVAILABLE', 'storage path unavailable');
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

export async function loadConnectorsConfig(configPath = defaultConnectorsConfigPath()) {
  if (!configPath) return { schemaVersion: CONNECTOR_SCHEMA_VERSION, connectors: [] };
  let rawText;
  try {
    rawText = await readFile(configPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { schemaVersion: CONNECTOR_SCHEMA_VERSION, connectors: [] };
    }
    throw new ConnectorStoreError('CONNECTOR_CONFIG_READ_FAILED', error?.message ?? 'read failed');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', 'invalid JSON in connectors config');
  }
  return validateConnectorsConfig(parsed);
}

export async function saveConnectorsConfig(config, configPath = defaultConnectorsConfigPath()) {
  const validated = validateConnectorsConfig(config);
  await atomicWriteJson(configPath, validated, { secret: false });
  return validated;
}

export async function loadConnectorSecrets(secretsPath = defaultConnectorSecretsPath()) {
  if (!secretsPath) return {};
  let rawText;
  try {
    rawText = await readFile(secretsPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw new ConnectorStoreError('CONNECTOR_SECRETS_READ_FAILED', error?.message ?? 'read failed');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ConnectorStoreError('CONNECTOR_SECRETS_INVALID', 'invalid JSON in connector secrets');
  }
  const map = isPlainObject(parsed?.secrets) ? parsed.secrets : (isPlainObject(parsed) ? parsed : null);
  if (!map) return {};
  const result = {};
  for (const [key, value] of Object.entries(map)) {
    if (CONNECTOR_ID_PATTERN.test(key) && typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= MAX_SECRET_BYTES) {
      result[key] = value;
    }
  }
  return result;
}

export async function setConnectorSecret(secretKey, secretValue, secretsPath = defaultConnectorSecretsPath()) {
  const key = validateConnectorId(secretKey);
  if (typeof secretValue !== 'string' || !secretValue.trim() || secretValue.includes('\0') || Buffer.byteLength(secretValue, 'utf8') > MAX_SECRET_BYTES) {
    throw new ConnectorStoreError('CONNECTOR_SECRET_INVALID', 'secret value must be a non-empty bounded string');
  }
  const secrets = await loadConnectorSecrets(secretsPath);
  secrets[key] = secretValue.trim();
  await atomicWriteJson(secretsPath, { schemaVersion: CONNECTOR_SCHEMA_VERSION, secrets }, { secret: true });
  return { key, stored: true };
}

export async function deleteConnectorSecret(secretKey, secretsPath = defaultConnectorSecretsPath()) {
  const key = validateConnectorId(secretKey);
  const secrets = await loadConnectorSecrets(secretsPath);
  const existed = Object.prototype.hasOwnProperty.call(secrets, key);
  if (existed) {
    delete secrets[key];
    await atomicWriteJson(secretsPath, { schemaVersion: CONNECTOR_SCHEMA_VERSION, secrets }, { secret: true });
  }
  return { key, deleted: existed };
}

export function resolveSecretRef(secretRef, { env = process.env, secrets = {} } = {}) {
  if (typeof secretRef !== 'string' || !secretRef.trim()) return undefined;
  const trimmed = secretRef.trim();
  if (trimmed.startsWith('env:')) {
    const varName = trimmed.slice('env:'.length);
    if (!ENV_NAME_PATTERN.test(varName)) return undefined;
    const val = env?.[varName];
    return typeof val === 'string' && val.trim() ? val.trim() : undefined;
  }
  if (trimmed.startsWith('store:')) {
    const key = trimmed.slice('store:'.length);
    if (!CONNECTOR_ID_PATTERN.test(key)) return undefined;
    const val = secrets?.[key];
    return typeof val === 'string' && val.trim() ? val.trim() : undefined;
  }
  return undefined;
}

export function connectorSecretStatus(connector, { env = process.env, secrets = {} } = {}) {
  if (connector.type === 'mcp' && connector.transport === 'stdio') {
    const entries = Object.entries(connector.secretEnv ?? {});
    if (entries.length === 0) return { required: false, status: 'none', hasSecret: false, missingRefs: [] };
    const missingRefs = entries
      .filter(([, ref]) => !resolveSecretRef(ref, { env, secrets }))
      .map(([, ref]) => ref);
    return {
      required: true,
      status: missingRefs.length === 0 ? 'configured' : 'missing',
      hasSecret: missingRefs.length === 0,
      missingRefs
    };
  }
  const auth = connector.auth ?? { type: 'none' };
  if (auth.type === 'none') {
    return { required: false, status: 'none', hasSecret: false, missingRefs: [] };
  }
  if (!auth.secretRef) {
    return { required: true, status: 'missing', hasSecret: false, missingRefs: [] };
  }
  const resolved = resolveSecretRef(auth.secretRef, { env, secrets });
  return {
    required: true,
    status: resolved ? 'configured' : 'missing',
    hasSecret: Boolean(resolved),
    missingRefs: resolved ? [] : [auth.secretRef]
  };
}

export function collectConnectorEnvVarNames(config) {
  const names = [];
  const connectors = Array.isArray(config?.connectors) ? config.connectors : [];
  for (const connector of connectors) {
    if (connector?.enabled === false) continue;
    const authRef = connector?.auth?.secretRef;
    if (typeof authRef === 'string' && authRef.startsWith('env:')) {
      const name = authRef.slice('env:'.length);
      if (ENV_NAME_PATTERN.test(name)) names.push(name);
    }
    if (isPlainObject(connector?.secretEnv)) {
      for (const ref of Object.values(connector.secretEnv)) {
        if (typeof ref === 'string' && ref.startsWith('env:')) {
          const name = ref.slice('env:'.length);
          if (ENV_NAME_PATTERN.test(name)) names.push(name);
        }
      }
    }
  }
  return [...new Set(names)];
}

export function redactConnectorSecrets(text, secretValues = []) {
  let output = String(text ?? '');
  for (const secret of secretValues) {
    if (typeof secret !== 'string' || secret.length < 4) continue;
    if (output.includes(secret)) {
      output = output.split(secret).join('[REDACTED]');
    }
    try {
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret && encoded.length >= 4 && output.includes(encoded)) {
        output = output.split(encoded).join('[REDACTED]');
      }
    } catch {
      // ignore invalid surrogate sequences
    }
  }
  return redactText(output);
}

export function toSanitizedConnectorView(connector, { env = process.env, secrets = {} } = {}) {
  const secretState = connectorSecretStatus(connector, { env, secrets });
  return {
    ...structuredClone(connector),
    secretStatus: secretState.status,
    hasSecret: secretState.hasSecret,
    missingSecretRefs: secretState.missingRefs
  };
}

export async function listConnectors({
  configPath = defaultConnectorsConfigPath(),
  secretsPath = defaultConnectorSecretsPath(),
  env = process.env,
  includeDisabled = true
} = {}) {
  const [config, secrets] = await Promise.all([
    loadConnectorsConfig(configPath),
    loadConnectorSecrets(secretsPath)
  ]);
  return config.connectors
    .filter((item) => includeDisabled || item.enabled !== false)
    .map((item) => toSanitizedConnectorView(item, { env, secrets }));
}

export async function getConnector(connectorId, {
  configPath = defaultConnectorsConfigPath(),
  secretsPath = defaultConnectorSecretsPath(),
  env = process.env
} = {}) {
  const id = validateConnectorId(connectorId);
  const [config, secrets] = await Promise.all([
    loadConnectorsConfig(configPath),
    loadConnectorSecrets(secretsPath)
  ]);
  const found = config.connectors.find((item) => item.id === id);
  return found ? toSanitizedConnectorView(found, { env, secrets }) : undefined;
}

export async function createConnector(input, {
  configPath = defaultConnectorsConfigPath(),
  secretsPath = defaultConnectorSecretsPath(),
  env = process.env,
  overwrite = false,
  secretValue
} = {}) {
  const nowMs = Date.now();
  const config = await loadConnectorsConfig(configPath);
  const draft = { ...input };
  const normalizedId = validateConnectorId(draft.id);
  if (typeof secretValue === 'string' && secretValue.trim()) {
    await setConnectorSecret(normalizedId, secretValue, secretsPath);
    if (draft.type !== 'mcp' || draft.transport === 'http') {
      const authType = draft.auth?.type && draft.auth.type !== 'none' ? draft.auth.type : 'bearer';
      draft.auth = { ...(draft.auth ?? {}), type: authType, secretRef: `store:${normalizedId}` };
    }
  }
  const normalized = normalizeConnectorRecord({ ...draft, createdAtMs: nowMs, updatedAtMs: nowMs }, { nowMs });
  const existingIndex = config.connectors.findIndex((item) => item.id === normalized.id);
  if (existingIndex >= 0 && !overwrite) {
    throw new ConnectorStoreError('CONNECTOR_ALREADY_EXISTS', `connector "${normalized.id}" already exists`);
  }
  if (existingIndex < 0 && config.connectors.length >= MAX_CONNECTORS) {
    throw new ConnectorStoreError('CONNECTOR_LIMIT_EXCEEDED', `at most ${MAX_CONNECTORS} connectors are allowed`);
  }
  const nextConnectors = [...config.connectors];
  if (existingIndex >= 0) {
    nextConnectors[existingIndex] = {
      ...normalized,
      createdAtMs: config.connectors[existingIndex].createdAtMs ?? nowMs,
      updatedAtMs: nowMs
    };
  } else {
    nextConnectors.push(normalized);
  }
  await saveConnectorsConfig({ schemaVersion: CONNECTOR_SCHEMA_VERSION, connectors: nextConnectors }, configPath);
  const secrets = await loadConnectorSecrets(secretsPath);
  return {
    connector: toSanitizedConnectorView(nextConnectors.find((item) => item.id === normalized.id), { env, secrets }),
    overwritten: existingIndex >= 0
  };
}

export async function updateConnector(connectorId, patch, {
  configPath = defaultConnectorsConfigPath(),
  secretsPath = defaultConnectorSecretsPath(),
  env = process.env,
  secretValue,
  clearSecret = false
} = {}) {
  const id = validateConnectorId(connectorId);
  const config = await loadConnectorsConfig(configPath);
  const index = config.connectors.findIndex((item) => item.id === id);
  if (index < 0) {
    throw new ConnectorStoreError('CONNECTOR_NOT_FOUND', `connector "${id}" not found`);
  }
  const existing = config.connectors[index];
  if (clearSecret) {
    await deleteConnectorSecret(id, secretsPath);
  } else if (typeof secretValue === 'string' && secretValue.trim()) {
    await setConnectorSecret(id, secretValue, secretsPath);
  }
  const merged = {
    ...existing,
    ...patch,
    id,
    createdAtMs: existing.createdAtMs,
    updatedAtMs: Date.now()
  };
  if (typeof secretValue === 'string' && secretValue.trim() && (merged.type !== 'mcp' || merged.transport === 'http')) {
    const authType = merged.auth?.type && merged.auth.type !== 'none' ? merged.auth.type : 'bearer';
    merged.auth = { ...(merged.auth ?? {}), type: authType, secretRef: `store:${id}` };
  }
  const normalized = normalizeConnectorRecord(merged);
  const nextConnectors = [...config.connectors];
  nextConnectors[index] = normalized;
  await saveConnectorsConfig({ schemaVersion: CONNECTOR_SCHEMA_VERSION, connectors: nextConnectors }, configPath);
  const secrets = await loadConnectorSecrets(secretsPath);
  return {
    connector: toSanitizedConnectorView(normalized, { env, secrets })
  };
}

export async function deleteConnector(connectorId, {
  configPath = defaultConnectorsConfigPath(),
  secretsPath = defaultConnectorSecretsPath(),
  env = process.env
} = {}) {
  const id = validateConnectorId(connectorId);
  const config = await loadConnectorsConfig(configPath);
  const index = config.connectors.findIndex((item) => item.id === id);
  if (index < 0) {
    throw new ConnectorStoreError('CONNECTOR_NOT_FOUND', `connector "${id}" not found`);
  }
  const [removed] = config.connectors.splice(index, 1);
  await saveConnectorsConfig(config, configPath);
  await deleteConnectorSecret(id, secretsPath).catch(() => {});
  return {
    deleted: true,
    connector: toSanitizedConnectorView(removed, { env, secrets: {} })
  };
}
