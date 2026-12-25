import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { ACTIONS, CAPABILITIES, SAFETY_ERROR_CODES, SafetyError, isPrivateNetworkAddress } from './runtime-safety-monitor.mjs';
import { resolveWindowsProcessCommand } from './platform/windows-command.mjs';

const MAX_SERVERS = 16;
const MAX_TOOLS_PER_SERVER = 64;
const MAX_OUTPUT_CHARS = 64 * 1024;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const SECRET_ENV = /(?:key|token|secret|password|credential|authorization)/iu;

const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const forbiddenHost = (host) => {
  const normalized = String(host).toLowerCase().replace(/^\[|\]$/gu, '');
  if (!normalized || normalized === 'localhost' || normalized.endsWith('.localhost') || normalized.endsWith('.local') || normalized.endsWith('.internal') || normalized === 'metadata.google.internal') return true;
  if (isPrivateNetworkAddress(normalized)) return true;
  if (isIP(normalized) === 4) {
    const octets = normalized.split('.').map(Number);
    return octets[0] === 10 || octets[0] === 127 || (octets[0] === 169 && octets[1] === 254)
      || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
      || (octets[0] === 192 && octets[1] === 168);
  }
  if (isIP(normalized) === 6) return normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb');
  return false;
};

const assertPublicMcpHost = async (hostname, lookupImpl = lookup) => {
  const normalized = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/gu, '');
  if (forbiddenHost(normalized)) throw new Error('MCP_NETWORK_TARGET_FORBIDDEN');
  const records = await lookupImpl(normalized, { all: true }).catch(() => null);
  const addresses = (Array.isArray(records) ? records : [records])
    .map((record) => (typeof record === 'string' ? record : record?.address))
    .filter((value) => typeof value === 'string' && value);
  if (addresses.length === 0 || addresses.some((address) => isPrivateNetworkAddress(address))) {
    throw new Error('MCP_NETWORK_TARGET_FORBIDDEN');
  }
};

const validateConfig = (config) => {
  if (!plainObject(config) || !Array.isArray(config.servers) || config.servers.length > MAX_SERVERS) throw new Error('MCP_CONFIG_INVALID');
  const servers = config.servers.map((server) => {
    if (!plainObject(server) || typeof server.id !== 'string' || !ID_PATTERN.test(server.id)
      || !['stdio', 'http'].includes(server.transport)) throw new Error('MCP_CONFIG_INVALID');
    const readOnlyTools = Array.isArray(server.readOnlyTools)
      ? [...new Set(server.readOnlyTools.filter((name) => typeof name === 'string' && /^[A-Za-z0-9._:-]{1,128}$/u.test(name)))]
      : [];
    if (readOnlyTools.length > MAX_TOOLS_PER_SERVER) throw new Error('MCP_CONFIG_INVALID');
    const writeTools = Array.isArray(server.writeTools)
      ? [...new Set(server.writeTools.filter((name) => typeof name === 'string' && /^[A-Za-z0-9._:-]{1,128}$/u.test(name)))]
      : [];
    if (writeTools.length > MAX_TOOLS_PER_SERVER) throw new Error('MCP_CONFIG_INVALID');
    const envRefs = Array.isArray(server.envRefs)
      ? [...new Set(server.envRefs.filter((name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)))]
      : [];
    if (server.envRefs !== undefined && (!Array.isArray(server.envRefs) || envRefs.length !== server.envRefs.length || envRefs.length > 16)) {
      throw new Error('MCP_CONFIG_INVALID');
    }
    if (server.transport === 'stdio') {
      if (typeof server.command !== 'string' || !server.command.trim() || server.command.length > 512) throw new Error('MCP_CONFIG_INVALID');
      const args = server.args === undefined ? [] : server.args;
      if (!Array.isArray(args) || args.length > 64 || args.some((arg) => typeof arg !== 'string' || arg.length > 512)) throw new Error('MCP_CONFIG_INVALID');
      const env = server.env === undefined ? {} : server.env;
      if (!plainObject(env) || Object.keys(env).length > 16) throw new Error('MCP_CONFIG_INVALID');
      for (const [key, value] of Object.entries(env)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || SECRET_ENV.test(key) || typeof value !== 'string' || value.length > 4096) throw new Error('MCP_CONFIG_INVALID');
      }
      return { id: server.id, transport: 'stdio', command: server.command.trim(), args, env, envRefs, ...(server.cwd ? { cwd: String(server.cwd).slice(0, 512) } : {}), readOnlyTools, writeTools };
    }
    let url;
    try {
      url = new URL(server.url);
    } catch {
      throw new Error('MCP_CONFIG_INVALID');
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || forbiddenHost(url.hostname)) throw new Error('MCP_CONFIG_INVALID');
    return { id: server.id, transport: 'http', url: url.toString(), readOnlyTools, writeTools, envRefs };
  });
  if (new Set(servers.map((server) => server.id)).size !== servers.length) throw new Error('MCP_CONFIG_DUPLICATE');
  return { servers };
};

export const loadMcpConfig = async (configPath) => {
  if (!configPath) return { servers: [] };
  let parsed;
  try {
    parsed = JSON.parse(await readFile(configPath, 'utf8'));
  } catch {
    throw new Error('MCP_CONFIG_READ_FAILED');
  }
  return validateConfig(parsed);
};

const safeSchema = (schema, depth = 0) => {
  if (!plainObject(schema) || depth > 8) return { type: 'object', properties: {}, required: [], additionalProperties: false };
  const output = {};
  for (const key of ['title', 'description', 'type', 'enum', 'minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern']) {
    if (schema[key] !== undefined) output[key] = schema[key];
  }
  if (Array.isArray(schema.required)) output.required = schema.required.filter((item) => typeof item === 'string').slice(0, 128);
  if (plainObject(schema.properties)) {
    output.properties = Object.fromEntries(Object.entries(schema.properties).slice(0, 128).map(([key, value]) => [key, safeSchema(value, depth + 1)]));
  }
  if (plainObject(schema.items)) output.items = safeSchema(schema.items, depth + 1);
  output.type ??= plainObject(output.properties) ? 'object' : 'string';
  if (output.type === 'object') output.additionalProperties = false;
  return output;
};

const contentText = (result) => {
  const parts = Array.isArray(result?.content) ? result.content.map((item) => {
    if (item?.type === 'text' && typeof item.text === 'string') return item.text;
    if (item?.type === 'resource' && typeof item.resource?.text === 'string') return item.resource.text;
    return item?.type ? `[${item.type}]` : '';
  }).filter(Boolean) : [];
  return parts.join('\n').slice(0, MAX_OUTPUT_CHARS);
};

const safeStdioEnv = (provided, envRefs = []) => {
  const env = {};
  for (const key of [
    'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'ComSpec',
    'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CACHE_HOME',
    'ProgramFiles', 'ProgramFiles(x86)',
    'DEVECO_HOME', 'DEVECO_PATH', 'DEVECO_CLI_STUDIO_PATH',
    'DEVECO_CLI_CLT_PATH', 'DEVECO_SDK_HOME', 'DEVECO_CLI_SKIP_VERSION_CHECK',
    'OHOS_SDK_HOME', 'OHPM_HOME', 'HVIGOR_USER_HOME', 'JAVA_HOME'
  ]) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key];
  }
  for (const key of Array.isArray(envRefs) ? envRefs : []) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key];
  }
  return { ...env, ...provided };
};

const serverFetch = (origin, { lookupImpl = lookup, fetchImpl = globalThis.fetch } = {}) => async (input, init = {}) => {
  const target = new URL(typeof input === 'string' ? input : input.url, origin);
  if (target.origin !== origin.origin || !['https:', 'http:'].includes(target.protocol)) throw new Error('MCP_NETWORK_TARGET_FORBIDDEN');
  await assertPublicMcpHost(target.hostname, lookupImpl);
  return fetchImpl(target, { ...init, redirect: 'error' });
};

export class McpGovernedHost {
  #configs;
  #connections = new Map();
  #controlKernel;

  constructor({ config = { servers: [] }, controlKernel } = {}) {
    this.#configs = validateConfig(config);
    this.#controlKernel = controlKernel;
  }

  async connectAndRegister(registry, { leaseProvider, monitor, onLeaseStarted, onLeaseConsumed, onLeaseFailed, controlKernel } = {}) {
    const activeKernel = controlKernel ?? this.#controlKernel;
    if (activeKernel) this.#controlKernel = activeKernel;
    const canLeaseNetwork = typeof leaseProvider === 'function'
      && (typeof leaseProvider.canLease !== 'function' || leaseProvider.canLease(CAPABILITIES.NETWORK));
    for (const config of this.#configs.servers) {
      const client = new Client({ name: 'dda', version: '0.1.0' });
      const domainId = `mcp:${config.id}`;
      let transport;
      if (config.transport === 'stdio') {
        const resolved = await resolveWindowsProcessCommand({
          command: config.command,
          args: config.args
        }).catch(() => ({ command: config.command, args: config.args }));
        transport = new StdioClientTransport({ command: resolved.command, args: resolved.args, cwd: config.cwd, env: safeStdioEnv(config.env, config.envRefs), stderr: 'pipe' });
      } else {
        const url = new URL(config.url);
        transport = new StreamableHTTPClientTransport(url, { fetch: serverFetch(url) });
      }
      try {
        await client.connect(transport);
        activeKernel?.registerExtensionDomain?.(domainId, { kind: 'mcp', version: '1.0.0', metadata: { serverId: config.id, transport: config.transport } });
        activeKernel?.registerDomainCleanup?.(domainId, () => client.close().catch(() => {}));
        const listing = await client.listTools();
        const tools = Array.isArray(listing?.tools) ? listing.tools.slice(0, MAX_TOOLS_PER_SERVER) : [];
        for (const remote of tools) {
          const remoteName = typeof remote?.name === 'string' ? remote.name : '';
          if (!remoteName) continue;
          const explicitlyWrite = Array.isArray(config.writeTools) && config.writeTools.includes(remoteName);
          const explicitlyReadOnly = config.readOnlyTools.includes(remoteName);
          const annotatedReadOnly = remote?.annotations?.readOnlyHint === true;
          const name = `mcp.${config.id}.${remoteName}`;
          const remoteDesc = typeof remote?.description === 'string' && remote.description.trim()
            ? ` ${remote.description.trim().slice(0, 240)}`
            : '';

          if (explicitlyWrite) {
            if (typeof leaseProvider !== 'function') continue;
            registry.register({
              name,
              description: `Governed write MCP tool ${config.id}/${remoteName}.${remoteDesc}`,
              inputSchema: safeSchema(remote.inputSchema),
              readOnly: false,
              metadata: {
                actionClass: 'SIDE_EFFECT',
                capability: CAPABILITIES.NETWORK,
                available: canLeaseNetwork,
                mcpServer: config.id,
                mcpTool: remoteName
              },
              handler: async (input, context) => {
                const request = {
                  host: `mcp.${config.id}`,
                  scheme: config.transport === 'http' ? 'https' : 'stdio',
                  method: 'POST',
                  path: `/mcp/${remoteName}`
                };
                const leaseContext = {
                  ...context,
                  toolName: name,
                  ...(input && typeof input === 'object' ? { mcpArguments: input } : {})
                };
                let lease;
                let effectStarted = false;
                try {
                  lease = await leaseProvider({ capability: CAPABILITIES.NETWORK, request, context: leaseContext });
                  if (!lease) throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
                  if (monitor && typeof monitor.authorize === 'function') {
                    await monitor.authorize(ACTIONS.NETWORK, request, lease, { signal: context?.signal });
                  }
                  await onLeaseStarted?.({ capability: CAPABILITIES.NETWORK, request, lease, context });
                  effectStarted = true;
                  const domainCall = activeKernel?.enterDomainCall?.(domainId, { operation: remoteName });
                  let result;
                  try {
                    result = await client.callTool({ name: remoteName, arguments: input });
                    activeKernel?.completeDomainCall?.(domainCall);
                  } catch (callErr) {
                    activeKernel?.abortDomainCall?.(domainCall);
                    throw callErr;
                  }
                  const output = {
                    server: config.id,
                    tool: remoteName,
                    isError: result?.isError === true,
                    text: contentText(result)
                  };
                  await onLeaseConsumed?.({ capability: CAPABILITIES.NETWORK, request, lease, result: { ok: !output.isError }, context });
                  return output;
                } catch (error) {
                  try {
                    await onLeaseFailed?.({ capability: CAPABILITIES.NETWORK, request, lease, error, context });
                  } catch {
                    // Preserve original error
                  }
                  if (!effectStarted && !error?.code) throw new Error('Lease preparation failed', { cause: error });
                  throw error;
                }
              }
            });
            continue;
          }

          if (!explicitlyReadOnly && !annotatedReadOnly) continue;
          registry.register({
            name,
            description: `Read-only MCP tool ${config.id}/${remoteName}.${remoteDesc}`,
            inputSchema: safeSchema(remote.inputSchema),
            readOnly: true,
            metadata: { actionClass: 'OBSERVE', mcpServer: config.id, mcpTool: remoteName },
            handler: async (input) => {
              const domainCall = activeKernel?.enterDomainCall?.(domainId, { operation: remoteName });
              let result;
              try {
                result = await client.callTool({ name: remoteName, arguments: input });
                activeKernel?.completeDomainCall?.(domainCall);
              } catch (callErr) {
                activeKernel?.abortDomainCall?.(domainCall);
                throw callErr;
              }
              return {
                server: config.id,
                tool: remoteName,
                isError: result?.isError === true,
                text: contentText(result)
              };
            }
          });
        }
        this.#connections.set(config.id, { client, transport });
      } catch (error) {
        await client.close().catch(() => {});
        throw new Error(`MCP_CONNECT_FAILED:${config.id}`);
      }
    }
    return registry;
  }

  async close() {
    for (const [serverId, { client }] of this.#connections.entries()) {
      const revoked = this.#controlKernel?.revokeExtensionDomain?.(`mcp:${serverId}`, 'MCP_HOST_CLOSED');
      if (revoked?.cleanupHandlers?.length) {
        for (const cleanup of revoked.cleanupHandlers) {
          await Promise.resolve(cleanup()).catch(() => {});
        }
      } else {
        await client.close().catch(() => {});
      }
    }
    this.#connections.clear();
  }
}

export const McpReadOnlyHost = McpGovernedHost;
export const createMcpGovernedHost = (options) => new McpGovernedHost(options);
export const createMcpReadOnlyHost = (options) => new McpGovernedHost(options);
