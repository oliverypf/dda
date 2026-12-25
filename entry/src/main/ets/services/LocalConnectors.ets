import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { http } from '@kit.NetworkKit';
import { url } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  isNetworkTargetAllowed,
  NetworkTargetOption,
  PUBLIC_NETWORK_TARGET
} from '@dda/workbench-shared';
import { resolveDataRoot } from './LocalDataRoot';
import { publishText } from './LocalFileIO';
import { runBridgeCommand } from './LocalExecBridge';
import { WorkbenchStore } from './WorkbenchStore';

export interface ConnectorRecord {
  id: string;
  name: string;
  description: string;
  type: string; // 'github' | 'http' | 'mcp-http' | 'mcp-stdio'
  enabled: boolean;
  allowWrite: boolean;
  baseUrl: string;
  defaultOwner?: string;
  defaultRepo?: string;
  healthPath?: string;
  command?: string;
  args?: string[];
  authType: string; // 'none' | 'bearer' | 'header'
  headerName?: string;
  hasSecret: boolean;
  readOnlyTools: string[];
  updatedAtMs: number;
}

export interface ConnectorTemplate {
  id: string;
  name: string;
  description: string;
  type: string;
  baseUrl: string;
  healthPath: string;
  authType: string;
  headerName?: string;
  command?: string;
  args?: string[];
  allowWrite: boolean;
}

export interface ConnectorUpsertInput {
  id: string;
  name: string;
  description: string;
  type: string;
  enabled: boolean;
  allowWrite: boolean;
  baseUrl: string;
  defaultOwner?: string;
  defaultRepo?: string;
  healthPath?: string;
  command?: string;
  args?: string[];
  authType: string;
  headerName?: string;
  readOnlyTools?: string[];
  secretValue?: string;
  clearSecret?: boolean;
}

export interface ConnectorTestResult {
  ok: boolean;
  status?: number;
  toolNames: string[];
  message: string;
  latencyMs: number;
}

export interface ConnectorCallResult {
  ok: boolean;
  readOnly: boolean;
  status?: number;
  networkTarget: string;
  data?: string;
  errorCode?: string;
  message: string;
}

interface ConnectorsFilePayload {
  schemaVersion: string;
  connectors: ConnectorRecord[];
}

interface McpRpcParams {
  protocolVersion?: string;
  capabilities?: Record<string, Object>;
  clientInfo?: McpClientInfo;
  name?: string;
  arguments?: Record<string, Object>;
}

interface McpClientInfo {
  name: string;
  version: string;
}

interface McpRpcRequest {
  jsonrpc: string;
  id: number;
  method: string;
  params: McpRpcParams;
}

interface McpToolItem {
  name?: string;
  description?: string;
}

interface McpToolsResult {
  tools?: McpToolItem[];
}

interface McpRpcResponse {
  result?: McpToolsResult | Object;
  error?: McpRpcError;
}

interface McpRpcError {
  code?: number;
  message?: string;
}

export const CONNECTOR_TEMPLATES: ConnectorTemplate[] = [
  {
    id: 'github',
    name: 'GitHub',
    description: '读取仓库、Issue、PR 状态（写入需开启允许写入并经过人工审批）。',
    type: 'github',
    baseUrl: 'https://api.github.com',
    healthPath: '/meta',
    authType: 'bearer',
    allowWrite: false
  },
  {
    id: 'rest-api',
    name: '通用 REST / Webhook',
    description: '接入任意受白名单管控的 HTTP/HTTPS REST 或 Webhook 服务。',
    type: 'http',
    baseUrl: 'https://api.example.com',
    healthPath: '/health',
    authType: 'header',
    headerName: 'X-API-Key',
    allowWrite: false
  },
  {
    id: 'mcp-http',
    name: 'HTTP MCP 服务',
    description: '直连支持 Streamable HTTP JSON-RPC 的远程 MCP Server。',
    type: 'mcp-http',
    baseUrl: 'https://mcp.example.com/mcp',
    healthPath: '',
    authType: 'bearer',
    allowWrite: false
  },
  {
    id: 'mcp-stdio',
    name: '本机命令桥 MCP (stdio)',
    description: '通过本机命令桥调用本地 stdio MCP 服务（需启用 Local Exec Bridge）。',
    type: 'mcp-stdio',
    baseUrl: '',
    healthPath: '',
    authType: 'none',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-everything'],
    allowWrite: false
  }
];

function secretAliasFor(connectorId: string): string {
  return 'connector:' + connectorId.trim().toLowerCase();
}

interface NormalizedAllowlistUrl {
  origin: string;
  host: string;
  port: number;
  scheme: string;
  path: string;
}

interface HttpJsonResponse {
  status: number;
  text: string;
}

function normalizeUrlForAllowlist(rawUrl: string): NormalizedAllowlistUrl | undefined {
  try {
    const parsed = url.URL.parseURL(rawUrl.trim());
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') { return undefined; }
    const port = parsed.port ? Number(parsed.port) : (scheme === 'https' ? 443 : 80);
    return {
      origin: parsed.origin,
      host: parsed.hostname.toLowerCase(),
      port: port,
      scheme: scheme,
      path: parsed.pathname || '/'
    };
  } catch (_) {
    return undefined;
  }
}

export class LocalConnectorStore {
  private readonly context: common.UIAbilityContext;
  private readonly workbenchStore: WorkbenchStore;
  private static writeQueue: Promise<void> = Promise.resolve();

  constructor(context: common.UIAbilityContext, workbenchStore?: WorkbenchStore) {
    this.context = context;
    this.workbenchStore = workbenchStore ?? new WorkbenchStore(context);
  }

  private directory(): string {
    return resolveDataRoot(this.context);
  }

  private filePath(): string {
    return this.directory() + '/connectors.json';
  }

  listTemplates(): ConnectorTemplate[] {
    return CONNECTOR_TEMPLATES.slice();
  }

  async listConnectors(): Promise<ConnectorRecord[]> {
    await LocalConnectorStore.writeQueue;
    try {
      const raw = await fs.readText(this.filePath());
      const parsed = JSON.parse(raw) as ConnectorsFilePayload;
      if (parsed && Array.isArray(parsed.connectors)) {
        return parsed.connectors;
      }
      return [];
    } catch (err) {
      if ((err as BusinessError).code === 13900002) {
        return [];
      }
      return [];
    }
  }

  async getConnector(id: string): Promise<ConnectorRecord | undefined> {
    const all = await this.listConnectors();
    const target = id.trim().toLowerCase();
    return all.find((c: ConnectorRecord) => c.id === target);
  }

  private saveAll(records: ConnectorRecord[]): Promise<void> {
    const payload: ConnectorsFilePayload = {
      schemaVersion: '1.0',
      connectors: records
    };
    const data = JSON.stringify(payload);
    const dir = this.directory();
    const target = this.filePath();
    const task = LocalConnectorStore.writeQueue.then(() => publishText(dir, target, data, true));
    LocalConnectorStore.writeQueue = task.catch(() => {});
    return task;
  }

  async upsertConnector(input: ConnectorUpsertInput): Promise<ConnectorRecord> {
    const id = (input.id ?? '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,47}$/.test(id)) {
      throw new Error('连接器 ID 仅允许小写字母、数字、点、下划线和连字符（1-48 字符）');
    }
    const all = await this.listConnectors();
    const existingIdx = all.findIndex((c: ConnectorRecord) => c.id === id);
    const existingHasSecret = existingIdx >= 0 ? all[existingIdx].hasSecret : false;
    let hasSecret = existingHasSecret;
    if (input.clearSecret) {
      await this.workbenchStore.deleteNamedSecret(secretAliasFor(id));
      hasSecret = false;
    } else if (input.secretValue && input.secretValue.trim().length > 0) {
      await this.workbenchStore.saveNamedSecret(secretAliasFor(id), input.secretValue.trim());
      hasSecret = true;
    }
    const record: ConnectorRecord = {
      id: id,
      name: (input.name ?? '').trim() || id,
      description: (input.description ?? '').trim().slice(0, 300),
      type: input.type || 'http',
      enabled: input.enabled !== false,
      allowWrite: input.allowWrite === true,
      baseUrl: (input.baseUrl ?? '').trim().replace(/\/+$/, ''),
      defaultOwner: input.defaultOwner?.trim() || undefined,
      defaultRepo: input.defaultRepo?.trim() || undefined,
      healthPath: input.healthPath?.trim() || undefined,
      command: input.command?.trim() || undefined,
      args: input.args ? input.args.slice() : undefined,
      authType: input.authType || 'none',
      headerName: input.headerName?.trim() || undefined,
      hasSecret: hasSecret,
      readOnlyTools: input.readOnlyTools ? input.readOnlyTools.slice() : [],
      updatedAtMs: Date.now()
    };
    if (existingIdx >= 0) {
      all[existingIdx] = record;
    } else {
      all.push(record);
    }
    await this.saveAll(all);
    return record;
  }

  async deleteConnector(id: string): Promise<boolean> {
    const target = id.trim().toLowerCase();
    const all = await this.listConnectors();
    const filtered = all.filter((c: ConnectorRecord) => c.id !== target);
    if (filtered.length === all.length) { return false; }
    await this.workbenchStore.deleteNamedSecret(secretAliasFor(target));
    await this.saveAll(filtered);
    return true;
  }

  private async buildAuthHeaders(connector: ConnectorRecord): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'User-Agent': 'dda-harmonyos/1.0'
    };
    if (connector.type === 'github') {
      headers['Accept'] = 'application/vnd.github+json';
    }
    if (connector.authType === 'none' || !connector.hasSecret) {
      return headers;
    }
    const secret = await this.workbenchStore.loadNamedSecret(secretAliasFor(connector.id));
    if (!secret) {
      return headers;
    }
    if (connector.authType === 'bearer') {
      headers['Authorization'] = 'Bearer ' + secret;
    } else if (connector.authType === 'header' && connector.headerName) {
      headers[connector.headerName] = secret;
    }
    return headers;
  }

  private checkAllowlist(targetUrl: string, method: string, networkTargets: NetworkTargetOption[]): boolean {
    const parsed = normalizeUrlForAllowlist(targetUrl);
    if (!parsed) { return false; }
    return isNetworkTargetAllowed(networkTargets, {
      host: parsed.host,
      port: parsed.port,
      scheme: parsed.scheme,
      method: method.toUpperCase()
    });
  }

  async httpJsonRequest(targetUrl: string, method: string, headers: Record<string, string>,
    body?: string): Promise<HttpJsonResponse> {
    const req = http.createHttp();
    try {
      const httpMethod = method.toUpperCase() === 'POST' ? http.RequestMethod.POST : http.RequestMethod.GET;
      const resp = await req.request(targetUrl, {
        method: httpMethod,
        header: headers,
        extraData: body,
        connectTimeout: 15000,
        readTimeout: 25000,
        usingCache: false,
        maxRedirects: 0
      });
      const text = typeof resp.result === 'string' ? resp.result : JSON.stringify(resp.result ?? '');
      return { status: resp.responseCode, text: text.slice(0, 24000) };
    } finally {
      req.destroy();
    }
  }

  async testConnector(id: string, networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET],
    bridgeUrl: string = '', bridgeToken: string = '', workspaceRoot: string = ''): Promise<ConnectorTestResult> {
    const started = Date.now();
    const connector = await this.getConnector(id);
    if (!connector) {
      return { ok: false, toolNames: [], message: '未找到连接器：' + id, latencyMs: 1 };
    }
    if (connector.type === 'mcp-stdio') {
      if (!bridgeUrl.trim()) {
        return { ok: false, toolNames: [], message: 'stdio MCP 需要先配置并连接本机命令桥（Local Exec Bridge）', latencyMs: Date.now() - started };
      }
      const probe = await runBridgeCommand(bridgeUrl, bridgeToken, connector.command ?? 'node',
        ['--version'], workspaceRoot, 10000);
      return {
        ok: probe.exitCode === 0,
        toolNames: [],
        message: probe.exitCode === 0 ? '命令桥可用，运行时响应：' + probe.stdout.trim().slice(0, 80) : ('检测失败：' + probe.stderr.slice(0, 120)),
        latencyMs: Date.now() - started
      };
    }
    if (!connector.baseUrl) {
      return { ok: false, toolNames: [], message: '连接器缺少服务地址', latencyMs: Date.now() - started };
    }
    try {
      const headers = await this.buildAuthHeaders(connector);
      if (connector.type === 'mcp-http') {
        if (!this.checkAllowlist(connector.baseUrl, 'POST', networkTargets)) {
          return { ok: false, toolNames: [], message: '目标地址不在允许的网络访问范围内：' + connector.baseUrl, latencyMs: Date.now() - started };
        }
        headers['Content-Type'] = 'application/json';
        const listReq: McpRpcRequest = {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {}
        };
        const resp = await this.httpJsonRequest(connector.baseUrl, 'POST', headers, JSON.stringify(listReq));
        const ok = resp.status >= 200 && resp.status < 300;
        const toolNames: string[] = [];
        if (ok) {
          try {
            const parsed = JSON.parse(resp.text) as McpRpcResponse;
            const toolsObj = parsed.result as McpToolsResult | undefined;
            if (toolsObj && Array.isArray(toolsObj.tools)) {
              for (let i = 0; i < toolsObj.tools.length; i += 1) {
                const name = toolsObj.tools[i].name;
                if (name) { toolNames.push(name); }
              }
            }
          } catch (_) {}
        }
        return {
          ok: ok,
          status: resp.status,
          toolNames: toolNames,
          message: ok ? ('MCP 连接成功，发现 ' + toolNames.length + ' 个工具') : ('MCP 返回 HTTP ' + resp.status),
          latencyMs: Date.now() - started
        };
      }
      const probePath = connector.healthPath ?? '';
      const targetUrl = probePath ? (connector.baseUrl + (probePath.startsWith('/') ? probePath : '/' + probePath)) : connector.baseUrl;
      if (!this.checkAllowlist(targetUrl, 'GET', networkTargets)) {
        return { ok: false, toolNames: [], message: '目标地址不在允许的网络访问范围内：' + targetUrl, latencyMs: Date.now() - started };
      }
      const resp = await this.httpJsonRequest(targetUrl, 'GET', headers);
      const ok = resp.status >= 200 && resp.status < 300;
      return {
        ok: ok,
        status: resp.status,
        toolNames: [],
        message: ok ? ('连接正常（HTTP ' + resp.status + '）') : ('连接异常（HTTP ' + resp.status + '）'),
        latencyMs: Date.now() - started
      };
    } catch (err) {
      return {
        ok: false,
        toolNames: [],
        message: '连接失败：' + ((err as Error).message ?? '网络错误'),
        latencyMs: Date.now() - started
      };
    }
  }

  isActionReadOnly(connector: ConnectorRecord, method: string, mcpToolName: string): boolean {
    if (connector.type === 'mcp-http' || connector.type === 'mcp-stdio') {
      const target = mcpToolName.trim().toLowerCase();
      if (connector.readOnlyTools.some((t: string) => t.trim().toLowerCase() === target)) {
        return true;
      }
      return /^(?:list|get|read|search|find|fetch|query|inspect)_/.test(target);
    }
    const upper = (method || 'GET').toUpperCase();
    return upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS';
  }

  async callConnector(id: string, method: string, path: string, mcpToolName: string, bodyJson: string,
    networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]): Promise<ConnectorCallResult> {
    const connector = await this.getConnector(id);
    if (!connector) {
      return { ok: false, readOnly: true, networkTarget: '', errorCode: 'CONNECTOR_NOT_FOUND', message: '未找到连接器：' + id };
    }
    if (!connector.enabled) {
      return { ok: false, readOnly: true, networkTarget: '', errorCode: 'CONNECTOR_DISABLED', message: '连接器已停用：' + id };
    }
    const readOnly = this.isActionReadOnly(connector, method, mcpToolName);
    if (!readOnly && !connector.allowWrite) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: connector.baseUrl,
        errorCode: 'CONNECTOR_WRITE_DISABLED',
        message: '连接器「' + connector.name + '」未开启写入权限（请在设置 → 连接器中开启）。'
      };
    }
    if (connector.type === 'mcp-http') {
      const targetUrl = connector.baseUrl;
      if (!this.checkAllowlist(targetUrl, 'POST', networkTargets)) {
        return {
          ok: false,
          readOnly: readOnly,
          networkTarget: 'POST ' + targetUrl,
          errorCode: 'NETWORK_TARGET_NOT_ALLOWED',
          message: '目标地址不在允许的网络访问范围内：' + targetUrl
        };
      }
      let parsedArgs: Record<string, Object> = {};
      if (bodyJson.trim()) {
        try {
          parsedArgs = JSON.parse(bodyJson) as Record<string, Object>;
        } catch (_) {
          return { ok: false, readOnly: readOnly, networkTarget: 'POST ' + targetUrl, errorCode: 'INVALID_ARGS_JSON', message: 'MCP 参数必须是有效 JSON 对象。' };
        }
      }
      const headers = await this.buildAuthHeaders(connector);
      headers['Content-Type'] = 'application/json';
      const rpcReq: McpRpcRequest = {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: mcpToolName,
          arguments: parsedArgs
        }
      };
      try {
        const resp = await this.httpJsonRequest(targetUrl, 'POST', headers, JSON.stringify(rpcReq));
        const ok = resp.status >= 200 && resp.status < 300;
        return {
          ok: ok,
          readOnly: readOnly,
          status: resp.status,
          networkTarget: 'POST ' + targetUrl,
          data: resp.text,
          errorCode: ok ? undefined : ('HTTP_' + resp.status),
          message: ok ? 'MCP 调用成功' : ('MCP 返回 HTTP ' + resp.status)
        };
      } catch (err) {
        return {
          ok: false,
          readOnly: readOnly,
          networkTarget: 'POST ' + targetUrl,
          errorCode: 'CONNECTOR_HTTP_ERROR',
          message: (err as Error).message ?? 'MCP 调用失败'
        };
      }
    }

    const upperMethod = (method || 'GET').toUpperCase();
    const relPath = path.trim() ? (path.trim().startsWith('/') ? path.trim() : '/' + path.trim()) : '';
    const targetUrl = connector.baseUrl + relPath;
    if (!this.checkAllowlist(targetUrl, upperMethod, networkTargets)) {
      return {
        ok: false,
        readOnly: readOnly,
        networkTarget: upperMethod + ' ' + targetUrl,
        errorCode: 'NETWORK_TARGET_NOT_ALLOWED',
        message: '目标地址不在允许的网络访问范围内：' + targetUrl
      };
    }
    const headers = await this.buildAuthHeaders(connector);
    if (bodyJson.trim() && upperMethod !== 'GET') {
      headers['Content-Type'] = 'application/json';
    }
    try {
      const resp = await this.httpJsonRequest(targetUrl, upperMethod, headers, upperMethod === 'GET' ? undefined : bodyJson);
      const ok = resp.status >= 200 && resp.status < 300;
      return {
        ok: ok,
        readOnly: readOnly,
        status: resp.status,
        networkTarget: upperMethod + ' ' + targetUrl,
        data: resp.text,
        errorCode: ok ? undefined : ('HTTP_' + resp.status),
        message: ok ? ('调用成功（HTTP ' + resp.status + '）') : ('连接器返回 HTTP ' + resp.status)
      };
    } catch (err) {
      return {
        ok: false,
        readOnly: readOnly,
        networkTarget: upperMethod + ' ' + targetUrl,
        errorCode: 'CONNECTOR_HTTP_ERROR',
        message: (err as Error).message ?? '连接器请求失败'
      };
    }
  }
}
