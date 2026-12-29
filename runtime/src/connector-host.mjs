import { lookup } from 'node:dns/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { ACTIONS, CAPABILITIES, SAFETY_ERROR_CODES, SafetyError, isPrivateNetworkAddress } from './runtime-safety-monitor.mjs';
import { resolveWindowsProcessCommand } from './platform/windows-command.mjs';
import {
  MAX_CONNECTOR_TOOLS,
  connectorSecretStatus,
  isForbiddenConnectorHost,
  loadConnectorSecrets,
  loadConnectorsConfig,
  redactConnectorSecrets,
  resolveSecretRef,
  validateConnectorsConfig
} from './connector-store.mjs';
import {
  appendWechatRecentMessage,
  defaultWechatConfigPath,
  defaultWechatSecretsPath,
  defaultWechatStatePath,
  loadWechatConfig,
  loadWechatState,
  resolveWechatBotToken,
  saveWechatState
} from './wechat-store.mjs';
import { sendWechatImage, sendWechatText } from './wechat-ilink.mjs';
import { resolveGovernedWechatImage } from './wechat-image.mjs';
import { isWechatSenderAllowed } from './wechat-tools.mjs';

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_OUTPUT_CHARS = 64 * 1024;
const MAX_PREVIEW_CHARS = 4096;
const MAX_MCP_TOOL_NAME_CHARS = 128;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const safeSchema = (schema, depth = 0) => {
  if (!isPlainObject(schema) || depth > 8) {
    return { type: 'object', properties: {}, required: [], additionalProperties: false };
  }
  const output = {};
  for (const key of ['title', 'description', 'type', 'enum', 'minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern']) {
    if (schema[key] !== undefined) output[key] = schema[key];
  }
  if (Array.isArray(schema.required)) {
    output.required = schema.required.filter((item) => typeof item === 'string').slice(0, 128);
  }
  if (isPlainObject(schema.properties)) {
    output.properties = Object.fromEntries(
      Object.entries(schema.properties)
        .slice(0, 128)
        .map(([key, value]) => [key, safeSchema(value, depth + 1)])
    );
  }
  if (isPlainObject(schema.items)) output.items = safeSchema(schema.items, depth + 1);
  output.type ??= isPlainObject(output.properties) ? 'object' : 'string';
  if (output.type === 'object') output.additionalProperties = false;
  return output;
};

const safeStdioBaseEnv = (env = process.env) => {
  const result = {};
  for (const key of [
    'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'ComSpec',
    'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CACHE_HOME',
    'ProgramFiles', 'ProgramFiles(x86)',
    'DEVECO_HOME', 'DEVECO_PATH', 'DEVECO_CLI_STUDIO_PATH',
    'DEVECO_CLI_CLT_PATH', 'DEVECO_SDK_HOME', 'DEVECO_CLI_SKIP_VERSION_CHECK',
    'OHOS_SDK_HOME', 'OHPM_HOME', 'HVIGOR_USER_HOME', 'JAVA_HOME'
  ]) {
    if (typeof env[key] === 'string') result[key] = env[key];
  }
  return result;
};

const mcpContentText = (result, secretValues) => {
  const parts = Array.isArray(result?.content) ? result.content.map((item) => {
    if (item?.type === 'text' && typeof item.text === 'string') return item.text;
    if (item?.type === 'resource' && typeof item.resource?.text === 'string') return item.resource.text;
    return item?.type ? `[${item.type}]` : '';
  }).filter(Boolean) : [];
  return redactConnectorSecrets(parts.join('\n'), secretValues).slice(0, MAX_OUTPUT_CHARS);
};

function resolveAuthHeaders(connector, { env = process.env, secrets = {} } = {}) {
  const headers = { ...(connector.headers ?? {}) };
  const secretValues = [];
  const auth = connector.auth ?? { type: 'none' };
  if (auth.type !== 'none') {
    const token = resolveSecretRef(auth.secretRef, { env, secrets });
    if (token) {
      secretValues.push(token);
      if (auth.type === 'bearer') {
        headers.Authorization = `Bearer ${token}`;
      } else if (auth.type === 'basic') {
        const encoded = token.includes(':') ? Buffer.from(token, 'utf8').toString('base64') : token;
        secretValues.push(encoded);
        headers.Authorization = `Basic ${encoded}`;
      } else if (auth.type === 'header' && auth.headerName) {
        headers[auth.headerName] = token;
      }
    }
  }
  return { headers, secretValues };
}

function resolveStdioEnv(connector, { env = process.env, secrets = {} } = {}) {
  const secretValues = [];
  const childEnv = {
    ...safeStdioBaseEnv(env),
    ...(connector.env ?? {})
  };
  for (const [key, ref] of Object.entries(connector.secretEnv ?? {})) {
    const resolved = resolveSecretRef(ref, { env, secrets });
    if (resolved) {
      secretValues.push(resolved);
      childEnv[key] = resolved;
    }
  }
  return { childEnv, secretValues };
}

async function readBoundedResponseBody(response) {
  if (!response?.body || typeof response.body.getReader !== 'function') {
    const text = typeof response?.text === 'function' ? await response.text() : '';
    const truncated = Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES;
    return { text: text.slice(0, MAX_OUTPUT_CHARS), truncated };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      if (total + buf.length > MAX_RESPONSE_BYTES) {
        chunks.push(buf.subarray(0, Math.max(0, MAX_RESPONSE_BYTES - total)));
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(buf);
      total += buf.length;
    }
  } finally {
    reader.releaseLock?.();
  }
  const fullText = Buffer.concat(chunks).toString('utf8');
  return {
    text: fullText.slice(0, MAX_OUTPUT_CHARS),
    truncated: truncated || fullText.length > MAX_OUTPUT_CHARS
  };
}

function buildConnectorUrl(baseUrl, rawPath = '', query) {
  const base = new URL(baseUrl);
  let target;
  if (!rawPath || rawPath === '/') {
    target = new URL(base.toString());
  } else {
    const pathText = String(rawPath).trim();
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(pathText) || pathText.startsWith('//') || /[\s\r\n\0]/u.test(pathText)) {
      throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_INVALID, 'connector path must be relative to connector baseUrl');
    }
    const basePath = base.pathname.replace(/\/+$/u, '');
    const suffix = pathText.startsWith('/') ? pathText : `/${pathText}`;
    target = new URL(base.origin);
    target.pathname = `${basePath}${suffix}`;
  }
  if (isPlainObject(query)) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      target.searchParams.set(String(key), String(value));
    }
  }
  if (target.origin !== base.origin || !['https:', 'http:'].includes(target.protocol)) {
    throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_TARGET_FORBIDDEN, 'connector target escaped configured origin');
  }
  return target;
}

async function performConnectorHttp({
  url,
  method = 'GET',
  headers = {},
  body,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  secretValues = [],
  fetchImpl = globalThis.fetch,
  lookupImpl,
  allowPrivateHostsForTest = false,
  signal
}) {
  const parsed = new URL(url.toString());
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_INVALID, 'connector request URL invalid');
  }
  const normalizedHost = String(parsed.hostname ?? '').toLowerCase().replace(/^\[|\]$/gu, '');
  if (!allowPrivateHostsForTest) {
    if (isForbiddenConnectorHost(normalizedHost) || isPrivateNetworkAddress(normalizedHost)) {
      throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_TARGET_FORBIDDEN, `host "${parsed.hostname}" is forbidden`);
    }
    const effectiveLookup = typeof lookupImpl === 'function'
      ? lookupImpl
      : (fetchImpl === globalThis.fetch ? lookup : undefined);
    if (effectiveLookup) {
      const records = await effectiveLookup(normalizedHost, { all: true }).catch(() => null);
      const addresses = (Array.isArray(records) ? records : [records])
        .map((record) => (typeof record === 'string' ? record : record?.address))
        .filter((value) => typeof value === 'string' && value);
      if (addresses.length === 0 || addresses.some((address) => isPrivateNetworkAddress(address))) {
        throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_TARGET_FORBIDDEN, `host "${parsed.hostname}" resolved to a forbidden address`);
      }
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('CONNECTOR_REQUEST_TIMEOUT')), timeoutMs);
  const onParentAbort = () => controller.abort(signal?.reason ?? new Error('CONNECTOR_REQUEST_ABORTED'));
  signal?.addEventListener?.('abort', onParentAbort, { once: true });
  const requestHeaders = {
    Accept: 'application/json, text/plain;q=0.9, */*;q=0.5',
    'User-Agent': 'dda-connector/1.0',
    ...headers
  };
  let serializedBody;
  if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (typeof body === 'string') {
      serializedBody = body;
      if (!Object.keys(requestHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        requestHeaders['Content-Type'] = 'text/plain; charset=utf-8';
      }
    } else {
      serializedBody = JSON.stringify(body);
      if (!Object.keys(requestHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        requestHeaders['Content-Type'] = 'application/json; charset=utf-8';
      }
    }
  }
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(parsed.toString(), {
      method,
      headers: requestHeaders,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      redirect: 'error',
      signal: controller.signal
    });
    const { text, truncated } = await readBoundedResponseBody(response);
    const redactedText = redactConnectorSecrets(text, secretValues);
    let json;
    const contentType = response.headers?.get?.('content-type') ?? '';
    if (contentType.toLowerCase().includes('json') && redactedText.trim()) {
      try {
        json = JSON.parse(redactedText);
      } catch {
        // Return raw redacted text if JSON is truncated or malformed.
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText ?? '',
      latencyMs: Date.now() - startedAt,
      contentType: contentType.slice(0, 120),
      ...(json !== undefined ? { data: json } : {}),
      text: redactedText,
      truncated
    };
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const safeMsg = redactConnectorSecrets(rawMsg, secretValues);
    const wrapped = new Error(`CONNECTOR_HTTP_FAILED:${safeMsg}`);
    wrapped.code = error?.code ?? 'CONNECTOR_HTTP_FAILED';
    throw wrapped;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onParentAbort);
  }
}

function buildRedactedPreview(args, secretValues) {
  try {
    const raw = JSON.stringify(args ?? {}, null, 2);
    return redactConnectorSecrets(raw, secretValues).slice(0, MAX_PREVIEW_CHARS);
  } catch {
    return '{}';
  }
}

async function withConnectorWriteLease({
  leaseProvider,
  monitor,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  leaseRequest,
  context,
  execute
}) {
  if (typeof leaseProvider !== 'function') {
    throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED, 'connector side effects require an explicit lease provider');
  }
  let lease;
  let effectStarted = false;
  try {
    lease = await leaseProvider({ capability: CAPABILITIES.NETWORK, request: leaseRequest, context });
    if (!lease) {
      throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED, 'connector side effect was not leased');
    }
    if (monitor && typeof monitor.authorize === 'function') {
      await monitor.authorize(ACTIONS.NETWORK, leaseRequest, lease, { signal: context?.signal });
    }
    await onLeaseStarted?.({ capability: CAPABILITIES.NETWORK, request: leaseRequest, lease, context });
    effectStarted = true;
    const result = await execute(lease);
    await onLeaseConsumed?.({ capability: CAPABILITIES.NETWORK, request: leaseRequest, lease, result, context });
    return result;
  } catch (error) {
    if (effectStarted) {
      await onLeaseFailed?.({ capability: CAPABILITIES.NETWORK, request: leaseRequest, lease, error, context });
    }
    throw error;
  }
}

const isToolAllowed = (connector, toolName) => {
  if (!Array.isArray(connector.allowedTools) || connector.allowedTools.length === 0) return true;
  return connector.allowedTools.includes(toolName);
};

function requireGithubRepo(connector, input) {
  const owner = String(input?.owner ?? connector.defaultOwner ?? '').trim();
  const repo = String(input?.repo ?? connector.defaultRepo ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u.test(owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u.test(repo)) {
    throw new Error('CONNECTOR_GITHUB_REPO_REQUIRED:provide owner and repo (or configure defaultOwner/defaultRepo)');
  }
  return { owner, repo };
}

function registerGithubConnectorTools({
  registry,
  connector,
  env,
  secrets,
  fetchImpl,
  allowPrivateHostsForTest,
  leaseProvider,
  monitor,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed
}) {
  const registered = [];
  const base = new URL(connector.baseUrl);
  const githubHeaders = () => {
    const resolved = resolveAuthHeaders(connector, { env, secrets });
    return {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...resolved.headers
      },
      secretValues: resolved.secretValues
    };
  };
  const writeAvailable = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.NETWORK)
    : typeof leaseProvider === 'function';

  const registerRead = (shortName, spec) => {
    if (!isToolAllowed(connector, shortName)) return;
    const fullName = `connector.${connector.id}.${shortName}`;
    registry.register({
      name: fullName,
      description: `[Connector ${connector.id} / GitHub] ${spec.description}`,
      inputSchema: spec.inputSchema,
      readOnly: true,
      metadata: {
        actionClass: 'OBSERVE',
        connectorId: connector.id,
        connectorType: 'github',
        connectorTool: shortName
      },
      handler: spec.handler
    });
    registered.push({ name: fullName, shortName, readOnly: true });
  };

  const registerWrite = (shortName, spec) => {
    if (!connector.allowWrite || !isToolAllowed(connector, shortName)) return;
    const fullName = `connector.${connector.id}.${shortName}`;
    registry.register({
      name: fullName,
      description: `[Connector ${connector.id} / GitHub — 外部写入，执行前需人工审批] ${spec.description}`,
      inputSchema: spec.inputSchema,
      readOnly: false,
      metadata: {
        actionClass: 'SIDE_EFFECT',
        capability: CAPABILITIES.NETWORK,
        available: writeAvailable,
        connectorId: connector.id,
        connectorType: 'github',
        connectorTool: shortName
      },
      handler: spec.handler
    });
    registered.push({ name: fullName, shortName, readOnly: false });
  };

  registerRead('get_repo', {
    description: 'Fetch GitHub repository metadata (description, stars, default branch, open issues).',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', maxLength: 100 },
        repo: { type: 'string', maxLength: 100 }
      },
      required: [],
      additionalProperties: false
    },
    handler: async (input, context) => {
      const { owner, repo } = requireGithubRepo(connector, input);
      const { headers, secretValues } = githubHeaders();
      const target = buildConnectorUrl(connector.baseUrl, `/repos/${owner}/${repo}`);
      const res = await performConnectorHttp({
        url: target,
        method: 'GET',
        headers,
        secretValues,
        fetchImpl,
        allowPrivateHostsForTest,
        signal: context?.signal
      });
      const data = isPlainObject(res.data) ? res.data : {};
      return {
        ok: res.ok,
        connectorId: connector.id,
        status: res.status,
        ...(res.ok ? {
          repo: {
            fullName: data.full_name ?? `${owner}/${repo}`,
            description: data.description ?? '',
            private: Boolean(data.private),
            defaultBranch: data.default_branch ?? '',
            stars: data.stargazers_count ?? 0,
            openIssues: data.open_issues_count ?? 0,
            htmlUrl: data.html_url ?? ''
          }
        } : { error: res.text.slice(0, 1000) })
      };
    }
  });

  registerRead('list_issues', {
    description: 'List issues (and pull requests) for a GitHub repository.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', maxLength: 100 },
        repo: { type: 'string', maxLength: 100 },
        state: { type: 'string', enum: ['open', 'closed', 'all'] },
        labels: { type: 'string', maxLength: 200 },
        limit: { type: 'integer', minimum: 1, maximum: 50 }
      },
      required: [],
      additionalProperties: false
    },
    handler: async (input, context) => {
      const { owner, repo } = requireGithubRepo(connector, input);
      const { headers, secretValues } = githubHeaders();
      const target = buildConnectorUrl(connector.baseUrl, `/repos/${owner}/${repo}/issues`, {
        state: input?.state ?? 'open',
        ...(input?.labels ? { labels: input.labels } : {}),
        per_page: input?.limit ?? 20
      });
      const res = await performConnectorHttp({
        url: target,
        method: 'GET',
        headers,
        secretValues,
        fetchImpl,
        allowPrivateHostsForTest,
        signal: context?.signal
      });
      const items = Array.isArray(res.data) ? res.data.map((issue) => ({
        number: issue.number,
        title: String(issue.title ?? '').slice(0, 240),
        state: issue.state ?? '',
        author: issue.user?.login ?? '',
        labels: Array.isArray(issue.labels) ? issue.labels.map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean) : [],
        isPullRequest: Boolean(issue.pull_request),
        updatedAt: issue.updated_at ?? '',
        htmlUrl: issue.html_url ?? ''
      })) : [];
      return {
        ok: res.ok,
        connectorId: connector.id,
        status: res.status,
        ...(res.ok ? { count: items.length, issues: items } : { error: res.text.slice(0, 1000) })
      };
    }
  });

  registerRead('get_issue', {
    description: 'Fetch details and optional comments for a specific GitHub issue or pull request.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', maxLength: 100 },
        repo: { type: 'string', maxLength: 100 },
        issueNumber: { type: 'integer', minimum: 1, maximum: 10_000_000 },
        includeComments: { type: 'boolean' }
      },
      required: ['issueNumber'],
      additionalProperties: false
    },
    handler: async (input, context) => {
      const { owner, repo } = requireGithubRepo(connector, input);
      const { headers, secretValues } = githubHeaders();
      const issueUrl = buildConnectorUrl(connector.baseUrl, `/repos/${owner}/${repo}/issues/${input.issueNumber}`);
      const res = await performConnectorHttp({
        url: issueUrl,
        method: 'GET',
        headers,
        secretValues,
        fetchImpl,
        allowPrivateHostsForTest,
        signal: context?.signal
      });
      if (!res.ok) {
        return { ok: false, connectorId: connector.id, status: res.status, error: res.text.slice(0, 1000) };
      }
      const data = isPlainObject(res.data) ? res.data : {};
      let comments;
      if (input?.includeComments === true) {
        const commentsUrl = buildConnectorUrl(connector.baseUrl, `/repos/${owner}/${repo}/issues/${input.issueNumber}/comments`, { per_page: 20 });
        const commentsRes = await performConnectorHttp({
          url: commentsUrl,
          method: 'GET',
          headers,
          secretValues,
          fetchImpl,
          allowPrivateHostsForTest,
          signal: context?.signal
        });
        comments = Array.isArray(commentsRes.data) ? commentsRes.data.map((c) => ({
          id: c.id,
          author: c.user?.login ?? '',
          createdAt: c.created_at ?? '',
          body: String(c.body ?? '').slice(0, 2000)
        })) : [];
      }
      return {
        ok: true,
        connectorId: connector.id,
        status: res.status,
        issue: {
          number: data.number ?? input.issueNumber,
          title: String(data.title ?? '').slice(0, 240),
          state: data.state ?? '',
          author: data.user?.login ?? '',
          body: String(data.body ?? '').slice(0, 16_000),
          htmlUrl: data.html_url ?? '',
          ...(comments ? { comments } : {})
        }
      };
    }
  });

  registerRead('search_issues', {
    description: 'Search GitHub issues and pull requests using GitHub search syntax.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 300 },
        owner: { type: 'string', maxLength: 100 },
        repo: { type: 'string', maxLength: 100 },
        limit: { type: 'integer', minimum: 1, maximum: 30 }
      },
      required: ['query'],
      additionalProperties: false
    },
    handler: async (input, context) => {
      const { headers, secretValues } = githubHeaders();
      const owner = String(input?.owner ?? connector.defaultOwner ?? '').trim();
      const repo = String(input?.repo ?? connector.defaultRepo ?? '').trim();
      const scopedQuery = owner && repo && !input.query.includes('repo:')
        ? `repo:${owner}/${repo} ${input.query}`
        : input.query;
      const target = buildConnectorUrl(connector.baseUrl, '/search/issues', {
        q: scopedQuery,
        per_page: input?.limit ?? 15
      });
      const res = await performConnectorHttp({
        url: target,
        method: 'GET',
        headers,
        secretValues,
        fetchImpl,
        allowPrivateHostsForTest,
        signal: context?.signal
      });
      const items = Array.isArray(res.data?.items) ? res.data.items.map((item) => ({
        number: item.number,
        title: String(item.title ?? '').slice(0, 240),
        state: item.state ?? '',
        htmlUrl: item.html_url ?? ''
      })) : [];
      return {
        ok: res.ok,
        connectorId: connector.id,
        status: res.status,
        ...(res.ok ? { totalCount: res.data?.total_count ?? items.length, items } : { error: res.text.slice(0, 1000) })
      };
    }
  });

  registerWrite('create_issue', {
    description: 'Create a new issue in a GitHub repository. Requires user approval before execution.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', maxLength: 100 },
        repo: { type: 'string', maxLength: 100 },
        title: { type: 'string', minLength: 1, maxLength: 256 },
        body: { type: 'string', maxLength: 16_000 },
        labels: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 50 } }
      },
      required: ['title'],
      additionalProperties: false
    },
    handler: async (input, context) => {
      const { owner, repo } = requireGithubRepo(connector, input);
      const { headers, secretValues } = githubHeaders();
      const path = `/repos/${owner}/${repo}/issues`;
      const payload = {
        title: input.title,
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(Array.isArray(input.labels) ? { labels: input.labels } : {})
      };
      const leaseRequest = {
        host: base.hostname,
        scheme: base.protocol.replace(':', ''),
        method: 'POST',
        path,
        connectorId: connector.id,
        connectorType: 'github',
        connectorTool: 'create_issue',
        action: `connector.${connector.id}.create_issue`,
        argumentsPreview: buildRedactedPreview({ owner, repo, ...payload }, secretValues)
      };
      return withConnectorWriteLease({
        leaseProvider,
        monitor,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          const target = buildConnectorUrl(connector.baseUrl, path);
          const res = await performConnectorHttp({
            url: target,
            method: 'POST',
            headers,
            body: payload,
            secretValues,
            fetchImpl,
            allowPrivateHostsForTest,
            signal: context?.signal
          });
          return {
            ok: res.ok,
            connectorId: connector.id,
            status: res.status,
            ...(res.ok ? {
              issue: {
                number: res.data?.number,
                title: res.data?.title ?? input.title,
                htmlUrl: res.data?.html_url ?? ''
              }
            } : { error: res.text.slice(0, 1000) })
          };
        }
      });
    }
  });

  registerWrite('comment_issue', {
    description: 'Post a comment on a GitHub issue or pull request. Requires user approval before execution.',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', maxLength: 100 },
        repo: { type: 'string', maxLength: 100 },
        issueNumber: { type: 'integer', minimum: 1, maximum: 10_000_000 },
        body: { type: 'string', minLength: 1, maxLength: 16_000 }
      },
      required: ['issueNumber', 'body'],
      additionalProperties: false
    },
    handler: async (input, context) => {
      const { owner, repo } = requireGithubRepo(connector, input);
      const { headers, secretValues } = githubHeaders();
      const path = `/repos/${owner}/${repo}/issues/${input.issueNumber}/comments`;
      const payload = { body: input.body };
      const leaseRequest = {
        host: base.hostname,
        scheme: base.protocol.replace(':', ''),
        method: 'POST',
        path,
        connectorId: connector.id,
        connectorType: 'github',
        connectorTool: 'comment_issue',
        action: `connector.${connector.id}.comment_issue`,
        argumentsPreview: buildRedactedPreview({ owner, repo, issueNumber: input.issueNumber, body: input.body }, secretValues)
      };
      return withConnectorWriteLease({
        leaseProvider,
        monitor,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          const target = buildConnectorUrl(connector.baseUrl, path);
          const res = await performConnectorHttp({
            url: target,
            method: 'POST',
            headers,
            body: payload,
            secretValues,
            fetchImpl,
            allowPrivateHostsForTest,
            signal: context?.signal
          });
          return {
            ok: res.ok,
            connectorId: connector.id,
            status: res.status,
            ...(res.ok ? {
              comment: {
                id: res.data?.id,
                htmlUrl: res.data?.html_url ?? ''
              }
            } : { error: res.text.slice(0, 1000) })
          };
        }
      });
    }
  });

  return registered;
}

function registerHttpConnectorTools({
  registry,
  connector,
  env,
  secrets,
  fetchImpl,
  allowPrivateHostsForTest,
  leaseProvider,
  monitor,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed
}) {
  const registered = [];
  const base = new URL(connector.baseUrl);
  const writeAvailable = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.NETWORK)
    : typeof leaseProvider === 'function';

  if (isToolAllowed(connector, 'get')) {
    const fullName = `connector.${connector.id}.get`;
    registry.register({
      name: fullName,
      description: `[Connector ${connector.id} / HTTP] Send a read-only GET request relative to ${base.origin}${base.pathname}.`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', maxLength: 1024 },
          queryString: { type: 'string', maxLength: 1024 }
        },
        required: [],
        additionalProperties: false
      },
      handler: async (input = {}, context) => {
        const { headers, secretValues } = resolveAuthHeaders(connector, { env, secrets });
        const queryObj = {};
        if (typeof input.queryString === 'string' && input.queryString.trim()) {
          for (const [k, v] of new URLSearchParams(input.queryString.trim().replace(/^\?/u, ''))) {
            queryObj[k] = v;
          }
        }
        const target = buildConnectorUrl(connector.baseUrl, input.path ?? '', queryObj);
        const res = await performConnectorHttp({
          url: target,
          method: 'GET',
          headers,
          secretValues,
          fetchImpl,
          allowPrivateHostsForTest,
          signal: context?.signal
        });
        return {
          ok: res.ok,
          connectorId: connector.id,
          status: res.status,
          latencyMs: res.latencyMs,
          text: res.text,
          truncated: res.truncated
        };
      },
      readOnly: true,
      metadata: {
        actionClass: 'OBSERVE',
        connectorId: connector.id,
        connectorType: 'http',
        connectorTool: 'get'
      }
    });
    registered.push({ name: fullName, shortName: 'get', readOnly: true });
  }

  if (connector.allowWrite && isToolAllowed(connector, 'request')) {
    const fullName = `connector.${connector.id}.request`;
    registry.register({
      name: fullName,
      description: `[Connector ${connector.id} / HTTP — 外部写入，执行前需人工审批] Send a mutating HTTP request (POST/PUT/PATCH/DELETE) or Webhook payload to ${base.origin}${base.pathname}.`,
      inputSchema: {
        type: 'object',
        properties: {
          method: { type: 'string', enum: ['POST', 'PUT', 'PATCH', 'DELETE'] },
          path: { type: 'string', maxLength: 1024 },
          bodyJson: { type: 'string', maxLength: 32_768 }
        },
        required: ['method'],
        additionalProperties: false
      },
      readOnly: false,
      metadata: {
        actionClass: 'SIDE_EFFECT',
        capability: CAPABILITIES.NETWORK,
        available: writeAvailable,
        connectorId: connector.id,
        connectorType: 'http',
        connectorTool: 'request'
      },
      handler: async (input, context) => {
        const { headers, secretValues } = resolveAuthHeaders(connector, { env, secrets });
        const target = buildConnectorUrl(connector.baseUrl, input.path ?? '');
        let parsedBody;
        if (typeof input.bodyJson === 'string' && input.bodyJson.trim()) {
          try {
            parsedBody = JSON.parse(input.bodyJson);
          } catch {
            parsedBody = input.bodyJson;
          }
        }
        const leaseRequest = {
          host: target.hostname,
          scheme: target.protocol.replace(':', ''),
          method: input.method,
          path: target.pathname + target.search,
          connectorId: connector.id,
          connectorType: 'http',
          connectorTool: 'request',
          action: fullName,
          argumentsPreview: buildRedactedPreview({
            method: input.method,
            path: input.path ?? '',
            ...(parsedBody !== undefined ? { body: parsedBody } : {})
          }, secretValues)
        };
        return withConnectorWriteLease({
          leaseProvider,
          monitor,
          onLeaseStarted,
          onLeaseConsumed,
          onLeaseFailed,
          leaseRequest,
          context,
          execute: async () => {
            const res = await performConnectorHttp({
              url: target,
              method: input.method,
              headers,
              body: parsedBody,
              secretValues,
              fetchImpl,
              allowPrivateHostsForTest,
              signal: context?.signal
            });
            return {
              ok: res.ok,
              connectorId: connector.id,
              status: res.status,
              latencyMs: res.latencyMs,
              text: res.text,
              truncated: res.truncated
            };
          }
        });
      }
    });
    registered.push({ name: fullName, shortName: 'request', readOnly: false });
  }

  return registered;
}

async function createMcpClientTransport(connector, { env, secrets, fetchImpl = globalThis.fetch, allowPrivateHostsForTest = false }) {
  if (connector.transport === 'stdio') {
    const { childEnv, secretValues } = resolveStdioEnv(connector, { env, secrets });
    const resolved = await resolveWindowsProcessCommand({
      command: connector.command,
      args: connector.args ?? []
    }, { appDataDir: env?.APPDATA ?? process.env.APPDATA }).catch(() => ({
      command: connector.command,
      args: connector.args ?? []
    }));
    const transport = new StdioClientTransport({
      command: resolved.command,
      args: resolved.args ?? [],
      cwd: connector.cwd,
      env: childEnv,
      stderr: 'pipe'
    });
    return { transport, secretValues, targetHost: `mcp-stdio:${connector.id}`, targetScheme: 'stdio' };
  }
  const url = new URL(connector.url);
  if (!allowPrivateHostsForTest && isForbiddenConnectorHost(url.hostname)) {
    throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_TARGET_FORBIDDEN, `host "${url.hostname}" is forbidden`);
  }
  const { headers: authHeaders, secretValues } = resolveAuthHeaders(connector, { env, secrets });
  const customFetch = async (input, init = {}) => {
    const target = new URL(typeof input === 'string' ? input : input.url, url);
    if (target.origin !== url.origin || !['https:', 'http:'].includes(target.protocol)) {
      throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_TARGET_FORBIDDEN, 'MCP_NETWORK_TARGET_FORBIDDEN');
    }
    const mergedHeaders = new Headers(init.headers ?? {});
    for (const [key, value] of Object.entries(authHeaders)) {
      if (!mergedHeaders.has(key)) mergedHeaders.set(key, value);
    }
    return fetchImpl(target, { ...init, headers: mergedHeaders, redirect: 'error' });
  };
  const transport = new StreamableHTTPClientTransport(url, { fetch: customFetch });
  return {
    transport,
    secretValues,
    targetHost: url.hostname,
    targetScheme: url.protocol.replace(':', '')
  };
}

function registerWechatConnectorTools({
  registry,
  wechat,
  fetchImpl,
  allowPrivateHostsForTest,
  leaseProvider,
  monitor,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed
}) {
  const registered = [];
  const config = wechat.config;
  const botToken = wechat.botToken;
  const statePath = wechat.statePath;
  const base = new URL(config.baseUrl);
  const writeAvailable = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.NETWORK)
    : typeof leaseProvider === 'function';

  const statusName = 'connector.wechat.status';
  registry.register({
    name: statusName,
    description: '[Connector wechat / 个人微信 iLink] Inspect WeChat bot binding status, allowlist owner, and whether an active reply context_token exists.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false
    },
    readOnly: true,
    metadata: {
      actionClass: 'OBSERVE',
      connectorId: 'wechat',
      connectorType: 'wechat',
      connectorTool: 'status'
    },
    handler: async () => {
      const currentState = statePath
        ? await loadWechatState(statePath).catch(() => wechat.initialState ?? { userSessions: {}, recentMessages: [] })
        : (wechat.initialState ?? { userSessions: {}, recentMessages: [] });
      const ownerSession = config.ownerUserId ? currentState.userSessions?.[config.ownerUserId] : undefined;
      return {
        ok: true,
        connectorId: 'wechat',
        enabled: config.enabled === true,
        allowWrite: config.allowWrite !== false,
        botId: config.botId || '',
        ownerUserId: config.ownerUserId || '',
        tokenExpired: currentState.tokenExpired === true,
        hasActiveContext: Boolean(ownerSession?.lastContextToken),
        recentMessageCount: Array.isArray(currentState.recentMessages) ? currentState.recentMessages.length : 0
      };
    }
  });
  registered.push({ name: statusName, shortName: 'status', readOnly: true });

  if (config.allowWrite !== false) {
    const prepareWechatWriteTarget = async (rawToUserId) => {
      const targetUser = String(rawToUserId ?? '').trim() || config.ownerUserId;
      if (!isWechatSenderAllowed(targetUser, config.ownerUserId, config.allowedUsers)) {
        return {
          ok: false,
          errorCode: 'WECHAT_RECIPIENT_FORBIDDEN',
          error: 'recipient is not in WeChat allowlist'
        };
      }
      const currentState = statePath
        ? await loadWechatState(statePath).catch(() => wechat.initialState ?? { userSessions: {}, recentMessages: [] })
        : (wechat.initialState ?? { userSessions: {}, recentMessages: [] });
      if (currentState.tokenExpired === true) {
        return {
          ok: false,
          errorCode: 'WECHAT_TOKEN_EXPIRED',
          error: '微信 Bot 凭据已过期，请在设置 → 连接器中重新扫码绑定。'
        };
      }
      const contextToken = String(currentState.userSessions?.[targetUser]?.lastContextToken ?? '').trim();
      if (!contextToken) {
        return {
          ok: false,
          errorCode: 'WECHAT_CONTEXT_TOKEN_MISSING',
          error: '请先在手机微信中向已绑定的 Bot 发送任意一条消息以激活回复上下文（context_token）。'
        };
      }
      return { ok: true, targetUser, currentState, contextToken };
    };

    const runSendWechatImage = async ({ targetUser, currentState, contextToken, imagePath, caption = '', actionName, context }) => {
      let prepared;
      try {
        prepared = await resolveGovernedWechatImage({
          imagePath,
          monitor,
          signal: context?.signal
        });
      } catch (imgErr) {
        return {
          ok: false,
          connectorId: 'wechat',
          errorCode: String(imgErr instanceof Error ? imgErr.message : imgErr).slice(0, 80),
          error: `无法读取或转换图片：${imgErr instanceof Error ? imgErr.message : String(imgErr)}`
        };
      }
      const leaseRequest = {
        host: base.hostname,
        scheme: base.protocol.replace(':', ''),
        method: 'POST',
        path: '/ilink/bot/sendmessage',
        connectorId: 'wechat',
        connectorType: 'wechat',
        connectorTool: actionName === 'connector.wechat.send_image' ? 'send_image' : 'send_message',
        action: actionName,
        argumentsPreview: buildRedactedPreview({
          toUserId: targetUser,
          imagePath: prepared.displayPath,
          format: prepared.format,
          bytes: prepared.bytes.length,
          ...(prepared.rasterizedFromSvg ? { rasterizedFromSvg: true } : {}),
          ...(caption ? { caption } : {})
        }, [botToken])
      };
      return withConnectorWriteLease({
        leaseProvider,
        monitor,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          const res = await sendWechatImage({
            baseUrl: config.baseUrl,
            botToken,
            toUserId: targetUser,
            contextToken,
            imageBytes: prepared.bytes,
            caption,
            fetchImpl,
            allowPrivateHostsForTest,
            signal: context?.signal
          });
          if (res.tokenExpired) {
            currentState.tokenExpired = true;
            currentState.lastError = 'WECHAT_TOKEN_EXPIRED';
          }
          appendWechatRecentMessage(currentState, {
            direction: 'OUT',
            status: res.ok ? 'REPLIED' : 'FAILED',
            userId: targetUser,
            preview: `[图片] ${prepared.displayPath}${caption ? ` · ${caption}` : ''}`,
            ...(res.tokenExpired ? { error: 'WECHAT_TOKEN_EXPIRED' } : {})
          }, [botToken]);
          if (statePath) {
            await saveWechatState(currentState, statePath).catch(() => {});
          }
          return {
            ok: res.ok,
            connectorId: 'wechat',
            toUserId: targetUser,
            imagePath: prepared.displayPath,
            format: res.format ?? prepared.format,
            rawSize: res.rawSize ?? prepared.bytes.length,
            midSize: res.midSize ?? 0,
            sentImages: res.sentImages ?? 0,
            sentChunks: res.sentChunks ?? 0,
            ...(prepared.rasterizedFromSvg ? { rasterizedFromSvg: true } : {}),
            ...(res.tokenExpired ? { errorCode: 'WECHAT_TOKEN_EXPIRED' } : {})
          };
        }
      });
    };

    const sendName = 'connector.wechat.send_message';
    registry.register({
      name: sendName,
      description: '[Connector wechat / 个人微信 iLink — 外部写入，执行前需人工审批] Send a proactive text message (and/or optional imagePath) to the bound WeChat owner (or allowlisted user). Supports .png/.jpg/.jpeg/.gif/.webp/.bmp and .svg (auto-rasterized to PNG).',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', maxLength: 16_000 },
          imagePath: { type: 'string', maxLength: 512 },
          toUserId: { type: 'string', maxLength: 160 }
        },
        required: [],
        additionalProperties: false
      },
      readOnly: false,
      metadata: {
        actionClass: 'SIDE_EFFECT',
        capability: CAPABILITIES.NETWORK,
        available: writeAvailable,
        connectorId: 'wechat',
        connectorType: 'wechat',
        connectorTool: 'send_message'
      },
      handler: async (input, context) => {
        const text = typeof input?.text === 'string' ? input.text : '';
        const imagePath = typeof input?.imagePath === 'string' ? input.imagePath.trim() : '';
        if (!text.trim() && !imagePath) {
          return {
            ok: false,
            connectorId: 'wechat',
            errorCode: 'WECHAT_MESSAGE_EMPTY',
            error: 'text or imagePath is required'
          };
        }
        const target = await prepareWechatWriteTarget(input?.toUserId);
        if (!target.ok) {
          return { ok: false, connectorId: 'wechat', errorCode: target.errorCode, error: target.error };
        }
        if (imagePath) {
          return runSendWechatImage({
            targetUser: target.targetUser,
            currentState: target.currentState,
            contextToken: target.contextToken,
            imagePath,
            caption: text,
            actionName: sendName,
            context
          });
        }
        const leaseRequest = {
          host: base.hostname,
          scheme: base.protocol.replace(':', ''),
          method: 'POST',
          path: '/ilink/bot/sendmessage',
          connectorId: 'wechat',
          connectorType: 'wechat',
          connectorTool: 'send_message',
          action: sendName,
          argumentsPreview: buildRedactedPreview({ toUserId: target.targetUser, text }, [botToken])
        };
        return withConnectorWriteLease({
          leaseProvider,
          monitor,
          onLeaseStarted,
          onLeaseConsumed,
          onLeaseFailed,
          leaseRequest,
          context,
          execute: async () => {
            const res = await sendWechatText({
              baseUrl: config.baseUrl,
              botToken,
              toUserId: target.targetUser,
              contextToken: target.contextToken,
              text,
              fetchImpl,
              allowPrivateHostsForTest
            });
            if (res.tokenExpired) {
              target.currentState.tokenExpired = true;
              target.currentState.lastError = 'WECHAT_TOKEN_EXPIRED';
            }
            appendWechatRecentMessage(target.currentState, {
              direction: 'OUT',
              status: res.ok ? 'REPLIED' : 'FAILED',
              userId: target.targetUser,
              preview: text,
              ...(res.tokenExpired ? { error: 'WECHAT_TOKEN_EXPIRED' } : {})
            }, [botToken]);
            if (statePath) {
              await saveWechatState(target.currentState, statePath).catch(() => {});
            }
            return {
              ok: res.ok,
              connectorId: 'wechat',
              toUserId: target.targetUser,
              sentChunks: res.sentChunks,
              ...(res.tokenExpired ? { errorCode: 'WECHAT_TOKEN_EXPIRED' } : {})
            };
          }
        });
      }
    });
    registered.push({ name: sendName, shortName: 'send_message', readOnly: false });

    const sendImageName = 'connector.wechat.send_image';
    registry.register({
      name: sendImageName,
      description: '[Connector wechat / 个人微信 iLink — 外部写入，执行前需人工审批] Upload and send an image attachment (.png/.jpg/.jpeg/.gif/.webp/.bmp, or .svg auto-rasterized to PNG) to the bound WeChat owner (or allowlisted user), with optional text caption.',
      inputSchema: {
        type: 'object',
        properties: {
          imagePath: { type: 'string', minLength: 1, maxLength: 512 },
          caption: { type: 'string', maxLength: 4_000 },
          toUserId: { type: 'string', maxLength: 160 }
        },
        required: ['imagePath'],
        additionalProperties: false
      },
      readOnly: false,
      metadata: {
        actionClass: 'SIDE_EFFECT',
        capability: CAPABILITIES.NETWORK,
        available: writeAvailable,
        connectorId: 'wechat',
        connectorType: 'wechat',
        connectorTool: 'send_image'
      },
      handler: async (input, context) => {
        const target = await prepareWechatWriteTarget(input?.toUserId);
        if (!target.ok) {
          return { ok: false, connectorId: 'wechat', errorCode: target.errorCode, error: target.error };
        }
        return runSendWechatImage({
          targetUser: target.targetUser,
          currentState: target.currentState,
          contextToken: target.contextToken,
          imagePath: String(input?.imagePath ?? ''),
          caption: typeof input?.caption === 'string' ? input.caption : '',
          actionName: sendImageName,
          context
        });
      }
    });
    registered.push({ name: sendImageName, shortName: 'send_image', readOnly: false });
  }

  return registered;
}

export class ConnectorHost {
  #connectors;
  #secrets;
  #env;
  #fetchImpl;
  #allowPrivateHostsForTest;
  #connections = new Map();
  #statuses = [];
  #controlKernel;
  #registeredDomains = new Set();
  #wechat;

  constructor({
    config = { schemaVersion: '1.0', connectors: [] },
    secrets = {},
    env = process.env,
    fetchImpl = globalThis.fetch,
    allowPrivateHostsForTest = false,
    controlKernel,
    wechat = null
  } = {}) {
    this.#connectors = validateConnectorsConfig(config).connectors;
    this.#secrets = isPlainObject(secrets) ? { ...secrets } : {};
    this.#env = env;
    this.#fetchImpl = fetchImpl;
    this.#allowPrivateHostsForTest = allowPrivateHostsForTest === true;
    this.#controlKernel = controlKernel;
    this.#wechat = wechat;
  }

  status() {
    return structuredClone(this.#statuses);
  }

  async connectAndRegister(registry, {
    leaseProvider,
    monitor,
    onLeaseStarted,
    onLeaseConsumed,
    onLeaseFailed,
    controlKernel
  } = {}) {
    const activeKernel = controlKernel ?? this.#controlKernel;
    if (activeKernel) this.#controlKernel = activeKernel;
    this.#statuses = [];
    const enabledConnectors = this.#connectors.filter((item) => item.enabled !== false);

    for (const connector of enabledConnectors) {
      const secretState = connectorSecretStatus(connector, { env: this.#env, secrets: this.#secrets });
      const domainId = `connector:${connector.id}`;
      activeKernel?.registerExtensionDomain?.(domainId, {
        kind: 'connector',
        version: '1.0.0',
        metadata: { connectorId: connector.id, type: connector.type }
      });
      this.#registeredDomains.add(connector.id);
      const scopedRegistry = activeKernel
        ? {
            has: (name) => registry.has?.(name),
            register: (spec) => registry.register({
              ...spec,
              handler: async (input, context) => {
                const domainCall = activeKernel.enterDomainCall(domainId, { operation: spec.name });
                try {
                  const output = await spec.handler(input, context);
                  activeKernel.completeDomainCall(domainCall);
                  return output;
                } catch (callError) {
                  activeKernel.abortDomainCall(domainCall);
                  throw callError;
                }
              }
            })
          }
        : registry;
      try {
        let tools = [];
        if (connector.type === 'github') {
          tools = registerGithubConnectorTools({
            registry: scopedRegistry,
            connector,
            env: this.#env,
            secrets: this.#secrets,
            fetchImpl: this.#fetchImpl,
            allowPrivateHostsForTest: this.#allowPrivateHostsForTest,
            leaseProvider,
            monitor,
            onLeaseStarted,
            onLeaseConsumed,
            onLeaseFailed
          });
        } else if (connector.type === 'http') {
          tools = registerHttpConnectorTools({
            registry: scopedRegistry,
            connector,
            env: this.#env,
            secrets: this.#secrets,
            fetchImpl: this.#fetchImpl,
            allowPrivateHostsForTest: this.#allowPrivateHostsForTest,
            leaseProvider,
            monitor,
            onLeaseStarted,
            onLeaseConsumed,
            onLeaseFailed
          });
        } else if (connector.type === 'mcp') {
          tools = await this.#connectMcpConnector(scopedRegistry, connector, {
            leaseProvider,
            monitor,
            onLeaseStarted,
            onLeaseConsumed,
            onLeaseFailed
          });
        }
        this.#statuses.push({
          id: connector.id,
          name: connector.name,
          description: connector.description,
          type: connector.type,
          state: 'READY',
          allowWrite: connector.allowWrite === true,
          secretStatus: secretState.status,
          tools: tools.map((item) => ({ name: item.name, readOnly: item.readOnly }))
        });
      } catch (error) {
        const safeMessage = redactConnectorSecrets(
          error instanceof Error ? error.message : String(error),
          Object.values(this.#secrets)
        ).slice(0, 240);
        this.#statuses.push({
          id: connector.id,
          name: connector.name,
          description: connector.description,
          type: connector.type,
          state: 'ERROR',
          allowWrite: connector.allowWrite === true,
          secretStatus: secretState.status,
          error: safeMessage,
          tools: []
        });
      }
    }

    const hasCustomWechat = enabledConnectors.some((item) => item.id === 'wechat');
    if (
      !hasCustomWechat
      && this.#wechat?.config?.enabled === true
      && typeof this.#wechat?.botToken === 'string'
      && this.#wechat.botToken.trim().length > 0
      && this.#wechat?.initialState?.tokenExpired !== true
    ) {
      const domainId = 'connector:wechat';
      activeKernel?.registerExtensionDomain?.(domainId, {
        kind: 'connector',
        version: '1.0.0',
        metadata: { connectorId: 'wechat', type: 'wechat' }
      });
      this.#registeredDomains.add('wechat');
      const scopedRegistry = activeKernel
        ? {
            has: (name) => registry.has?.(name),
            register: (spec) => registry.register({
              ...spec,
              handler: async (input, context) => {
                const domainCall = activeKernel.enterDomainCall(domainId, { operation: spec.name });
                try {
                  const output = await spec.handler(input, context);
                  activeKernel.completeDomainCall(domainCall);
                  return output;
                } catch (callError) {
                  activeKernel.abortDomainCall(domainCall);
                  throw callError;
                }
              }
            })
          }
        : registry;
      try {
        const tools = registerWechatConnectorTools({
          registry: scopedRegistry,
          wechat: this.#wechat,
          fetchImpl: this.#fetchImpl,
          allowPrivateHostsForTest: this.#allowPrivateHostsForTest,
          leaseProvider,
          monitor,
          onLeaseStarted,
          onLeaseConsumed,
          onLeaseFailed
        });
        this.#statuses.push({
          id: 'wechat',
          name: '个人微信 Bot (iLink)',
          description: '通过腾讯官方 iLink Bot 协议接入个人微信，支持只读状态查询、文本及图片/SVG 附件在人工审批后的主动推送。',
          type: 'wechat',
          state: 'READY',
          allowWrite: this.#wechat.config.allowWrite !== false,
          secretStatus: 'configured',
          tools: tools.map((item) => ({ name: item.name, readOnly: item.readOnly }))
        });
      } catch (error) {
        this.#statuses.push({
          id: 'wechat',
          name: '个人微信 Bot (iLink)',
          description: '个人微信 Bot (iLink)',
          type: 'wechat',
          state: 'ERROR',
          allowWrite: this.#wechat.config.allowWrite !== false,
          secretStatus: 'configured',
          error: redactConnectorSecrets(error instanceof Error ? error.message : String(error), [this.#wechat.botToken]).slice(0, 240),
          tools: []
        });
      }
    }

    if ((this.#connectors.length > 0 || this.#statuses.length > 0) && !registry.has?.('connector.list')) {
      registry.register({
        name: 'connector.list',
        description: 'List enabled DDA external connectors, their connection status, and registered connector.<id>.* tools.',
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        readOnly: true,
        metadata: { actionClass: 'OBSERVE', connectorMeta: true },
        handler: async () => ({
          ok: true,
          connectors: this.status()
        })
      });
    }

    return {
      registry,
      statuses: this.status()
    };
  }

  async #connectMcpConnector(registry, connector, {
    leaseProvider,
    monitor,
    onLeaseStarted,
    onLeaseConsumed,
    onLeaseFailed
  }) {
    const client = new Client({ name: 'dda', version: '0.1.0' });
    const { transport, secretValues, targetHost, targetScheme } = await createMcpClientTransport(connector, {
      env: this.#env,
      secrets: this.#secrets,
      fetchImpl: this.#fetchImpl,
      allowPrivateHostsForTest: this.#allowPrivateHostsForTest
    });
    const writeAvailable = typeof leaseProvider?.canLease === 'function'
      ? leaseProvider.canLease(CAPABILITIES.NETWORK)
      : typeof leaseProvider === 'function';
    try {
      await client.connect(transport);
      const listing = await client.listTools();
      const remoteTools = Array.isArray(listing?.tools) ? listing.tools.slice(0, MAX_CONNECTOR_TOOLS) : [];
      const registered = [];
      for (const remote of remoteTools) {
        const remoteName = typeof remote?.name === 'string' ? remote.name.trim() : '';
        if (!remoteName || remoteName.length > MAX_MCP_TOOL_NAME_CHARS || !/^[A-Za-z0-9._:-]+$/u.test(remoteName)) continue;
        if (!isToolAllowed(connector, remoteName)) continue;
        const isReadOnly = connector.readOnlyTools.includes(remoteName) || remote?.annotations?.readOnlyHint === true;
        if (!isReadOnly && connector.allowWrite !== true) continue;
        const fullName = `connector.${connector.id}.${remoteName}`;
        const rawDesc = typeof remote?.description === 'string' && remote.description.trim()
          ? redactConnectorSecrets(remote.description.trim(), secretValues).slice(0, 240)
          : `MCP tool ${connector.id}/${remoteName}`;
        if (isReadOnly) {
          registry.register({
            name: fullName,
            description: `[Connector ${connector.id} / MCP] ${rawDesc}`,
            inputSchema: safeSchema(remote.inputSchema),
            readOnly: true,
            metadata: {
              actionClass: 'OBSERVE',
              connectorId: connector.id,
              connectorType: 'mcp',
              connectorTool: remoteName,
              mcpServer: connector.id,
              mcpTool: remoteName
            },
            handler: async (input) => {
              const result = await client.callTool({ name: remoteName, arguments: input });
              return {
                ok: result?.isError !== true,
                connectorId: connector.id,
                tool: remoteName,
                isError: result?.isError === true,
                text: mcpContentText(result, secretValues)
              };
            }
          });
          registered.push({ name: fullName, shortName: remoteName, readOnly: true });
        } else {
          registry.register({
            name: fullName,
            description: `[Connector ${connector.id} / MCP — 外部写入，执行前需人工审批] ${rawDesc}`,
            inputSchema: safeSchema(remote.inputSchema),
            readOnly: false,
            metadata: {
              actionClass: 'SIDE_EFFECT',
              capability: CAPABILITIES.NETWORK,
              available: writeAvailable,
              connectorId: connector.id,
              connectorType: 'mcp',
              connectorTool: remoteName,
              mcpServer: connector.id,
              mcpTool: remoteName
            },
            handler: async (input, context) => {
              const leaseRequest = {
                host: targetHost,
                scheme: targetScheme,
                method: 'MCP_CALL',
                path: `/tools/${remoteName}`,
                connectorId: connector.id,
                connectorType: 'mcp',
                connectorTool: remoteName,
                action: fullName,
                argumentsPreview: buildRedactedPreview(input, secretValues)
              };
              return withConnectorWriteLease({
                leaseProvider,
                monitor,
                onLeaseStarted,
                onLeaseConsumed,
                onLeaseFailed,
                leaseRequest,
                context,
                execute: async () => {
                  const result = await client.callTool({ name: remoteName, arguments: input });
                  return {
                    ok: result?.isError !== true,
                    connectorId: connector.id,
                    tool: remoteName,
                    isError: result?.isError === true,
                    text: mcpContentText(result, secretValues)
                  };
                }
              });
            }
          });
          registered.push({ name: fullName, shortName: remoteName, readOnly: false });
        }
      }
      this.#connections.set(connector.id, { client, transport });
      this.#controlKernel?.registerDomainCleanup?.(`connector:${connector.id}`, () => client.close().catch(() => {}));
      return registered;
    } catch (error) {
      await client.close().catch(() => {});
      const safe = redactConnectorSecrets(error instanceof Error ? error.message : String(error), secretValues);
      throw new Error(`CONNECTOR_MCP_CONNECT_FAILED:${connector.id}:${safe}`);
    }
  }

  async close() {
    const allIds = new Set([...this.#registeredDomains, ...this.#connections.keys()]);
    for (const connectorId of allIds) {
      const revoked = this.#controlKernel?.revokeExtensionDomain?.(`connector:${connectorId}`, 'CONNECTOR_HOST_CLOSED');
      if (revoked?.cleanupHandlers?.length) {
        for (const cleanup of revoked.cleanupHandlers) {
          await Promise.resolve(cleanup()).catch(() => {});
        }
      } else {
        await this.#connections.get(connectorId)?.client?.close?.().catch(() => {});
      }
    }
    this.#connections.clear();
    this.#registeredDomains.clear();
  }
}

export async function testConnectorConnection(connector, {
  env = process.env,
  secrets = {},
  fetchImpl = globalThis.fetch,
  allowPrivateHostsForTest = false,
  timeoutMs = 15_000
} = {}) {
  const startedAt = Date.now();
  const secretState = connectorSecretStatus(connector, { env, secrets });
  if (connector.type === 'github') {
    const { headers, secretValues } = resolveAuthHeaders(connector, { env, secrets });
    const hasAuth = Boolean(headers.Authorization);
    const probePath = hasAuth
      ? '/user'
      : (connector.defaultOwner && connector.defaultRepo
        ? `/repos/${connector.defaultOwner}/${connector.defaultRepo}`
        : '/rate_limit');
    try {
      const target = buildConnectorUrl(connector.baseUrl, probePath);
      const res = await performConnectorHttp({
        url: target,
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...headers
        },
        secretValues,
        fetchImpl,
        allowPrivateHostsForTest,
        timeoutMs
      });
      const login = isPlainObject(res.data) ? res.data.login : undefined;
      return {
        ok: res.ok,
        connectorId: connector.id,
        type: 'github',
        status: res.status,
        latencyMs: Date.now() - startedAt,
        secretStatus: secretState.status,
        summary: res.ok
          ? (login ? `已连接 GitHub（认证用户：${login}）` : `已连接 GitHub（HTTP ${res.status}）`)
          : `GitHub 响应失败（HTTP ${res.status}）`,
        ...(!res.ok ? { error: res.text.slice(0, 400) } : {})
      };
    } catch (error) {
      return {
        ok: false,
        connectorId: connector.id,
        type: 'github',
        latencyMs: Date.now() - startedAt,
        secretStatus: secretState.status,
        summary: '连接 GitHub 失败',
        error: redactConnectorSecrets(error instanceof Error ? error.message : String(error), secretValues).slice(0, 400)
      };
    }
  }

  if (connector.type === 'http') {
    const { headers, secretValues } = resolveAuthHeaders(connector, { env, secrets });
    const probePath = connector.healthPath ?? '';
    try {
      const target = buildConnectorUrl(connector.baseUrl, probePath);
      const res = await performConnectorHttp({
        url: target,
        method: 'GET',
        headers,
        secretValues,
        fetchImpl,
        allowPrivateHostsForTest,
        timeoutMs
      });
      return {
        ok: res.ok,
        connectorId: connector.id,
        type: 'http',
        status: res.status,
        latencyMs: Date.now() - startedAt,
        secretStatus: secretState.status,
        summary: res.ok ? `HTTP 连接正常（状态码 ${res.status}）` : `HTTP 返回错误状态码 ${res.status}`,
        ...(!res.ok ? { error: res.text.slice(0, 400) } : {})
      };
    } catch (error) {
      return {
        ok: false,
        connectorId: connector.id,
        type: 'http',
        latencyMs: Date.now() - startedAt,
        secretStatus: secretState.status,
        summary: 'HTTP 连接失败',
        error: redactConnectorSecrets(error instanceof Error ? error.message : String(error), secretValues).slice(0, 400)
      };
    }
  }

  // type === 'mcp'
  const client = new Client({ name: 'dda-probe', version: '0.1.0' });
  let secretValues = [];
  try {
    const created = await createMcpClientTransport(connector, {
      env,
      secrets,
      fetchImpl,
      allowPrivateHostsForTest
    });
    secretValues = created.secretValues;
    await client.connect(created.transport);
    const listing = await client.listTools();
    const rawTools = Array.isArray(listing?.tools) ? listing.tools.slice(0, MAX_CONNECTOR_TOOLS) : [];
    const tools = rawTools
      .filter((item) => typeof item?.name === 'string' && item.name.trim())
      .map((item) => {
        const readOnly = connector.readOnlyTools.includes(item.name) || item?.annotations?.readOnlyHint === true;
        return {
          name: item.name,
          readOnly,
          exposed: readOnly || connector.allowWrite === true,
          description: redactConnectorSecrets(String(item.description ?? '').slice(0, 160), secretValues)
        };
      });
    return {
      ok: true,
      connectorId: connector.id,
      type: 'mcp',
      transport: connector.transport,
      latencyMs: Date.now() - startedAt,
      secretStatus: secretState.status,
      toolCount: tools.length,
      tools,
      summary: `MCP 连接成功，发现 ${tools.length} 个工具（只读 ${tools.filter((t) => t.readOnly).length} / 写入 ${tools.filter((t) => !t.readOnly).length}）`
    };
  } catch (error) {
    return {
      ok: false,
      connectorId: connector.id,
      type: 'mcp',
      transport: connector.transport,
      latencyMs: Date.now() - startedAt,
      secretStatus: secretState.status,
      summary: 'MCP 连接失败',
      error: redactConnectorSecrets(error instanceof Error ? error.message : String(error), secretValues).slice(0, 400)
    };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function loadAndCreateConnectorHost({
  configPath,
  secretsPath,
  wechatConfigPath,
  wechatSecretsPath,
  wechatStatePath,
  env = process.env,
  fetchImpl = globalThis.fetch,
  allowPrivateHostsForTest = false
} = {}) {
  const resolvedWechatConfig = wechatConfigPath ?? defaultWechatConfigPath(env);
  const resolvedWechatSecrets = wechatSecretsPath ?? defaultWechatSecretsPath(env);
  const resolvedWechatState = wechatStatePath ?? defaultWechatStatePath(env);
  const [config, secrets, wechatConfig, wechatTokenInfo, wechatState] = await Promise.all([
    loadConnectorsConfig(configPath),
    loadConnectorSecrets(secretsPath),
    loadWechatConfig(resolvedWechatConfig, { allowPrivateHostsForTest }).catch(() => null),
    resolveWechatBotToken({ secretsPath: resolvedWechatSecrets, env }).catch(() => ({ token: '', source: 'none' })),
    loadWechatState(resolvedWechatState).catch(() => null)
  ]);
  const wechat = wechatConfig && wechatTokenInfo?.token
    ? {
        config: wechatConfig,
        botToken: wechatTokenInfo.token,
        statePath: resolvedWechatState,
        initialState: wechatState
      }
    : null;
  return new ConnectorHost({ config, secrets, env, fetchImpl, allowPrivateHostsForTest, wechat });
}

export const createConnectorHost = (options) => new ConnectorHost(options);
