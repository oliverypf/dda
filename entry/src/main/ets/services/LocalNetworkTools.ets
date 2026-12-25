import { http } from '@kit.NetworkKit';
import { url, util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import {
  isExplicitlyAllowlistedHost,
  isNetworkTargetAllowed,
  NetworkTargetOption,
  ToolWebSource
} from '@dda/workbench-shared';
import { encodeUtf8 } from './LocalFileIO';
import { LocalWorkspace, workspaceParts } from './LocalWorkspace';

const WEB_TIMEOUT_MS: number = 25000;
const MAX_REDIRECT_HOPS: number = 4;
const SYNC_TREE_TIMEOUT_MS: number = 30000;
const SYNC_FILE_TIMEOUT_MS: number = 30000;
const MAX_RESPONSE_BYTES: number = 512 * 1024;
const MAX_SYNC_TREE_BYTES: number = 16 * 1024 * 1024;
const MAX_SYNC_BLOB_BYTES: number = 2 * 1024 * 1024;
const PAGE_TEXT_LIMIT: number = 16000;
const SEARCH_RESULT_LIMIT: number = 6;
const DEFAULT_SYNC_MAX_FILES: number = 60;
const HARD_SYNC_MAX_FILES: number = 200;

const BINARY_EXTENSIONS: string[] = [
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.icns', '.svgz',
  '.pdf', '.zip', '.tar', '.gz', '.7z', '.rar', '.mp4', '.mp3', '.wav', '.mov',
  '.wasm', '.so', '.dll', '.exe', '.msi', '.dmg', '.dylib', '.class', '.jar', '.har', '.hap',
  '.apk', '.ipa', '.db', '.sqlite', '.sqlite3',
  '.pptx', '.docx', '.xlsx', '.ttf', '.otf', '.woff', '.woff2', '.eot'
];

export interface NetworkFetchResult {
  ok: boolean;
  status: number;
  url: string;
  finalUrl?: string;
  redirectCount?: number;
  title?: string;
  text: string;
  truncated: boolean;
  errorCode?: string;
  nextAction?: string;
  message?: string;
  sources?: ToolWebSource[];
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResult {
  ok: boolean;
  engine: string;
  query: string;
  results: SearchHit[];
  errorCode?: string;
  nextAction?: string;
  message?: string;
  sources?: ToolWebSource[];
}

export interface ParsedGitRemote {
  provider: string; // 'github' | 'gitee' | 'custom'
  owner: string;
  repo: string;
  apiBase: string;
  rawBase: string;
  displayUrl: string;
}

export interface SyncRepoResult {
  ok: boolean;
  provider: string;
  repo: string;
  branch: string;
  mode: string;
  totalRemoteFiles: number;
  added: string[];
  updated: string[];
  unchangedCount: number;
  skipped: string[];
  errors: string[];
  message: string;
  pushed?: string[];
  deleted?: string[];
  commitSha?: string;
  errorCode?: string;
  nextAction?: string;
}

interface GitRefObject {
  sha?: string;
  type?: string;
}

interface GitRefResponse {
  object?: GitRefObject;
}

interface GitCommitTreeRef {
  sha?: string;
}

interface GitCommitInfoResponse {
  sha?: string;
  tree?: GitCommitTreeRef;
}

interface GitBlobCreateRequest {
  content: string;
  encoding: string;
}

interface GitBlobCreateResponse {
  sha?: string;
}

interface GitTreeEntryInput {
  path: string;
  mode: string;
  type: string;
  sha: string | null;
}

interface GitTreeCreateRequest {
  base_tree: string;
  tree: GitTreeEntryInput[];
}

interface GitTreeCreateResponse {
  sha?: string;
}

interface GitCommitCreateRequest {
  message: string;
  tree: string;
  parents: string[];
}

interface GitCommitCreateResponse {
  sha?: string;
}

interface GitRefUpdateRequest {
  sha: string;
  force: boolean;
}

interface GiteeContentWriteRequest {
  content: string;
  message: string;
  branch: string;
  sha?: string;
}

interface GiteeCommitRef {
  sha?: string;
}

interface GiteeContentWriteResponse {
  commit?: GiteeCommitRef;
}

interface HttpCallResult {
  status: number;
  body: string;
  truncated: boolean;
  location?: string;
}

interface RemoteTreeItem {
  path?: string;
  type?: string;
  sha?: string;
  size?: number;
}

interface RemoteTreeResponse {
  sha?: string;
  truncated?: boolean;
  tree?: RemoteTreeItem[];
  message?: string;
}

interface RemoteRepoMetadata {
  default_branch?: string;
}

interface RemoteTreeFetchResult {
  ok: boolean;
  status: number;
  apiTruncated: boolean;
  items: RemoteTreeItem[];
  errorMessage: string;
}

interface ExaRpcContentItem {
  type?: string;
  text?: string;
}

interface ExaRpcResult {
  content?: ExaRpcContentItem[];
  isError?: boolean;
}

interface ExaRpcEnvelope {
  id?: number;
  result?: ExaRpcResult;
}

interface ExaRpcRequestArgs {
  query: string;
  numResults: number;
}

interface ExaRpcRequestParams {
  name: string;
  arguments: ExaRpcRequestArgs;
}

interface ExaRpcRequest {
  jsonrpc: string;
  id: number;
  method: string;
  params: ExaRpcRequestParams;
}

export interface ValidatedNetworkUrl {
  parsed?: url.URL;
  error: string;
}

export interface ReadableTextResult {
  title: string;
  text: string;
}

export interface DetectedGitRemote {
  repoUrl: string;
  branch: string;
}

function isPrivateOrLocalIpv4(a: number, b: number): boolean {
  if (a === 10 || a === 127 || a === 0) { return true; }
  if (a === 169 && b === 254) { return true; }
  if (a === 192 && b === 168) { return true; }
  if (a === 172 && b >= 16 && b <= 31) { return true; }
  if (a === 100 && b >= 64 && b <= 127) { return true; }
  if (a >= 224 && a <= 239) { return true; }
  if (a >= 240) { return true; }
  return false;
}

function isPrivateOrLocalHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) { return true; }
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0' || host === '::') {
    return true;
  }
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    return isPrivateOrLocalIpv4(Number(ipv4Match[1]), Number(ipv4Match[2]));
  }
  if (host.includes(':')) {
    // Loopback / unspecified in expanded or compressed IPv6 forms (e.g. 0:0:0:0:0:0:0:1, 0::1, ::0)
    if (/^(?:0{1,4}:)*0{0,3}[01]$/.test(host) || /^0*::0*[01]?$/.test(host)) {
      return true;
    }
    // IPv4-mapped or IPv4-compatible IPv6 with dotted-quad suffix (::ffff:127.0.0.1, 0:0:0:0:0:ffff:10.0.0.1, ::127.0.0.1)
    const mappedDotted = /(?:^|:)(?:ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (mappedDotted) {
      return isPrivateOrLocalIpv4(Number(mappedDotted[1]), Number(mappedDotted[2]));
    }
    // IPv4-mapped IPv6 normalized to hex hextets by URL parser (e.g. ::ffff:7f00:1, 0:0:0:0:0:ffff:a9fe:a9fe)
    const mappedHex = /(?:^|:)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const a = (hi >> 8) & 0xff;
      const b = hi & 0xff;
      return isPrivateOrLocalIpv4(a, b);
    }
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    if (/^(?:f[cd]|fe[89ab]|ff)[0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host) ||
      host.startsWith('fc') || host.startsWith('fd') || host.startsWith('ff')) {
      return true;
    }
  }
  return false;
}

export function validateNetworkRequestUrl(
  rawUrl: string,
  method: string,
  networkTargets: NetworkTargetOption[]
): ValidatedNetworkUrl {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { error: 'URL 长度无效或为空。' };
  }
  let parsed: url.URL;
  try {
    parsed = url.URL.parseURL(trimmed);
  } catch (_) {
    return { error: 'URL 格式无效：' + trimmed };
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (scheme !== 'https' && scheme !== 'http') {
    return { error: '仅支持 http/https 协议。' };
  }
  if (parsed.username || parsed.password) {
    return { error: '不允许在 URL 中携带用户名或密码。' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) {
    return { error: 'URL 缺少有效主机名。' };
  }
  const port = parsed.port ? Number(parsed.port) : (scheme === 'http' ? 80 : 443);
  if (!isNetworkTargetAllowed(networkTargets, { host: host, scheme: scheme, port: port, method: method })) {
    if (!networkTargets.length) {
      return { error: '当前网络访问已关闭（设置中的网络访问范围为空数组 [] 或无效）。' };
    }
    return { error: '目标主机 ' + host + ' 不在当前网络访问允许名单中。' };
  }
  if (isPrivateOrLocalHost(host) && !isExplicitlyAllowlistedHost(networkTargets, host)) {
    return { error: '出于安全限制，默认禁止访问本机或内网地址：' + host + '（如需访问请在网络白名单中显式配置）。' };
  }
  return { parsed: parsed, error: '' };
}

async function performHttpRequest(
  endpoint: string,
  method: http.RequestMethod,
  headers: Record<string, string>,
  body?: string,
  maxBytes: number = MAX_RESPONSE_BYTES,
  timeoutMs: number = WEB_TIMEOUT_MS,
  onAbort?: (fn: () => void) => void
): Promise<HttpCallResult> {
  const client = http.createHttp();
  const decoder = util.TextDecoder.create('utf-8', { ignoreBOM: true });
  let text = '';
  let bytesReceived = 0;
  let truncated = false;
  let aborted = false;
  let locationHeader = '';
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
    client.on('headersReceive', (headerObj: Object) => {
      const record = headerObj as Record<string, Object>;
      if (!record || typeof record !== 'object') { return; }
      const keys = Object.keys(record);
      for (let i = 0; i < keys.length; i += 1) {
        if (keys[i].toLowerCase() === 'location') {
          const val = record[keys[i]];
          if (typeof val === 'string' && val.trim().length > 0) {
            locationHeader = val.trim();
          } else if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'string') {
            locationHeader = (val[0] as string).trim();
          }
          break;
        }
      }
    });
    client.on('dataReceive', (chunk: ArrayBuffer) => {
      if (truncated || aborted) { return; }
      if (maxBytes > 0) {
        const remaining = maxBytes - bytesReceived;
        if (chunk.byteLength > remaining) {
          const slice = new Uint8Array(chunk, 0, Math.max(0, remaining));
          text += decoder.decodeToString(slice, { stream: false });
          bytesReceived = maxBytes;
          truncated = true;
          resolveDataEnd();
          try { client.destroy(); } catch (_) {}
          return;
        }
      }
      text += decoder.decodeToString(new Uint8Array(chunk), { stream: true });
      bytesReceived += chunk.byteLength;
    });
    client.on('dataEnd', () => {
      resolveDataEnd();
    });
    const options: http.HttpRequestOptions = {
      method: method,
      header: headers,
      connectTimeout: timeoutMs,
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
        return { status: 200, body: text, truncated: true };
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
    await dataEndPromise;
    if (!truncated) {
      text += decoder.decodeToString(new Uint8Array(0), { stream: false });
    }
    return { status: status, body: text, truncated: truncated, location: locationHeader || undefined };
  } finally {
    resolveDataEnd();
    try { client.destroy(); } catch (_) {}
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m: string, hex: string): string => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : '';
    })
    .replace(/&#(\d+);/g, (_m: string, dec: string): string => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : '';
    });
}

function extractHtmlTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) { return ''; }
  return decodeHtmlEntities(match[1]).replace(/\s+/g, ' ').trim();
}

const CHALLENGE_PAGE_RE: RegExp = /(?:just a moment\.\.\.|cf-browser-verification|checking your browser|enable javascript and cookies to continue|verify you are human|attention required!\s*\|\s*cloudflare|ddos-guard|captcha-delivery|are you a robot)/i;
const SPA_EMPTY_SHELL_RE: RegExp = /(?:enable javascript|you need to enable javascript|please enable javascript|loading\.\.\.)/i;

function extractJsonLdFallback(html: string): string {
  const parts: string[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null = re.exec(html);
  while (match !== null) {
    const rawJson = match[1].trim();
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson) as Record<string, Object>;
        const keys: string[] = ['headline', 'name', 'description', 'articleBody', 'text'];
        for (let i = 0; i < keys.length; i += 1) {
          const val = parsed[keys[i]];
          if (typeof val === 'string' && val.trim().length > 0) {
            parts.push(val.trim());
          }
        }
      } catch (_) {}
    }
    match = re.exec(html);
  }
  return parts.join('\n');
}

function extractMetaFallback(html: string): string {
  const parts: string[] = [];
  const re = /<meta\s+[^>]*?(?:name|property)=["'](description|og:title|og:description|twitter:description)["'][^>]*?content=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null = re.exec(html);
  while (match !== null) {
    const decoded = decodeHtmlEntities(match[2]).trim();
    if (decoded && parts.indexOf(decoded) < 0) {
      parts.push(decoded);
    }
    match = re.exec(html);
  }
  const revRe = /<meta\s+[^>]*?content=["']([^"']+)["'][^>]*?(?:name|property)=["'](description|og:title|og:description|twitter:description)["'][^>]*>/gi;
  let rev: RegExpExecArray | null = revRe.exec(html);
  while (rev !== null) {
    const decoded = decodeHtmlEntities(rev[1]).trim();
    if (decoded && parts.indexOf(decoded) < 0) {
      parts.push(decoded);
    }
    rev = revRe.exec(html);
  }
  return parts.join('\n');
}

function extractNoscriptFallback(html: string): string {
  const parts: string[] = [];
  const re = /<noscript[^>]*>([\s\S]*?)<\/noscript>/gi;
  let match: RegExpExecArray | null = re.exec(html);
  while (match !== null) {
    const plain = decodeHtmlEntities(match[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (plain.length >= 24 && !SPA_EMPTY_SHELL_RE.test(plain)) {
      parts.push(plain);
    }
    match = re.exec(html);
  }
  return parts.join('\n');
}

export function extractReadableText(raw: string): ReadableTextResult {
  const trimmed = raw.trim();
  const looksHtml = /^<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed) ||
    /<body[\s>]/i.test(trimmed) || /<(?:div|p|article|main|head|title)[\s>]/i.test(trimmed);
  if (!looksHtml) {
    return { title: '', text: raw };
  }
  const title = extractHtmlTitle(raw);
  let cleaned = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(?:p|div|section|article|h[1-6]|tr|li|br|pre|blockquote|dt|dd|header|footer|nav)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  cleaned = decodeHtmlEntities(cleaned)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (cleaned.length < 120 || SPA_EMPTY_SHELL_RE.test(cleaned)) {
    const fallbackParts: string[] = [];
    const noscript = extractNoscriptFallback(raw);
    const jsonLd = extractJsonLdFallback(raw);
    const meta = extractMetaFallback(raw);
    if (noscript) { fallbackParts.push(noscript); }
    if (jsonLd) { fallbackParts.push(jsonLd); }
    if (meta) { fallbackParts.push(meta); }
    if (fallbackParts.length > 0) {
      cleaned = fallbackParts.join('\n\n');
    }
  }
  return { title: title, text: cleaned };
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function resolveRedirectUrl(currentUrl: string, location: string): string {
  const loc = location.trim();
  if (!loc) {
    return '';
  }
  if (/^https?:\/\//i.test(loc)) {
    return loc;
  }
  try {
    const base = url.URL.parseURL(currentUrl);
    if (loc.startsWith('//')) {
      return base.protocol + loc;
    }
    if (loc.startsWith('/')) {
      return base.protocol + '//' + base.host + loc;
    }
    const basePath = base.pathname || '/';
    const slash = basePath.lastIndexOf('/');
    const dir = slash >= 0 ? basePath.slice(0, slash + 1) : '/';
    return base.protocol + '//' + base.host + dir + loc;
  } catch (_) {
    return '';
  }
}

export async function runWebFetch(
  targetUrl: string,
  networkTargets: NetworkTargetOption[]
): Promise<NetworkFetchResult> {
  const checked = validateNetworkRequestUrl(targetUrl, 'GET', networkTargets);
  if (checked.error || !checked.parsed) {
    return {
      ok: false,
      status: 0,
      url: targetUrl,
      text: '',
      truncated: false,
      errorCode: 'NETWORK_POLICY_BLOCKED',
      message: checked.error || 'URL 校验失败'
    };
  }
  let currentUrl = checked.parsed.href;
  let redirectCount = 0;
  try {
    let res = await performHttpRequest(currentUrl, http.RequestMethod.GET, {
      'Accept': 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': 'dda-harmonyos/1.0'
    });
    while (isRedirectStatus(res.status) && res.location) {
      if (redirectCount >= MAX_REDIRECT_HOPS) {
        return {
          ok: false,
          status: res.status,
          url: targetUrl,
          finalUrl: currentUrl,
          redirectCount: redirectCount,
          text: '',
          truncated: false,
          errorCode: 'WEB_TOO_MANY_REDIRECTS',
          nextAction: 'Try a direct canonical URL or search for an alternative public source.',
          message: '重定向次数过多（超过 ' + MAX_REDIRECT_HOPS + ' 次）'
        };
      }
      const nextUrl = resolveRedirectUrl(currentUrl, res.location);
      const nextChecked = validateNetworkRequestUrl(nextUrl, 'GET', networkTargets);
      if (nextChecked.error || !nextChecked.parsed) {
        return {
          ok: false,
          status: res.status,
          url: targetUrl,
          finalUrl: nextUrl || currentUrl,
          redirectCount: redirectCount + 1,
          text: '',
          truncated: false,
          errorCode: 'WEB_REDIRECT_BLOCKED',
          nextAction: 'Redirect target was blocked by network security policy. Use another public source.',
          message: '重定向目标被安全策略拦截：' + (nextChecked.error || nextUrl)
        };
      }
      currentUrl = nextChecked.parsed.href;
      redirectCount += 1;
      res = await performHttpRequest(currentUrl, http.RequestMethod.GET, {
        'Accept': 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent': 'dda-harmonyos/1.0'
      });
    }
    if (res.status < 200 || res.status >= 400) {
      return {
        ok: false,
        status: res.status,
        url: targetUrl,
        finalUrl: currentUrl,
        redirectCount: redirectCount,
        text: '',
        truncated: false,
        errorCode: 'HTTP_ERROR',
        nextAction: 'Do not retry the same failing URL repeatedly; try web_search for another source.',
        message: '请求返回状态码 ' + res.status
      };
    }
    const extracted = extractReadableText(res.body);
    if (CHALLENGE_PAGE_RE.test(extracted.title + '\n' + extracted.text.slice(0, 1200))) {
      return {
        ok: false,
        status: res.status,
        url: targetUrl,
        finalUrl: currentUrl,
        redirectCount: redirectCount,
        title: extracted.title || undefined,
        text: '',
        truncated: false,
        errorCode: 'WEB_SOURCE_CHALLENGE',
        nextAction: 'This page requires browser human/JS verification. Do not retry this URL; use web_search to find an alternative public source.',
        message: '目标页面触发人机校验或反爬挑战（' + (extracted.title || currentUrl) + '）'
      };
    }
    const overLimit = extracted.text.length > PAGE_TEXT_LIMIT;
    const finalText = overLimit ? extracted.text.substring(0, PAGE_TEXT_LIMIT) : extracted.text;
    const sources: ToolWebSource[] = [{ url: currentUrl, title: extracted.title || undefined }];
    return {
      ok: true,
      status: res.status,
      url: targetUrl,
      finalUrl: currentUrl,
      redirectCount: redirectCount,
      title: extracted.title || undefined,
      text: finalText,
      truncated: res.truncated || overLimit,
      sources: sources
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url: targetUrl,
      finalUrl: currentUrl,
      redirectCount: redirectCount,
      text: '',
      truncated: false,
      errorCode: 'NETWORK_REQUEST_FAILED',
      nextAction: 'Check network reachability or use an alternative source.',
      message: (err as Error).message || '网络请求失败'
    };
  }
}

function parseExaResults(body: string): SearchHit[] {
  const chunks = body.trimStart().startsWith('{') ? [body] :
    body.split(/\r?\n\r?\n/).map((event: string): string =>
      event.split(/\r?\n/)
        .filter((line: string): boolean => line.startsWith('data:'))
        .map((line: string): string => line.substring(5).trimStart())
        .join('\n')
    );
  let textPayload = '';
  for (const chunk of chunks) {
    if (!chunk.trim()) { continue; }
    try {
      const env = JSON.parse(chunk) as ExaRpcEnvelope;
      if (env.id === 1 && env.result && !env.result.isError && Array.isArray(env.result.content)) {
        for (const item of env.result.content) {
          if (item.type === 'text' && typeof item.text === 'string') {
            textPayload += item.text + '\n';
          }
        }
      }
    } catch (_) {}
  }
  if (!textPayload.trim()) { return []; }
  const hits: SearchHit[] = [];
  const blocks = textPayload.split(/\n(?=Title:\s*)/);
  for (const block of blocks) {
    const titleMatch = /^Title:\s*(.+)$/m.exec(block);
    const urlMatch = /^URL:\s*(https?:\/\/\S+)$/m.exec(block);
    const textMatch = /^Text:\s*([\s\S]+)$/m.exec(block);
    if (titleMatch && urlMatch) {
      const snippet = textMatch ? textMatch[1].replace(/\s+/g, ' ').trim().slice(0, 320) : '';
      hits.push({ title: titleMatch[1].trim(), url: urlMatch[1].trim(), snippet: snippet });
      if (hits.length >= SEARCH_RESULT_LIMIT) { break; }
    }
  }
  return hits;
}

function parseSimpleHtmlSearchResults(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const anchorPattern = /<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null = anchorPattern.exec(html);
  const seen: string[] = [];
  while (match !== null && hits.length < SEARCH_RESULT_LIMIT) {
    const href = decodeHtmlEntities(match[1]).trim();
    const title = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (title.length >= 4 && !seen.includes(href) && !href.includes('bing.com/ck/') &&
      !href.includes('microsoft.com') && !href.includes('duckduckgo.com')) {
      seen.push(href);
      hits.push({ title: title.slice(0, 140), url: href, snippet: '' });
    }
    match = anchorPattern.exec(html);
  }
  return hits;
}

export async function runWebSearch(
  query: string,
  preferredEngine: string,
  networkTargets: NetworkTargetOption[],
  customExaEndpoint: string = ''
): Promise<WebSearchResult> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > 180) {
    return { ok: false, engine: preferredEngine || 'exa', query: trimmed, results: [],
      errorCode: 'INVALID_QUERY', message: '搜索关键词需为 1-180 字符。' };
  }
  const order: string[] = preferredEngine === 'bing' ? ['bing', 'duckduckgo', 'exa'] :
    preferredEngine === 'duckduckgo' ? ['duckduckgo', 'bing', 'exa'] : ['exa', 'bing', 'duckduckgo'];
  let lastError = '未能从任何搜索引擎获取结果';
  for (const engine of order) {
    if (engine === 'exa') {
      const endpoint = customExaEndpoint || 'https://mcp.exa.ai/mcp';
      const checked = validateNetworkRequestUrl(endpoint, 'POST', networkTargets);
      if (checked.error || !checked.parsed) {
        lastError = checked.error;
        continue;
      }
      try {
        const rpcArgs: ExaRpcRequestArgs = { query: trimmed, numResults: SEARCH_RESULT_LIMIT };
        const rpcParams: ExaRpcRequestParams = { name: 'web_search_exa', arguments: rpcArgs };
        const rpcPayload: ExaRpcRequest = {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: rpcParams
        };
        const rpcBody = JSON.stringify(rpcPayload);
        const res = await performHttpRequest(checked.parsed.href, http.RequestMethod.POST, {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
          'User-Agent': 'dda-harmonyos/1.0'
        }, rpcBody);
        if (res.status >= 200 && res.status < 300) {
          const hits = parseExaResults(res.body);
          if (hits.length > 0) {
            const sources: ToolWebSource[] = hits.map((h: SearchHit): ToolWebSource => {
              return { url: h.url, title: h.title };
            });
            return { ok: true, engine: 'exa', query: trimmed, results: hits, sources: sources };
          }
        }
        lastError = 'Exa 返回状态 ' + res.status;
      } catch (err) {
        lastError = (err as Error).message || 'Exa 请求失败';
      }
    } else if (engine === 'bing') {
      const endpoint = 'https://www.bing.com/search?q=' + encodeURIComponent(trimmed);
      const checked = validateNetworkRequestUrl(endpoint, 'GET', networkTargets);
      if (checked.error || !checked.parsed) {
        lastError = checked.error;
        continue;
      }
      try {
        const res = await performHttpRequest(checked.parsed.href, http.RequestMethod.GET, {
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'User-Agent': 'Mozilla/5.0 (compatible; dda-harmonyos/1.0)'
        });
        if (res.status >= 200 && res.status < 300) {
          const hits = parseSimpleHtmlSearchResults(res.body);
          if (hits.length > 0) {
            const sources: ToolWebSource[] = hits.map((h: SearchHit): ToolWebSource => {
              return { url: h.url, title: h.title };
            });
            return { ok: true, engine: 'bing', query: trimmed, results: hits, sources: sources };
          }
        }
        lastError = 'Bing 返回状态 ' + res.status;
      } catch (err) {
        lastError = (err as Error).message || 'Bing 请求失败';
      }
    } else {
      const endpoint = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(trimmed);
      const checked = validateNetworkRequestUrl(endpoint, 'GET', networkTargets);
      if (checked.error || !checked.parsed) {
        lastError = checked.error;
        continue;
      }
      try {
        const res = await performHttpRequest(checked.parsed.href, http.RequestMethod.GET, {
          'User-Agent': 'Mozilla/5.0 (compatible; dda-harmonyos/1.0)'
        });
        if (res.status >= 200 && res.status < 300) {
          const hits = parseSimpleHtmlSearchResults(res.body);
          if (hits.length > 0) {
            const sources: ToolWebSource[] = hits.map((h: SearchHit): ToolWebSource => {
              return { url: h.url, title: h.title };
            });
            return { ok: true, engine: 'duckduckgo', query: trimmed, results: hits, sources: sources };
          }
        }
        lastError = 'DuckDuckGo 返回状态 ' + res.status;
      } catch (err) {
        lastError = (err as Error).message || 'DuckDuckGo 请求失败';
      }
    }
  }
  return {
    ok: false,
    engine: order[0],
    query: trimmed,
    results: [],
    errorCode: 'SEARCH_FAILED',
    message: lastError
  };
}

export function parseGitRemoteUrl(rawUrl: string): ParsedGitRemote | undefined {
  const cleaned = rawUrl.trim().replace(/\/+$/, '');
  if (!cleaned) { return undefined; }
  const sshMatch = /^(?:ssh:\/\/)?git@(github\.com|gitee\.com)(?::\d+)?[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(cleaned);
  if (sshMatch) {
    const host = sshMatch[1].toLowerCase();
    const owner = sshMatch[2];
    const repo = sshMatch[3];
    if (host === 'github.com') {
      return {
        provider: 'github',
        owner: owner,
        repo: repo,
        apiBase: 'https://api.github.com/repos/' + owner + '/' + repo,
        rawBase: 'https://raw.githubusercontent.com/' + owner + '/' + repo,
        displayUrl: 'https://github.com/' + owner + '/' + repo
      };
    }
    return {
      provider: 'gitee',
      owner: owner,
      repo: repo,
      apiBase: 'https://gitee.com/api/v5/repos/' + owner + '/' + repo,
      rawBase: 'https://gitee.com/' + owner + '/' + repo + '/raw',
      displayUrl: 'https://gitee.com/' + owner + '/' + repo
    };
  }
  let parsed: url.URL;
  try {
    parsed = url.URL.parseURL(cleaned);
  } catch (_) {
    return undefined;
  }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (scheme !== 'https' && scheme !== 'http') { return undefined; }
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter((seg: string): boolean => seg.length > 0);
  if (segments.length < 2) { return undefined; }
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');
  if (!owner || !repo) { return undefined; }
  if (host === 'github.com') {
    return {
      provider: 'github',
      owner: owner,
      repo: repo,
      apiBase: 'https://api.github.com/repos/' + owner + '/' + repo,
      rawBase: 'https://raw.githubusercontent.com/' + owner + '/' + repo,
      displayUrl: 'https://github.com/' + owner + '/' + repo
    };
  }
  if (host === 'gitee.com') {
    return {
      provider: 'gitee',
      owner: owner,
      repo: repo,
      apiBase: 'https://gitee.com/api/v5/repos/' + owner + '/' + repo,
      rawBase: 'https://gitee.com/' + owner + '/' + repo + '/raw',
      displayUrl: 'https://gitee.com/' + owner + '/' + repo
    };
  }
  const origin = parsed.protocol + '//' + parsed.host;
  return {
    provider: 'custom',
    owner: owner,
    repo: repo,
    apiBase: origin + '/repos/' + owner + '/' + repo,
    rawBase: origin + '/raw/' + owner + '/' + repo,
    displayUrl: origin + '/' + owner + '/' + repo
  };
}

function parseGitConfigRemoteUrl(configText: string): string {
  const remoteSection = /\[remote\s+"origin"\]([\s\S]*?)(?=\n\[|$)/.exec(configText);
  const searchBlock = remoteSection ? remoteSection[1] : configText;
  const urlMatch = /^\s*url\s*=\s*(.+)$/m.exec(searchBlock);
  return urlMatch ? urlMatch[1].trim() : '';
}

function parseGitHeadBranch(headText: string): string {
  const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(headText.trim());
  return refMatch ? refMatch[1].trim() : '';
}

export async function detectWorkspaceGitRemote(workspace: LocalWorkspace): Promise<DetectedGitRemote> {
  let repoUrl = '';
  let branch = '';
  let detectedFromGit = false;
  try {
    const configText = await workspace.readWorkspaceGitMetadata('config');
    if (configText) {
      repoUrl = parseGitConfigRemoteUrl(configText);
      if (repoUrl) { detectedFromGit = true; }
    }
  } catch (_) {}
  try {
    const headText = await workspace.readWorkspaceGitMetadata('HEAD');
    if (headText) {
      branch = parseGitHeadBranch(headText);
    }
  } catch (_) {}
  if (!repoUrl || !branch) {
    const saved = await workspace.readSavedGitRemote();
    if (saved) {
      if (!repoUrl && saved.repoUrl) { repoUrl = saved.repoUrl; }
      if (!branch && saved.branch) { branch = saved.branch; }
    }
  }
  if (detectedFromGit && repoUrl) {
    await workspace.saveGitRemote(repoUrl, branch);
  }
  return { repoUrl: repoUrl, branch: branch };
}

async function gitBlobSha1(text: string): Promise<string> {
  const bytes = encodeUtf8(text);
  const hash = cryptoFramework.createMd('SHA1');
  await hash.update({ data: encodeUtf8('blob ' + bytes.length + '\x00') });
  if (bytes.length > 0) {
    await hash.update({ data: bytes });
  }
  const digest = await hash.digest();
  let hex = '';
  for (const byte of digest.data) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

async function fetchRemoteBlobContent(
  remote: ParsedGitRemote,
  encodedBranch: string,
  relPath: string,
  sha: string,
  networkTargets: NetworkTargetOption[],
  token: string,
  onAbort?: (fn: () => void) => void
): Promise<HttpCallResult> {
  const rawEndpoint = remote.rawBase + '/' + encodedBranch + '/' + encodeRepoPath(relPath);
  const rawCheck = validateNetworkRequestUrl(rawEndpoint, 'GET', networkTargets);
  const rawHeaders: Record<string, string> = { 'User-Agent': 'dda-harmonyos/1.0' };
  if (token.trim()) {
    rawHeaders['Authorization'] = 'Bearer ' + token.trim();
  }
  let primaryError: Error | undefined = undefined;
  let primaryRes: HttpCallResult | undefined = undefined;
  if (!rawCheck.error && rawCheck.parsed) {
    try {
      primaryRes = await performHttpRequest(
        rawCheck.parsed.href,
        http.RequestMethod.GET,
        rawHeaders,
        undefined,
        MAX_SYNC_BLOB_BYTES,
        SYNC_FILE_TIMEOUT_MS,
        onAbort
      );
      if (primaryRes.status >= 200 && primaryRes.status < 300) {
        return primaryRes;
      }
    } catch (err) {
      primaryError = err instanceof Error ? err : new Error(String(err));
    }
  } else {
    primaryError = new Error(rawCheck.error || '被网络策略拦截');
  }
  // When raw.githubusercontent.com times out or fails, fall back to the GitHub Git Blobs API
  // (api.github.com already succeeded for the tree request and returns raw blob bytes with raw+json Accept).
  if (remote.provider === 'github' && sha) {
    const blobEndpoint = remote.apiBase + '/git/blobs/' + encodeURIComponent(sha);
    const blobCheck = validateNetworkRequestUrl(blobEndpoint, 'GET', networkTargets);
    if (!blobCheck.error && blobCheck.parsed) {
      const blobHeaders: Record<string, string> = {
        'Accept': 'application/vnd.github.raw+json',
        'User-Agent': 'dda-harmonyos/1.0'
      };
      if (token.trim()) {
        blobHeaders['Authorization'] = 'Bearer ' + token.trim();
      }
      try {
        const blobRes = await performHttpRequest(
          blobCheck.parsed.href,
          http.RequestMethod.GET,
          blobHeaders,
          undefined,
          MAX_SYNC_BLOB_BYTES,
          SYNC_FILE_TIMEOUT_MS,
          onAbort
        );
        if (blobRes.status >= 200 && blobRes.status < 300) {
          return blobRes;
        }
      } catch (_) {
        // Fall through to report the primary error/response.
      }
    }
  }
  if (primaryRes) {
    return primaryRes;
  }
  throw primaryError ?? new Error('下载远端文件失败');
}

function isBinaryPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  for (const ext of BINARY_EXTENSIONS) {
    if (lower.endsWith(ext)) { return true; }
  }
  return false;
}

function encodeRepoPath(relPath: string): string {
  return relPath.split('/').map((part: string): string => encodeURIComponent(part)).join('/');
}

async function fetchDefaultBranch(
  remote: ParsedGitRemote,
  networkTargets: NetworkTargetOption[],
  apiHeaders: Record<string, string>
): Promise<string> {
  const repoCheck = validateNetworkRequestUrl(remote.apiBase, 'GET', networkTargets);
  if (repoCheck.error || !repoCheck.parsed) {
    return '';
  }
  try {
    const res = await performHttpRequest(
      repoCheck.parsed.href,
      http.RequestMethod.GET,
      apiHeaders,
      undefined,
      MAX_RESPONSE_BYTES,
      WEB_TIMEOUT_MS
    );
    if (res.status < 200 || res.status >= 300 || res.truncated) {
      return '';
    }
    const meta = JSON.parse(res.body) as RemoteRepoMetadata;
    return typeof meta.default_branch === 'string' ? meta.default_branch.trim() : '';
  } catch (_) {
    return '';
  }
}

async function fetchSubtreeByPrefix(
  remote: ParsedGitRemote,
  encodedBranch: string,
  prefix: string,
  networkTargets: NetworkTargetOption[],
  apiHeaders: Record<string, string>
): Promise<RemoteTreeFetchResult | undefined> {
  const segments = prefix.split('/').filter((seg: string): boolean => seg.length > 0);
  if (!segments.length) {
    return undefined;
  }
  let currentRef = encodedBranch;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const dirEndpoint = remote.apiBase + '/git/trees/' + currentRef;
    const dirCheck = validateNetworkRequestUrl(dirEndpoint, 'GET', networkTargets);
    if (dirCheck.error || !dirCheck.parsed) {
      return undefined;
    }
    let dirRes: HttpCallResult;
    try {
      dirRes = await performHttpRequest(
        dirCheck.parsed.href,
        http.RequestMethod.GET,
        apiHeaders,
        undefined,
        MAX_SYNC_TREE_BYTES,
        SYNC_TREE_TIMEOUT_MS
      );
    } catch (_) {
      return undefined;
    }
    if (dirRes.status < 200 || dirRes.status >= 300 || dirRes.truncated) {
      return undefined;
    }
    let dirData: RemoteTreeResponse;
    try {
      dirData = JSON.parse(dirRes.body) as RemoteTreeResponse;
    } catch (_) {
      return undefined;
    }
    const entries = dirData.tree ?? [];
    const matched = entries.find((item: RemoteTreeItem): boolean => item.path === seg);
    if (!matched) {
      return {
        ok: true,
        status: dirRes.status,
        apiTruncated: false,
        items: [],
        errorMessage: ''
      };
    }
    if (matched.type === 'blob' && i === segments.length - 1) {
      const singleItem: RemoteTreeItem = {
        path: prefix,
        type: 'blob',
        sha: matched.sha,
        size: matched.size
      };
      return {
        ok: true,
        status: dirRes.status,
        apiTruncated: false,
        items: [singleItem],
        errorMessage: ''
      };
    }
    if (matched.type !== 'tree' || !matched.sha) {
      return undefined;
    }
    currentRef = encodeURIComponent(matched.sha);
  }
  const subTreeEndpoint = remote.apiBase + '/git/trees/' + currentRef + '?recursive=1';
  const subCheck = validateNetworkRequestUrl(subTreeEndpoint, 'GET', networkTargets);
  if (subCheck.error || !subCheck.parsed) {
    return undefined;
  }
  try {
    const subRes = await performHttpRequest(
      subCheck.parsed.href,
      http.RequestMethod.GET,
      apiHeaders,
      undefined,
      MAX_SYNC_TREE_BYTES,
      SYNC_TREE_TIMEOUT_MS
    );
    if (subRes.status < 200 || subRes.status >= 300) {
      return undefined;
    }
    if (subRes.truncated) {
      return {
        ok: false,
        status: subRes.status,
        apiTruncated: true,
        items: [],
        errorMessage: '子目录 ' + prefix + ' 的远端文件树响应超出大小限制，请缩小 pathPrefix 范围后重试。'
      };
    }
    const subData = JSON.parse(subRes.body) as RemoteTreeResponse;
    const prefixedItems: RemoteTreeItem[] = (subData.tree ?? []).map((item: RemoteTreeItem): RemoteTreeItem => {
      return {
        path: item.path ? prefix + '/' + item.path : prefix,
        type: item.type,
        sha: item.sha,
        size: item.size
      };
    });
    return {
      ok: true,
      status: subRes.status,
      apiTruncated: Boolean(subData.truncated),
      items: prefixedItems,
      errorMessage: ''
    };
  } catch (_) {
    return undefined;
  }
}

async function fetchRemoteTreeForBranch(
  remote: ParsedGitRemote,
  branch: string,
  prefix: string,
  networkTargets: NetworkTargetOption[],
  apiHeaders: Record<string, string>
): Promise<RemoteTreeFetchResult> {
  const encodedBranch = encodeRepoPath(branch);
  if (prefix) {
    const subResult = await fetchSubtreeByPrefix(remote, encodedBranch, prefix, networkTargets, apiHeaders);
    if (subResult) {
      return subResult;
    }
  }
  const treeEndpoint = remote.apiBase + '/git/trees/' + encodedBranch + '?recursive=1';
  const treeCheck = validateNetworkRequestUrl(treeEndpoint, 'GET', networkTargets);
  if (treeCheck.error || !treeCheck.parsed) {
    return {
      ok: false,
      status: 0,
      apiTruncated: false,
      items: [],
      errorMessage: treeCheck.error || '远端 API 地址被网络策略拦截。'
    };
  }
  try {
    const res = await performHttpRequest(
      treeCheck.parsed.href,
      http.RequestMethod.GET,
      apiHeaders,
      undefined,
      MAX_SYNC_TREE_BYTES,
      SYNC_TREE_TIMEOUT_MS
    );
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        status: res.status,
        apiTruncated: false,
        items: [],
        errorMessage: '拉取远端文件树失败（HTTP ' + res.status + '），请检查分支名 ' + branch + ' 或仓库访问权限。'
      };
    }
    if (res.truncated) {
      return {
        ok: false,
        status: res.status,
        apiTruncated: true,
        items: [],
        errorMessage: '远端文件树响应超出大小限制（超过 ' + Math.round(MAX_SYNC_TREE_BYTES / (1024 * 1024)) +
          'MB），请通过 pathPrefix 指定需要同步的子目录（例如 entry 或 docs）。'
      };
    }
    const treeData = JSON.parse(res.body) as RemoteTreeResponse;
    return {
      ok: true,
      status: res.status,
      apiTruncated: Boolean(treeData.truncated),
      items: treeData.tree ?? [],
      errorMessage: ''
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      apiTruncated: false,
      items: [],
      errorMessage: '请求远端文件树失败：' + ((err as Error).message || '未知错误')
    };
  }
}

interface SigningArraySpan {
  start: number;
  end: number;
  isEmpty: boolean;
}

function skipWsAndJson5Comments(text: string, startIdx: number): number {
  let i: number = startIdx;
  while (i < text.length) {
    const ch: string = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '/' && i + 1 < text.length && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      continue;
    }
    if (ch === '/' && i + 1 < text.length && text[i + 1] === '*') {
      i += 2;
      while (i + 1 < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1;
      }
      i = i + 1 < text.length ? i + 2 : text.length;
      continue;
    }
    break;
  }
  return i;
}

function scanJson5StringEnd(text: string, quoteIdx: number): number {
  const quote: string = text[quoteIdx];
  let i: number = quoteIdx + 1;
  while (i < text.length) {
    const ch: string = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i;
    }
    i += 1;
  }
  return -1;
}

function isIdentChar(ch: string): boolean {
  return /^[A-Za-z0-9_$]$/.test(ch);
}

function matchSigningConfigsArrayAt(text: string, afterKeyIdx: number): SigningArraySpan | undefined {
  const colonIdx: number = skipWsAndJson5Comments(text, afterKeyIdx);
  if (colonIdx >= text.length || text[colonIdx] !== ':') {
    return undefined;
  }
  const openBracketIdx: number = skipWsAndJson5Comments(text, colonIdx + 1);
  if (openBracketIdx >= text.length || text[openBracketIdx] !== '[') {
    return undefined;
  }
  let depth: number = 1;
  let hasInnerToken: boolean = false;
  let i: number = openBracketIdx + 1;
  while (i < text.length) {
    const ch: string = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '/' && i + 1 < text.length && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      continue;
    }
    if (ch === '/' && i + 1 < text.length && text[i + 1] === '*') {
      i += 2;
      while (i + 1 < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1;
      }
      if (i + 1 >= text.length) {
        return undefined;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      hasInnerToken = true;
      const endQuote: number = scanJson5StringEnd(text, i);
      if (endQuote < 0) {
        return undefined;
      }
      i = endQuote + 1;
      continue;
    }
    if (ch === '[') {
      hasInnerToken = true;
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { start: openBracketIdx, end: i + 1, isEmpty: !hasInnerToken };
      }
      i += 1;
      continue;
    }
    hasInnerToken = true;
    i += 1;
  }
  return undefined;
}

function findSigningConfigsArraySpan(text: string): SigningArraySpan | undefined {
  let braceDepth: number = 0;
  let bracketDepth: number = 0;
  let i: number = 0;
  while (i < text.length) {
    const ch: string = text[i];
    if (ch === '/' && i + 1 < text.length && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      continue;
    }
    if (ch === '/' && i + 1 < text.length && text[i + 1] === '*') {
      i += 2;
      while (i + 1 < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1;
      }
      i = i + 1 < text.length ? i + 2 : text.length;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      const endQuote: number = scanJson5StringEnd(text, i);
      if (endQuote < 0) {
        return undefined;
      }
      const keyName: string = text.slice(i + 1, endQuote);
      if (bracketDepth === 0 && braceDepth >= 1 && braceDepth <= 2 && keyName === 'signingConfigs') {
        const matched: SigningArraySpan | undefined = matchSigningConfigsArrayAt(text, endQuote + 1);
        if (matched) {
          return matched;
        }
      }
      i = endQuote + 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      if (braceDepth > 0) {
        braceDepth -= 1;
      }
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth > 0) {
        bracketDepth -= 1;
      }
      i += 1;
      continue;
    }
    if (bracketDepth === 0 && braceDepth >= 1 && braceDepth <= 2 &&
      text.slice(i, i + 14) === 'signingConfigs' &&
      (i === 0 || !isIdentChar(text[i - 1])) &&
      (i + 14 >= text.length || !isIdentChar(text[i + 14]))) {
      const matched: SigningArraySpan | undefined = matchSigningConfigsArrayAt(text, i + 14);
      if (matched) {
        return matched;
      }
    }
    i += 1;
  }
  return undefined;
}

export function stripBuildProfileSigningConfigs(content: string): string {
  const span: SigningArraySpan | undefined = findSigningConfigsArraySpan(content);
  if (!span || span.isEmpty) {
    return content;
  }
  return content.slice(0, span.start) + '[]' + content.slice(span.end);
}

export function preserveBuildProfileSigningConfigs(localContent: string, remoteContent: string): string {
  const localSpan: SigningArraySpan | undefined = findSigningConfigsArraySpan(localContent);
  const remoteSpan: SigningArraySpan | undefined = findSigningConfigsArraySpan(remoteContent);
  if (localSpan && !localSpan.isEmpty && remoteSpan && remoteSpan.isEmpty) {
    return remoteContent.slice(0, remoteSpan.start) +
      localContent.slice(localSpan.start, localSpan.end) +
      remoteContent.slice(remoteSpan.end);
  }
  return remoteContent;
}

async function performValidatedJsonRequest(
  endpoint: string,
  method: http.RequestMethod,
  methodLabel: string,
  headers: Record<string, string>,
  networkTargets: NetworkTargetOption[],
  body?: string,
  onAbort?: (fn: () => void) => void
): Promise<HttpCallResult> {
  const checked = validateNetworkRequestUrl(endpoint, methodLabel, networkTargets);
  if (checked.error || !checked.parsed) {
    throw new Error(checked.error || '远端 API 地址被网络策略拦截。');
  }
  return await performHttpRequest(
    checked.parsed.href,
    method,
    headers,
    body,
    MAX_SYNC_TREE_BYTES,
    SYNC_TREE_TIMEOUT_MS,
    onAbort
  );
}

function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}

async function runSyncRepoPush(
  workspace: LocalWorkspace,
  networkTargets: NetworkTargetOption[],
  remote: ParsedGitRemote,
  effectiveRepoUrl: string,
  initialBranch: string,
  hasExplicitBranch: boolean,
  prefix: string,
  maxFiles: number,
  token: string,
  commitMessage: string,
  pathsArg: string[],
  isCancelled?: () => boolean,
  onAbort?: (fn: () => void) => void
): Promise<SyncRepoResult> {
  let branch = initialBranch;
  const trimmedToken = token.trim();
  const trimmedMessage = commitMessage.trim();
  const repoLabel = remote.owner + '/' + remote.repo;
  if (!trimmedToken) {
    return {
      ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
      totalRemoteFiles: 0, added: [], updated: [], unchangedCount: 0, skipped: [], errors: [],
      pushed: [], deleted: [],
      errorCode: 'GIT_PUSH_AUTH_REQUIRED',
      nextAction: 'PROVIDE_GIT_TOKEN',
      message: 'sync_repo(mode="push") 需要有效的 Git 访问令牌（PAT）。请在设置中配置 Git 访问令牌或通过 token 参数传入。'
    };
  }
  if (!trimmedMessage) {
    return {
      ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
      totalRemoteFiles: 0, added: [], updated: [], unchangedCount: 0, skipped: [], errors: [],
      pushed: [], deleted: [],
      errorCode: 'GIT_COMMIT_MESSAGE_REQUIRED',
      nextAction: 'PROVIDE_COMMIT_MESSAGE',
      message: 'sync_repo mode="push" 需要提供非空的 commitMessage。'
    };
  }
  const apiHeaders: Record<string, string> = {
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'dda-harmonyos/1.0',
    'Authorization': 'Bearer ' + trimmedToken
  };
  let treeResult = await fetchRemoteTreeForBranch(remote, branch, prefix, networkTargets, apiHeaders);
  if (!treeResult.ok && treeResult.status === 404 && !hasExplicitBranch) {
    const defaultBranch = await fetchDefaultBranch(remote, networkTargets, apiHeaders);
    if (defaultBranch && defaultBranch !== branch) {
      branch = defaultBranch;
      await workspace.saveGitRemote(effectiveRepoUrl, branch);
      treeResult = await fetchRemoteTreeForBranch(remote, branch, prefix, networkTargets, apiHeaders);
    }
  }
  if (!treeResult.ok) {
    const authErr = isAuthStatus(treeResult.status);
    return {
      ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
      totalRemoteFiles: 0, added: [], updated: [], unchangedCount: 0, skipped: [], errors: [],
      pushed: [], deleted: [],
      errorCode: authErr ? 'GIT_PUSH_AUTH_REQUIRED' : undefined,
      nextAction: authErr ? 'PROVIDE_GIT_TOKEN' : undefined,
      message: authErr
        ? ('远端鉴权失败（HTTP ' + treeResult.status + '），请检查 Git 访问令牌（PAT）权限。')
        : treeResult.errorMessage
    };
  }
  const remoteShaMap = new Map<string, string>();
  for (const item of treeResult.items) {
    if (item.type !== 'blob' || !item.path) { continue; }
    if (item.path.startsWith('.git/') || item.path.includes('/.git/')) { continue; }
    if (item.path.startsWith('.dda-bridge') || item.path.includes('/.dda-bridge')) { continue; }
    if (prefix && item.path !== prefix && !item.path.startsWith(prefix + '/')) { continue; }
    if (item.sha) {
      remoteShaMap.set(item.path, item.sha);
    }
  }

  let candidateVirtualPaths: string[] = [];
  if (pathsArg.length > 0) {
    const seenPaths = new Set<string>();
    for (const rawPath of pathsArg) {
      const normalized = rawPath.trim().replace(/\\/g, '/');
      if (!normalized) { continue; }
      const withSlash = normalized.startsWith('/') ? normalized : '/' + normalized;
      if (withSlash === '/' || seenPaths.has(withSlash)) { continue; }
      seenPaths.add(withSlash);
      candidateVirtualPaths.push(withSlash);
    }
  } else {
    candidateVirtualPaths = await workspace.findFiles(prefix ? '/' + prefix : '/', '', 500);
  }

  const skipped: string[] = [];
  const errors: string[] = [];
  const changedRelPaths: string[] = [];
  const changedContents: string[] = [];
  const addedList: string[] = [];
  const updatedList: string[] = [];
  const deletedList: string[] = [];
  let unchangedCount = 0;

  for (const virtualPath of candidateVirtualPaths) {
    if (isCancelled && isCancelled()) {
      return {
        ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
        totalRemoteFiles: remoteShaMap.size, added: [], updated: [], unchangedCount: unchangedCount,
        skipped: skipped, errors: errors, pushed: [], deleted: [],
        message: '仓库推送已取消。'
      };
    }
    try {
      workspaceParts(virtualPath);
    } catch (_) {
      skipped.push(virtualPath + ' (路径不合法)');
      continue;
    }
    const relPath = virtualPath.slice(1);
    if (relPath.startsWith('.git/') || relPath.includes('/.git/') ||
      relPath.startsWith('.dda-bridge') || relPath.includes('/.dda-bridge')) {
      skipped.push(virtualPath + ' (受保护元数据)');
      continue;
    }
    if (prefix && relPath !== prefix && !relPath.startsWith(prefix + '/')) {
      continue;
    }
    if (isBinaryPath(relPath)) {
      skipped.push(virtualPath + ' (二进制文件)');
      continue;
    }
    let localContent: string | undefined = undefined;
    try {
      localContent = await workspace.read(virtualPath);
    } catch (_) {
      localContent = undefined;
    }
    if (localContent === undefined) {
      if (pathsArg.length > 0 && remoteShaMap.has(relPath)) {
        if (deletedList.length + changedRelPaths.length >= maxFiles) {
          skipped.push(virtualPath + ' (超过单次推送上限 ' + maxFiles + ')');
        } else {
          deletedList.push(relPath);
        }
      }
      continue;
    }
    const effectiveContent = relPath === 'build-profile.json5'
      ? stripBuildProfileSigningConfigs(localContent)
      : localContent;
    const rawBytes = encodeUtf8(effectiveContent);
    if (rawBytes.length > MAX_SYNC_BLOB_BYTES) {
      skipped.push(virtualPath + ' (超出大小限制)');
      continue;
    }
    if (/[\u0000-\u0008\u000B\u000E-\u001F\u007F]/.test(effectiveContent)) {
      skipped.push(virtualPath + ' (二进制内容)');
      continue;
    }
    const localSha = await gitBlobSha1(effectiveContent);
    const remoteSha = remoteShaMap.get(relPath);
    if (remoteSha && remoteSha === localSha) {
      unchangedCount++;
      continue;
    }
    if (relPath === 'build-profile.json5' && remoteSha && effectiveContent.includes('\r\n')) {
      const lfSha = await gitBlobSha1(effectiveContent.replace(/\r\n/g, '\n'));
      if (lfSha === remoteSha) {
        unchangedCount++;
        continue;
      }
    }
    if (changedRelPaths.length + deletedList.length >= maxFiles) {
      skipped.push(virtualPath + ' (超过单次推送上限 ' + maxFiles + ')');
      continue;
    }
    changedRelPaths.push(relPath);
    changedContents.push(effectiveContent);
    if (remoteSha) {
      updatedList.push(virtualPath);
    } else {
      addedList.push(virtualPath);
    }
  }

  if (changedRelPaths.length === 0 && deletedList.length === 0) {
    return {
      ok: true, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
      totalRemoteFiles: remoteShaMap.size, added: [], updated: [], unchangedCount: unchangedCount,
      skipped: skipped, errors: [], pushed: [], deleted: [],
      message: '远端 ' + repoLabel + '@' + branch + ' 已与当前工作区一致，无需推送（一致 ' + unchangedCount + ' 个文件）。'
    };
  }

  const encodedBranch = encodeRepoPath(branch);
  if (remote.provider === 'gitee') {
    if (deletedList.length > 0) {
      skipped.push('Gitee API 暂不支持通过 sync_repo 删除文件：' + deletedList.join(', '));
    }
    const base64Helper = new util.Base64Helper();
    const pushed: string[] = [];
    let lastCommitSha = '';
    for (let i = 0; i < changedRelPaths.length; i++) {
      if (isCancelled && isCancelled()) {
        return {
          ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
          totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
          unchangedCount: unchangedCount, skipped: skipped, errors: errors,
          pushed: pushed, deleted: [], commitSha: lastCommitSha || undefined,
          message: '仓库推送已取消。'
        };
      }
      const relPath = changedRelPaths[i];
      const existingSha = remoteShaMap.get(relPath);
      const b64 = await base64Helper.encodeToString(encodeUtf8(changedContents[i]));
      const writeBody: GiteeContentWriteRequest = existingSha
        ? { content: b64, message: trimmedMessage, branch: branch, sha: existingSha }
        : { content: b64, message: trimmedMessage, branch: branch };
      const contentUrl = remote.apiBase + '/contents/' + encodeRepoPath(relPath);
      try {
        const res = await performValidatedJsonRequest(
          contentUrl,
          existingSha ? http.RequestMethod.PUT : http.RequestMethod.POST,
          existingSha ? 'PUT' : 'POST',
          apiHeaders,
          networkTargets,
          JSON.stringify(writeBody),
          onAbort
        );
        if (isAuthStatus(res.status)) {
          return {
            ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
            totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
            unchangedCount: unchangedCount, skipped: skipped, errors: errors,
            pushed: pushed, deleted: [], commitSha: lastCommitSha || undefined,
            errorCode: 'GIT_PUSH_AUTH_REQUIRED',
            nextAction: 'PROVIDE_GIT_TOKEN',
            message: '推送至 Gitee 鉴权失败（HTTP ' + res.status + '），请检查 Git 访问令牌（PAT）写权限。'
          };
        }
        if (res.status < 200 || res.status >= 300) {
          errors.push('/' + relPath + ': HTTP ' + res.status);
          continue;
        }
        try {
          const parsedResp = JSON.parse(res.body) as GiteeContentWriteResponse;
          if (parsedResp.commit?.sha) {
            lastCommitSha = parsedResp.commit.sha;
          }
        } catch (_) {}
        pushed.push('/' + relPath);
      } catch (err) {
        errors.push('/' + relPath + ': ' + ((err as Error).message || '推送失败'));
      }
    }
    const ok = errors.length === 0 && pushed.length > 0;
    return {
      ok: ok, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
      totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
      unchangedCount: unchangedCount, skipped: skipped, errors: errors,
      pushed: pushed, deleted: [], commitSha: lastCommitSha || undefined,
      message: (ok ? '已推送至 ' : '推送部分失败：') + repoLabel + '@' + branch +
        '（共 ' + pushed.length + ' 个文件' + (lastCommitSha ? '，commit ' + lastCommitSha.slice(0, 8) : '') +
        (errors.length ? '，失败 ' + errors.length : '') + '）'
    };
  }

  // GitHub / compatible Git Data API atomic push:
  // ref -> parent commit -> base tree -> blobs -> tree -> commit -> PATCH ref (force: false)
  try {
    let refRes: HttpCallResult = await performValidatedJsonRequest(
      remote.apiBase + '/git/ref/heads/' + encodedBranch,
      http.RequestMethod.GET, 'GET', apiHeaders, networkTargets, undefined, onAbort
    );
    if (refRes.status === 404) {
      refRes = await performValidatedJsonRequest(
        remote.apiBase + '/git/refs/heads/' + encodedBranch,
        http.RequestMethod.GET, 'GET', apiHeaders, networkTargets, undefined, onAbort
      );
    }
    if (isAuthStatus(refRes.status)) {
      return {
        ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
        totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
        unchangedCount: unchangedCount, skipped: skipped, errors: [], pushed: [], deleted: [],
        errorCode: 'GIT_PUSH_AUTH_REQUIRED', nextAction: 'PROVIDE_GIT_TOKEN',
        message: '读取远端分支引用鉴权失败（HTTP ' + refRes.status + '），请检查 Git 访问令牌（PAT）。'
      };
    }
    if (refRes.status < 200 || refRes.status >= 300) {
      return {
        ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
        totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
        unchangedCount: unchangedCount, skipped: skipped, errors: ['ref HTTP ' + refRes.status],
        pushed: [], deleted: [],
        message: '读取远端分支 ' + branch + ' 引用失败（HTTP ' + refRes.status + '）。'
      };
    }
    const refPayload = JSON.parse(refRes.body) as GitRefResponse;
    const parentCommitSha = refPayload.object?.sha ?? '';
    if (!parentCommitSha) {
      throw new Error('远端分支引用缺少 commit SHA');
    }

    const parentRes = await performValidatedJsonRequest(
      remote.apiBase + '/git/commits/' + encodeURIComponent(parentCommitSha),
      http.RequestMethod.GET, 'GET', apiHeaders, networkTargets, undefined, onAbort
    );
    if (parentRes.status < 200 || parentRes.status >= 300) {
      throw new Error('读取父提交失败（HTTP ' + parentRes.status + '）');
    }
    const parentPayload = JSON.parse(parentRes.body) as GitCommitInfoResponse;
    const baseTreeSha = parentPayload.tree?.sha ?? '';
    if (!baseTreeSha) {
      throw new Error('父提交缺少 base tree SHA');
    }

    const treeEntries: GitTreeEntryInput[] = [];
    for (let i = 0; i < changedRelPaths.length; i++) {
      if (isCancelled && isCancelled()) {
        throw new Error('仓库推送已取消。');
      }
      const blobReq: GitBlobCreateRequest = {
        content: changedContents[i],
        encoding: 'utf-8'
      };
      const blobRes = await performValidatedJsonRequest(
        remote.apiBase + '/git/blobs',
        http.RequestMethod.POST, 'POST', apiHeaders, networkTargets, JSON.stringify(blobReq), onAbort
      );
      if (isAuthStatus(blobRes.status)) {
        return {
          ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
          totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
          unchangedCount: unchangedCount, skipped: skipped, errors: [], pushed: [], deleted: [],
          errorCode: 'GIT_PUSH_AUTH_REQUIRED', nextAction: 'PROVIDE_GIT_TOKEN',
          message: '上传远端 blob 鉴权失败（HTTP ' + blobRes.status + '），请确认 Git 访问令牌（PAT）具有 repo / contents:write 权限。'
        };
      }
      if (blobRes.status < 200 || blobRes.status >= 300) {
        throw new Error('创建 blob 失败（' + changedRelPaths[i] + '，HTTP ' + blobRes.status + '）');
      }
      const blobPayload = JSON.parse(blobRes.body) as GitBlobCreateResponse;
      if (!blobPayload.sha) {
        throw new Error('创建 blob 响应缺少 SHA：' + changedRelPaths[i]);
      }
      treeEntries.push({
        path: changedRelPaths[i],
        mode: '100644',
        type: 'blob',
        sha: blobPayload.sha
      });
    }
    for (const delPath of deletedList) {
      treeEntries.push({
        path: delPath,
        mode: '100644',
        type: 'blob',
        sha: null
      });
    }

    const treeReq: GitTreeCreateRequest = { base_tree: baseTreeSha, tree: treeEntries };
    const treeCreateRes = await performValidatedJsonRequest(
      remote.apiBase + '/git/trees',
      http.RequestMethod.POST, 'POST', apiHeaders, networkTargets, JSON.stringify(treeReq), onAbort
    );
    if (treeCreateRes.status < 200 || treeCreateRes.status >= 300) {
      throw new Error('创建远端 tree 失败（HTTP ' + treeCreateRes.status + '）');
    }
    const newTreePayload = JSON.parse(treeCreateRes.body) as GitTreeCreateResponse;
    if (!newTreePayload.sha) {
      throw new Error('创建远端 tree 响应缺少 SHA');
    }

    const commitReq: GitCommitCreateRequest = {
      message: trimmedMessage,
      tree: newTreePayload.sha,
      parents: [parentCommitSha]
    };
    const commitRes = await performValidatedJsonRequest(
      remote.apiBase + '/git/commits',
      http.RequestMethod.POST, 'POST', apiHeaders, networkTargets, JSON.stringify(commitReq), onAbort
    );
    if (commitRes.status < 200 || commitRes.status >= 300) {
      throw new Error('创建远端 commit 失败（HTTP ' + commitRes.status + '）');
    }
    const newCommitPayload = JSON.parse(commitRes.body) as GitCommitCreateResponse;
    const newCommitSha = newCommitPayload.sha ?? '';
    if (!newCommitSha) {
      throw new Error('创建远端 commit 响应缺少 SHA');
    }

    const refUpdateReq: GitRefUpdateRequest = { sha: newCommitSha, force: false };
    const updateRes = await performValidatedJsonRequest(
      remote.apiBase + '/git/refs/heads/' + encodedBranch,
      http.RequestMethod.PATCH, 'PATCH', apiHeaders, networkTargets, JSON.stringify(refUpdateReq), onAbort
    );
    if (isAuthStatus(updateRes.status)) {
      return {
        ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
        totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
        unchangedCount: unchangedCount, skipped: skipped, errors: [], pushed: [], deleted: [],
        errorCode: 'GIT_PUSH_AUTH_REQUIRED', nextAction: 'PROVIDE_GIT_TOKEN',
        message: '更新远端分支引用鉴权失败（HTTP ' + updateRes.status + '），请确认 Git 访问令牌（PAT）具有写权限且分支未被保护规则拦截。'
      };
    }
    if (updateRes.status === 409 || updateRes.status === 422) {
      return {
        ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
        totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
        unchangedCount: unchangedCount, skipped: skipped, errors: ['HTTP ' + updateRes.status],
        pushed: [], deleted: [],
        errorCode: 'GIT_PUSH_CONFLICT', nextAction: 'PULL_BEFORE_PUSH',
        message: '远端分支 ' + branch + ' 存在冲突或非快进更新（HTTP ' + updateRes.status + '），请先 pull 后再 push。'
      };
    }
    if (updateRes.status < 200 || updateRes.status >= 300) {
      throw new Error('更新远端分支引用失败（HTTP ' + updateRes.status + '）');
    }

    const pushedVirtualPaths = changedRelPaths.map((p: string): string => '/' + p);
    const deletedVirtualPaths = deletedList.map((p: string): string => '/' + p);
    return {
      ok: true, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
      totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
      unchangedCount: unchangedCount, skipped: skipped, errors: [],
      pushed: pushedVirtualPaths, deleted: deletedVirtualPaths, commitSha: newCommitSha,
      message: '已推送至 ' + repoLabel + '@' + branch + '（commit ' + newCommitSha.slice(0, 8) +
        '，推送 ' + pushedVirtualPaths.length + ' 个文件' +
        (deletedVirtualPaths.length ? '，删除 ' + deletedVirtualPaths.length + ' 个' : '') +
        '，一致 ' + unchangedCount + ' 个）'
    };
  } catch (err) {
    const msg = (err as Error).message || '未知错误';
    return {
      ok: false, provider: remote.provider, repo: repoLabel, branch: branch, mode: 'push',
      totalRemoteFiles: remoteShaMap.size, added: addedList, updated: updatedList,
      unchangedCount: unchangedCount, skipped: skipped, errors: [msg], pushed: [], deleted: [],
      message: '推送至 ' + repoLabel + '@' + branch + ' 失败：' + msg
    };
  }
}

export async function runSyncRepo(
  workspace: LocalWorkspace,
  networkTargets: NetworkTargetOption[],
  repoUrlArg: string = '',
  branchArg: string = '',
  modeArg: string = 'pull',
  pathPrefixArg: string = '',
  maxFilesArg: number = DEFAULT_SYNC_MAX_FILES,
  token: string = '',
  isCancelled?: () => boolean,
  onAbort?: (fn: () => void) => void,
  commitMessageArg: string = '',
  pathsArg: string[] = []
): Promise<SyncRepoResult> {
  const mode = modeArg === 'status' ? 'status' : (modeArg === 'push' ? 'push' : 'pull');
  const maxFiles = Math.max(1, Math.min(HARD_SYNC_MAX_FILES, Number.isSafeInteger(maxFilesArg) ? maxFilesArg : DEFAULT_SYNC_MAX_FILES));
  if (isCancelled && isCancelled()) {
    return {
      ok: false, provider: '', repo: '', branch: branchArg.trim() || 'main', mode: mode, totalRemoteFiles: 0,
      added: [], updated: [], unchangedCount: 0, skipped: [], errors: [],
      message: '仓库同步已取消。'
    };
  }
  const detected = await detectWorkspaceGitRemote(workspace);
  const effectiveRepoUrl = repoUrlArg.trim() || detected.repoUrl;
  const hasExplicitBranch = branchArg.trim().length > 0;
  let branch = branchArg.trim() || detected.branch || 'main';
  if (!effectiveRepoUrl) {
    const sandboxHint = !workspace.isExternalRoot() && workspace.sourcePath ?
      ' 当前工作区正在使用本地副本，建议在文件面板点击「重新授权目录」直连原目录，或直接提供仓库地址（同步成功后会自动记住，无需重复提供）。' :
      ' 请提供 GitHub/Gitee 仓库地址（同步成功后会自动记住，无需重复提供）。';
    return {
      ok: false, provider: '', repo: '', branch: branch, mode: mode, totalRemoteFiles: 0,
      added: [], updated: [], unchangedCount: 0, skipped: [], errors: [],
      message: '未提供 repoUrl，且当前工作区 /.git/config 及已保存配置中未检测到远程仓库地址。' + sandboxHint
    };
  }
  const remote = parseGitRemoteUrl(effectiveRepoUrl);
  if (!remote) {
    return {
      ok: false, provider: '', repo: effectiveRepoUrl, branch: branch, mode: mode, totalRemoteFiles: 0,
      added: [], updated: [], unchangedCount: 0, skipped: [], errors: [],
      message: '无法解析远程仓库地址（支持 GitHub / Gitee / HTTP(S) 仓库 URL）：' + effectiveRepoUrl
    };
  }
  await workspace.saveGitRemote(effectiveRepoUrl, branch);
  if (mode === 'push') {
    const pushPrefix = pathPrefixArg.trim().replace(/^\/+/, '').replace(/\/+$/, '');
    return await runSyncRepoPush(
      workspace,
      networkTargets,
      remote,
      effectiveRepoUrl,
      branch,
      hasExplicitBranch,
      pushPrefix,
      maxFiles,
      token,
      commitMessageArg,
      pathsArg,
      isCancelled,
      onAbort
    );
  }
  const apiHeaders: Record<string, string> = {
    'Accept': 'application/json',
    'User-Agent': 'dda-harmonyos/1.0'
  };
  if (token.trim()) {
    apiHeaders['Authorization'] = 'Bearer ' + token.trim();
  }
  const prefix = pathPrefixArg.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  let treeResult = await fetchRemoteTreeForBranch(remote, branch, prefix, networkTargets, apiHeaders);
  if (!treeResult.ok && treeResult.status === 404 && !hasExplicitBranch) {
    const defaultBranch = await fetchDefaultBranch(remote, networkTargets, apiHeaders);
    if (defaultBranch && defaultBranch !== branch) {
      branch = defaultBranch;
      await workspace.saveGitRemote(effectiveRepoUrl, branch);
      treeResult = await fetchRemoteTreeForBranch(remote, branch, prefix, networkTargets, apiHeaders);
    }
  }
  if (!treeResult.ok) {
    return {
      ok: false, provider: remote.provider, repo: remote.owner + '/' + remote.repo, branch: branch, mode: mode,
      totalRemoteFiles: 0, added: [], updated: [], unchangedCount: 0, skipped: [], errors: [],
      message: treeResult.errorMessage
    };
  }
  const encodedBranch = encodeRepoPath(branch);
  const allBlobs = treeResult.items.filter((item: RemoteTreeItem): boolean => {
    if (item.type !== 'blob' || !item.path) { return false; }
    if (item.path.startsWith('.git/') || item.path.includes('/.git/')) { return false; }
    if (item.path.startsWith('.dda-bridge') || item.path.includes('/.dda-bridge')) { return false; }
    if (prefix && item.path !== prefix && !item.path.startsWith(prefix + '/')) { return false; }
    return true;
  });

  const added: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  let unchangedCount = 0;
  let syncedCount = 0;

  for (const item of allBlobs) {
    if (isCancelled && isCancelled()) {
      return {
        ok: false,
        provider: remote.provider,
        repo: remote.owner + '/' + remote.repo,
        branch: branch,
        mode: mode,
        totalRemoteFiles: allBlobs.length,
        added: added,
        updated: updated,
        unchangedCount: unchangedCount,
        skipped: skipped,
        errors: errors,
        message: '仓库同步已取消。'
      };
    }
    const relPath = item.path ?? '';
    const virtualPath = '/' + relPath;
    try {
      workspaceParts(virtualPath);
    } catch (_) {
      skipped.push(virtualPath + ' (路径不合法)');
      continue;
    }
    if (isBinaryPath(relPath)) {
      skipped.push(virtualPath + ' (二进制文件)');
      continue;
    }
    let existingContent: string | undefined = undefined;
    try {
      existingContent = await workspace.read(virtualPath);
    } catch (_) {
      existingContent = undefined;
    }
    if (existingContent !== undefined && item.sha) {
      const localSha = await gitBlobSha1(existingContent);
      if (localSha === item.sha) {
        unchangedCount++;
        continue;
      }
      if (relPath === 'build-profile.json5') {
        const strippedLocal: string = stripBuildProfileSigningConfigs(existingContent);
        if (strippedLocal !== existingContent) {
          const strippedSha = await gitBlobSha1(strippedLocal);
          if (strippedSha === item.sha) {
            unchangedCount++;
            continue;
          }
          if (strippedLocal.includes('\r\n')) {
            const strippedLfSha = await gitBlobSha1(strippedLocal.replace(/\r\n/g, '\n'));
            if (strippedLfSha === item.sha) {
              unchangedCount++;
              continue;
            }
          }
        }
      }
    }
    if (mode === 'status') {
      if (existingContent === undefined) { added.push(virtualPath); }
      else { updated.push(virtualPath); }
      continue;
    }
    if (syncedCount >= maxFiles) {
      skipped.push(virtualPath + ' (超过单次同步上限 ' + maxFiles + ')');
      continue;
    }
    try {
      const fileRes = await fetchRemoteBlobContent(
        remote,
        encodedBranch,
        relPath,
        item.sha ?? '',
        networkTargets,
        token,
        onAbort
      );
      if (fileRes.status < 200 || fileRes.status >= 300) {
        errors.push(virtualPath + ': HTTP ' + fileRes.status);
        continue;
      }
      if (fileRes.truncated || /[\u0000-\u0008\u000B\u000E-\u001F\u007F]/.test(fileRes.body)) {
        skipped.push(virtualPath + ' (二进制或超出大小限制)');
        continue;
      }
      const effectiveBody: string = (relPath === 'build-profile.json5' && existingContent !== undefined)
        ? preserveBuildProfileSigningConfigs(existingContent, fileRes.body)
        : fileRes.body;
      if (existingContent !== undefined && effectiveBody === existingContent) {
        unchangedCount++;
        continue;
      }
      if (existingContent === undefined) {
        await workspace.createFile(virtualPath, effectiveBody);
        added.push(virtualPath);
      } else {
        await workspace.replaceFile(virtualPath, existingContent, effectiveBody);
        updated.push(virtualPath);
      }
      syncedCount++;
    } catch (err) {
      errors.push(virtualPath + ': ' + ((err as Error).message || '写入失败'));
    }
  }

  const summary = mode === 'status'
    ? '已对比远端 ' + remote.owner + '/' + remote.repo + '@' + branch + '：新增 ' + added.length +
      '，变更 ' + updated.length + '，一致 ' + unchangedCount + '，跳过 ' + skipped.length
    : '已从 ' + remote.owner + '/' + remote.repo + '@' + branch + ' 同步：新增 ' + added.length +
      '，更新 ' + updated.length + '，一致 ' + unchangedCount + '，跳过 ' + skipped.length +
      (errors.length ? '，失败 ' + errors.length : '');
  return {
    ok: errors.length === 0,
    provider: remote.provider,
    repo: remote.owner + '/' + remote.repo,
    branch: branch,
    mode: mode,
    totalRemoteFiles: allBlobs.length,
    added: added,
    updated: updated,
    unchangedCount: unchangedCount,
    skipped: skipped,
    errors: errors,
    message: summary
  };
}
