export interface NetworkTargetOption {
  host: string;
  port?: number;
  scheme?: 'https' | 'http';
  methods?: string[];
}

export interface NetworkTargetParseResult {
  targets: NetworkTargetOption[];
  error: string;
}

export interface NetworkAccessSummary {
  open: boolean;
  label: string;
}

export interface NetworkTargetRequest {
  host: string;
  scheme?: string;
  port?: number;
  method?: string;
}

export const PUBLIC_NETWORK_TARGET: NetworkTargetOption = { host: '*' };

const NETWORK_TARGET_METHODS: string[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

interface RawNetworkTarget {
  host?: Object;
  port?: Object;
  scheme?: Object;
  methods?: Object;
}

function cloneTarget(target: NetworkTargetOption): NetworkTargetOption {
  const copy: NetworkTargetOption = { host: target.host };
  if (target.port !== undefined) { copy.port = target.port; }
  if (target.scheme !== undefined) { copy.scheme = target.scheme; }
  if (target.methods !== undefined) { copy.methods = target.methods.slice(); }
  return copy;
}

/** Blank text means public internet. An explicit list, including [], is kept. Invalid text stays closed. */
export function effectiveLeaseNetworkTargets(
  text: string,
  parsed: NetworkTargetOption[],
  error: string
): NetworkTargetOption[] {
  if (error || text.trim()) {
    return parsed.map((target: NetworkTargetOption): NetworkTargetOption => cloneTarget(target));
  }
  return [cloneTarget(PUBLIC_NETWORK_TARGET)];
}

export function networkAccessSummary(
  text: string,
  parsed: NetworkTargetOption[],
  error: string
): NetworkAccessSummary {
  if (error) {
    return { open: false, label: '名单无效，本次不开放' };
  }
  if (!text.trim()) {
    return { open: true, label: '默认开放公网 · 模型选择网址' };
  }
  if (!parsed.length) {
    return { open: false, label: '已关闭' };
  }
  const hosts = parsed.map((target: NetworkTargetOption): string => target.host).join(', ');
  return { open: true, label: '仅这些网站 · ' + hosts };
}

export function parseNetworkTargetsText(value: string): NetworkTargetParseResult {
  const text = value.trim();
  if (!text) {
    return { targets: [], error: '' };
  }
  let parsed: Object;
  try {
    parsed = JSON.parse(text) as Object;
  } catch (_) {
    return { targets: [], error: '格式无效：需要 JSON 数组' };
  }
  if (!Array.isArray(parsed)) {
    return { targets: [], error: '格式无效：需要 JSON 数组' };
  }
  const items = parsed as Object[];
  if (items.length > 32) {
    return { targets: [], error: '格式无效：最多 32 个目标对象' };
  }
  const targets: NetworkTargetOption[] = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      return { targets: [], error: '格式无效：目标必须是对象' };
    }
    const target = rawItem as RawNetworkTarget;
    const host = typeof target.host === 'string' ? target.host.trim().toLowerCase() : '';
    if (!host || host.length > 253 || /[\s/\\@?#]/.test(host)) {
      return { targets: [], error: 'host 无效：' + JSON.stringify(target.host ?? '') };
    }
    const option: NetworkTargetOption = { host: host };
    if (target.port !== undefined) {
      const portNum = typeof target.port === 'number' ? target.port : Number.NaN;
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        return { targets: [], error: 'port 无效：' + String(target.port) };
      }
      option.port = portNum;
    }
    if (target.scheme !== undefined) {
      if (target.scheme !== 'https' && target.scheme !== 'http') {
        return { targets: [], error: 'scheme 无效：' + String(target.scheme) };
      }
      option.scheme = target.scheme === 'https' ? 'https' : 'http';
    }
    if (target.methods !== undefined) {
      if (!Array.isArray(target.methods)) {
        return { targets: [], error: 'methods 无效' };
      }
      const rawMethods = target.methods as Object[];
      if (rawMethods.length === 0) {
        return { targets: [], error: 'methods 无效' };
      }
      const methods: string[] = [];
      for (const method of rawMethods) {
        const str = String(method);
        if (!NETWORK_TARGET_METHODS.includes(str)) {
          return { targets: [], error: 'methods 无效' };
        }
        methods.push(str);
      }
      option.methods = methods;
    }
    targets.push(option);
  }
  return { targets: targets, error: '' };
}

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
}

function hostMatchesTarget(targetHost: string, requestHost: string): boolean {
  if (targetHost === '*') { return true; }
  if (targetHost === requestHost) { return true; }
  if (targetHost.startsWith('*.') && targetHost.length > 2) {
    const suffix = targetHost.substring(1);
    return requestHost.endsWith(suffix) && requestHost.length > suffix.length;
  }
  return false;
}

export function isNetworkTargetAllowed(
  targets: NetworkTargetOption[],
  request: NetworkTargetRequest
): boolean {
  if (!Array.isArray(targets) || targets.length === 0) {
    return false;
  }
  const host = normalizeHost(request.host);
  if (!host) { return false; }
  const scheme = (request.scheme ?? 'https').toLowerCase().replace(/:$/, '');
  const port = request.port ?? (scheme === 'http' ? 80 : 443);
  const method = (request.method ?? 'GET').toUpperCase();
  for (const target of targets) {
    const targetHost = normalizeHost(target.host);
    if (!hostMatchesTarget(targetHost, host)) { continue; }
    if (target.scheme && target.scheme !== scheme) { continue; }
    if (target.port !== undefined && target.port !== port) { continue; }
    if (target.methods && target.methods.length > 0 && !target.methods.includes(method)) { continue; }
    return true;
  }
  return false;
}

export function isExplicitlyAllowlistedHost(targets: NetworkTargetOption[], host: string): boolean {
  if (!Array.isArray(targets) || targets.length === 0) {
    return false;
  }
  const normalized = normalizeHost(host);
  if (!normalized) { return false; }
  for (const target of targets) {
    const targetHost = normalizeHost(target.host);
    if (targetHost !== '*' && targetHost === normalized) {
      return true;
    }
  }
  return false;
}
