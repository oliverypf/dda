import { http } from '@kit.NetworkKit';
import { validateModelEndpoint } from './LocalModelTransport';

interface CatalogEntry {
  id: string;
}

interface Catalog {
  data: CatalogEntry[];
}

const RETRYABLE_CATALOG_STATUSES: number[] = [408, 429, 502, 503, 504];
const MAX_CATALOG_RETRIES: number = 2;

function isRetryableCatalogStatus(status: number): boolean {
  for (let i = 0; i < RETRYABLE_CATALOG_STATUSES.length; i += 1) {
    if (RETRYABLE_CATALOG_STATUSES[i] === status) {
      return true;
    }
  }
  return false;
}

function isRetryableCatalogError(message: string): boolean {
  const lower = (message ?? '').toLowerCase();
  return lower.indexOf('timeout') >= 0 ||
    lower.indexOf('timed out') >= 0 ||
    lower.indexOf('reset') >= 0 ||
    lower.indexOf('temporarily') >= 0 ||
    lower.indexOf('econnreset') >= 0;
}

function formatCatalogFailure(message: string): string {
  const lower = (message ?? '').toLowerCase();
  if (lower.indexOf('timeout') >= 0 || lower.indexOf('timed out') >= 0) {
    return '获取模型目录超时，请检查网络连接或服务响应速度后重试';
  }
  if (lower.indexOf('dns') >= 0 || lower.indexOf('enotfound') >= 0 || lower.indexOf('resolve') >= 0) {
    return '无法解析模型服务域名，请检查 Base URL 是否正确';
  }
  if (lower.indexOf('ssl') >= 0 || lower.indexOf('tls') >= 0 || lower.indexOf('certificate') >= 0) {
    return 'TLS 证书校验失败，请确认服务端 HTTPS 证书有效';
  }
  return message || '获取模型目录失败';
}

function sleepCatalogMs(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(() => resolve(), ms);
  });
}

export async function fetchModelCatalog(
  baseUrl: string,
  key: string,
  sessionHeader: string = '',
  provider: string = ''
): Promise<string[]> {
  const isAnthropic = provider.trim().toLowerCase() === 'anthropic' || baseUrl.trim().endsWith('/messages');
  const endpoint = validateModelEndpoint(baseUrl).replace(/\/(chat\/completions|responses|messages)$/, '/models');
  const headers: Record<string, string> = { 'Accept': 'application/json' };
  if (key) {
    if (isAnthropic) {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers['Authorization'] = 'Bearer ' + key;
    }
  }
  const cleanSession = sessionHeader.trim();
  if (cleanSession) {
    headers['X-DDA-Session'] = cleanSession;
  }

  let lastError: Error = new Error('获取模型目录失败');
  for (let attempt = 0; attempt <= MAX_CATALOG_RETRIES; attempt += 1) {
    const client = http.createHttp();
    try {
      const response = await client.request(endpoint, {
        method: http.RequestMethod.GET,
        header: headers,
        maxRedirects: 0,
        connectTimeout: 10000,
        readTimeout: 20000,
        maxLimit: 4 * 1024 * 1024,
        expectDataType: http.HttpDataType.STRING,
        usingCache: false
      });
      if (response.responseCode !== 200) {
        const statusErr = new Error('模型目录返回 HTTP ' + response.responseCode);
        if (attempt < MAX_CATALOG_RETRIES && isRetryableCatalogStatus(response.responseCode)) {
          lastError = statusErr;
          await sleepCatalogMs(400 * (attempt + 1));
          continue;
        }
        throw statusErr;
      }
      const catalog = JSON.parse(response.result as string) as Catalog;
      if (!catalog || !Array.isArray(catalog.data)) {
        throw new Error('服务未提供兼容的模型目录，请直接填写模型 ID');
      }
      return catalog.data
        .filter((item: CatalogEntry) => item && typeof item.id === 'string' && item.id.length > 0)
        .map((item: CatalogEntry) => item.id)
        .sort();
    } catch (err) {
      const rawMsg = (err as Error).message || '';
      lastError = new Error(formatCatalogFailure(rawMsg));
      if (attempt < MAX_CATALOG_RETRIES && isRetryableCatalogError(rawMsg)) {
        await sleepCatalogMs(400 * (attempt + 1));
        continue;
      }
      throw lastError;
    } finally {
      client.destroy();
    }
  }
  throw lastError;
}
