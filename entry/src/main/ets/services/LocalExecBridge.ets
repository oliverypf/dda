import { http } from '@kit.NetworkKit';
import { url, util } from '@kit.ArkTS';
import { LocalCommandResult } from './LocalCommandExecutor';
import { LocalWorkspace } from './LocalWorkspace';

const BRIDGE_HEALTH_TIMEOUT_MS: number = 8000;
const BRIDGE_DISCOVERY_TIMEOUT_MS: number = 1500;
const BRIDGE_EXEC_TIMEOUT_MS: number = 150000;
const MAX_BRIDGE_RESPONSE_BYTES: number = 512 * 1024;
const BRIDGE_DISCOVERY_PATH: string = '/.dda-bridge.json';

export interface ExecBridgeProbeResult {
  ok: boolean;
  message: string;
  nodeVersion?: string;
  platform?: string;
  root?: string;
  hasGitToken?: boolean;
}

export interface ResolvedExecBridge {
  url: string;
  token: string;
  source: string; // 'settings' | 'auto-discovered'
  nodeVersion?: string;
  root?: string;
  hasGitToken?: boolean;
}

interface BridgeDiscoveryRecord {
  url?: string;
  token?: string;
  pid?: number;
  root?: string;
}

interface BridgeHealthPayload {
  ok?: boolean;
  error?: string;
  nodeVersion?: string;
  platform?: string;
  root?: string;
  authRequired?: boolean;
  authValid?: boolean;
  hasGitToken?: boolean;
}

interface BridgeExecRequest {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  gitToken?: string;
}

interface BridgeExecPayload {
  ok?: boolean;
  error?: string;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
}

interface BridgeHttpResult {
  status: number;
  body: string;
}

export function validateExecBridgeUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed)) {
    trimmed = 'http://' + trimmed;
  }
  if (trimmed.length > 512) {
    throw new Error('本机命令桥地址过长');
  }
  let parsed: url.URL;
  try {
    parsed = url.URL.parseURL(trimmed);
  } catch (_) {
    throw new Error('本机命令桥地址格式无效，请输入如 http://127.0.0.1:18765');
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    throw new Error('本机命令桥地址仅支持 http:// 或 https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('本机命令桥地址不能包含用户名或密码');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error('本机命令桥仅允许连接本机回环地址（127.0.0.1 / localhost / ::1）');
  }
  return trimmed;
}

async function callBridgeHttp(
  endpoint: string,
  method: http.RequestMethod,
  token: string,
  body: string | undefined,
  timeoutMs: number,
  onAbort?: (fn: () => void) => void
): Promise<BridgeHttpResult> {
  const client = http.createHttp();
  const decoder = util.TextDecoder.create('utf-8', { ignoreBOM: true });
  let text = '';
  let bytesReceived = 0;
  let truncated = false;
  let aborted = false;
  let dataEnded = false;
  let resolveDataEnd: () => void = () => {};
  const dataEndPromise = new Promise<void>((resolve) => {
    resolveDataEnd = () => {
      if (!dataEnded) {
        dataEnded = true;
        resolve();
      }
    };
  });
  if (onAbort) {
    onAbort(() => {
      aborted = true;
      resolveDataEnd();
      try { client.destroy(); } catch (_) {}
    });
  }
  try {
    client.on('dataReceive', (chunk: ArrayBuffer) => {
      if (truncated || aborted) { return; }
      const remaining = MAX_BRIDGE_RESPONSE_BYTES - bytesReceived;
      if (chunk.byteLength > remaining) {
        const slice = new Uint8Array(chunk, 0, Math.max(0, remaining));
        text += decoder.decodeToString(slice, { stream: false });
        bytesReceived = MAX_BRIDGE_RESPONSE_BYTES;
        truncated = true;
        resolveDataEnd();
        try { client.destroy(); } catch (_) {}
      } else {
        text += decoder.decodeToString(new Uint8Array(chunk), { stream: true });
        bytesReceived += chunk.byteLength;
      }
    });
    client.on('dataEnd', () => {
      resolveDataEnd();
    });
    const headers: Record<string, string> = {
      'Accept': 'application/json'
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (token.trim()) {
      headers['Authorization'] = 'Bearer ' + token.trim();
    }
    const options: http.HttpRequestOptions = {
      method: method,
      header: headers,
      connectTimeout: Math.min(timeoutMs, 15000),
      readTimeout: timeoutMs,
      maxRedirects: 0
    };
    if (body !== undefined) {
      options.extraData = body;
    }
    let status: number;
    try {
      status = await client.requestInStream(endpoint, options);
    } catch (err) {
      resolveDataEnd();
      if (truncated && !aborted) {
        return { status: 200, body: text };
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
    await dataEndPromise;
    if (!truncated) {
      text += decoder.decodeToString(new Uint8Array(0), { stream: false });
    }
    return { status: status, body: text };
  } finally {
    resolveDataEnd();
    try { client.destroy(); } catch (_) {}
  }
}

export async function probeExecBridge(
  bridgeUrl: string,
  token: string = '',
  timeoutMs: number = BRIDGE_HEALTH_TIMEOUT_MS
): Promise<ExecBridgeProbeResult> {
  let cleanUrl: string;
  try {
    cleanUrl = validateExecBridgeUrl(bridgeUrl);
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
  if (!cleanUrl) {
    return { ok: false, message: '请先填写本机命令桥地址（例如 http://127.0.0.1:18765）' };
  }
  try {
    const res = await callBridgeHttp(cleanUrl + '/health', http.RequestMethod.GET, token, undefined, timeoutMs);
    if (res.status === 401) {
      return { ok: false, message: 'Token 校验失败（HTTP 401），请核对终端启动时打印的 Token。' };
    }
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, message: '命令桥返回 HTTP ' + res.status };
    }
    const payload = JSON.parse(res.body) as BridgeHealthPayload;
    if (!payload.ok) {
      return { ok: false, message: payload.error || '命令桥健康检查未通过' };
    }
    if (payload.authRequired && !token.trim()) {
      return { ok: false, message: '命令桥已开启鉴权，请填写启动时打印的 Token。' };
    }
    return {
      ok: true,
      nodeVersion: payload.nodeVersion ?? '',
      platform: payload.platform ?? '',
      root: payload.root ?? '',
      hasGitToken: Boolean(payload.hasGitToken),
      message: '已连接本机命令桥（Node ' + (payload.nodeVersion ?? 'unknown') + ' · ' + (payload.root ?? '') + '）'
    };
  } catch (err) {
    return { ok: false, message: '无法连接本机命令桥：' + ((err as Error).message || '请确认服务已启动') };
  }
}

export async function discoverExecBridge(
  workspace: LocalWorkspace,
  configuredUrl: string = '',
  configuredToken: string = ''
): Promise<ResolvedExecBridge | undefined> {
  const manualUrl = configuredUrl.trim();
  if (manualUrl) {
    try {
      const clean = validateExecBridgeUrl(manualUrl);
      if (clean) {
        const probe = await probeExecBridge(clean, configuredToken.trim(), BRIDGE_DISCOVERY_TIMEOUT_MS);
        if (probe.ok) {
          return {
            url: clean,
            token: configuredToken.trim(),
            source: 'settings',
            nodeVersion: probe.nodeVersion,
            root: probe.root,
            hasGitToken: Boolean(probe.hasGitToken)
          };
        }
      }
    } catch (_) {
      // Fall through to auto-discovery if manual URL is invalid or unreachable.
    }
  }
  let rawDiscovery = '';
  try {
    rawDiscovery = (await workspace.readBridgeDiscoveryFile()) ?? '';
  } catch (_) {
    return undefined;
  }
  if (!rawDiscovery.trim()) {
    return undefined;
  }
  let record: BridgeDiscoveryRecord;
  try {
    record = JSON.parse(rawDiscovery) as BridgeDiscoveryRecord;
  } catch (_) {
    return undefined;
  }
  const candidateUrl = typeof record.url === 'string' ? record.url.trim() : '';
  const candidateToken = typeof record.token === 'string' ? record.token.trim() : '';
  if (!candidateUrl) {
    return undefined;
  }
  let validatedCandidateUrl: string;
  try {
    validatedCandidateUrl = validateExecBridgeUrl(candidateUrl);
  } catch (_) {
    return undefined;
  }
  if (!validatedCandidateUrl) {
    return undefined;
  }
  const probe = await probeExecBridge(validatedCandidateUrl, candidateToken, BRIDGE_DISCOVERY_TIMEOUT_MS);
  if (!probe.ok) {
    return undefined;
  }
  return {
    url: validatedCandidateUrl,
    token: candidateToken,
    source: 'auto-discovered',
    nodeVersion: probe.nodeVersion,
    root: probe.root,
    hasGitToken: Boolean(probe.hasGitToken)
  };
}

const BRIDGE_MIN_TIMEOUT_MS: number = 1000;
const BRIDGE_MAX_TIMEOUT_MS: number = 600000;

export async function runBridgeCommand(
  bridgeUrl: string,
  token: string,
  command: string,
  args: string[],
  cwd: string = '',
  timeoutMs: number = 120000,
  onAbort?: (fn: () => void) => void,
  gitToken: string = ''
): Promise<LocalCommandResult> {
  const cleanUrl = validateExecBridgeUrl(bridgeUrl);
  if (!cleanUrl) {
    return { exitCode: 2, stdout: '', stderr: '未配置本机命令桥地址', truncated: false };
  }
  const boundedTimeoutMs = Math.max(
    BRIDGE_MIN_TIMEOUT_MS,
    Math.min(BRIDGE_MAX_TIMEOUT_MS, Math.trunc(timeoutMs || 120000))
  );
  const reqBody: BridgeExecRequest = {
    command: command,
    args: args,
    cwd: cwd,
    timeoutMs: boundedTimeoutMs
  };
  if (gitToken.trim()) {
    reqBody.gitToken = gitToken.trim();
  }
  try {
    const res = await callBridgeHttp(
      cleanUrl + '/exec',
      http.RequestMethod.POST,
      token,
      JSON.stringify(reqBody),
      Math.max(BRIDGE_EXEC_TIMEOUT_MS, boundedTimeoutMs + 15000),
      onAbort
    );
    if (res.status === 401) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: '本机命令桥鉴权失败（HTTP 401），请检查设置中的 Token。',
        truncated: false
      };
    }
    let payload: BridgeExecPayload;
    try {
      payload = JSON.parse(res.body) as BridgeExecPayload;
    } catch (_) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: '本机命令桥返回无效响应（HTTP ' + res.status + '）',
        truncated: false
      };
    }
    if (res.status < 200 || res.status >= 300 || !payload.ok) {
      return {
        exitCode: typeof payload.exitCode === 'number' ? payload.exitCode : 1,
        stdout: payload.stdout ?? '',
        stderr: payload.stderr || payload.error || ('本机命令桥执行失败（HTTP ' + res.status + '）'),
        truncated: Boolean(payload.truncated)
      };
    }
    return {
      exitCode: typeof payload.exitCode === 'number' ? payload.exitCode : 0,
      stdout: payload.stdout ?? '',
      stderr: payload.stderr ?? '',
      truncated: Boolean(payload.truncated)
    };
  } catch (err) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: '调用本机命令桥失败：' + ((err as Error).message || '连接中断'),
      truncated: false
    };
  }
}
