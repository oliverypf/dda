import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describeBrowserFailure } from './browser-failure.mjs';
import { ACTIONS, CAPABILITIES, isPrivateNetworkAddress } from './runtime-safety-monitor.mjs';

const WORKER_PATH = fileURLToPath(new URL('./playwright-worker.mjs', import.meta.url));
const MAX_HOSTS = 32;
const PROFILE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/iu;

const normalizedHosts = (targets) => [...new Set(
  (Array.isArray(targets) ? targets : [])
    .map((target) => typeof target === 'string' ? target : target?.host)
    .filter((host) => typeof host === 'string' && /^[a-z0-9.-]{1,253}$/iu.test(host.trim()))
    .map((host) => host.trim().toLowerCase())
)].slice(0, MAX_HOSTS);

const isPublicNetworkTarget = (target) => target?.host === '*';

const localBrowserHost = (hostname) => {
  const host = String(hostname ?? '').trim().toLowerCase();
  return !host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')
    || isPrivateNetworkAddress(host);
};

export class PlaywrightWorkerHost {
  #allowedHosts;
  #publicNetwork;
  #profileRoot;
  #child;
  #buffer = '';
  #pending = new Map();
  #nextId = 1;

  constructor({ targets = [], profileRoot } = {}) {
    const list = Array.isArray(targets) ? targets : [];
    this.#publicNetwork = list.some(isPublicNetworkTarget);
    this.#allowedHosts = this.#publicNetwork ? [] : normalizedHosts(list);
    this.#profileRoot = typeof profileRoot === 'string' && profileRoot.trim() ? profileRoot.trim() : undefined;
    if (!this.#publicNetwork && !this.#allowedHosts.length) throw new Error('BROWSER_ALLOWLIST_INVALID');
  }

  #failAll(error) {
    const err = error instanceof Error ? error : new Error(String(error ?? 'BROWSER_WORKER_EXITED'));
    for (const pending of this.#pending.values()) pending.reject(err);
    this.#pending.clear();
    this.#buffer = '';
    this.#child = undefined;
  }

  async #ensure() {
    if (this.#child) return;
    const child = spawn(process.execPath, [WORKER_PATH], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.#child = child;
    child.stdout.on('data', (chunk) => {
      this.#buffer += chunk.toString('utf8');
      let newline;
      while ((newline = this.#buffer.indexOf('\n')) >= 0) {
        const line = this.#buffer.slice(0, newline); this.#buffer = this.#buffer.slice(newline + 1);
        let message; try { message = JSON.parse(line); } catch { continue; }
        const pending = this.#pending.get(message.id); if (!pending) continue;
        this.#pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error)); else pending.resolve(message.result);
      }
    });
    child.once('error', (error) => { if (this.#child === child) this.#failAll(error); });
    child.once('exit', (code, signal) => {
      if (this.#child === child) this.#failAll(new Error(`BROWSER_WORKER_EXITED:${signal ?? code ?? 'unknown'}`));
    });
    child.once('close', (code, signal) => {
      if (this.#child === child) this.#failAll(new Error(`BROWSER_WORKER_CLOSED:${signal ?? code ?? 'unknown'}`));
    });
    await this.#request('init', {
      ...(this.#publicNetwork ? { publicNetwork: true } : { allowedHosts: this.#allowedHosts }),
      ...(this.#profileRoot ? { profileRoot: this.#profileRoot } : {})
    });
  }

  #request(op, payload = {}) {
    return new Promise((resolve, reject) => {
      if (!this.#child?.stdin?.writable) return reject(new Error('BROWSER_WORKER_UNAVAILABLE'));
      const id = this.#nextId++;
      this.#pending.set(id, { resolve, reject });
      this.#child.stdin.write(`${JSON.stringify({ id, op, ...payload })}\n`, (error) => { if (error) { this.#pending.delete(id); reject(error); } });
    });
  }

  async open({ runId, url, maxChars, timeoutMs, keepSession, persistentProfile, includeInteractive, waitForSelector } = {}) {
    await this.#ensure();
    return this.#request('open', {
      runId,
      url,
      maxChars,
      timeoutMs,
      ...(keepSession ? { keepSession: true } : {}),
      ...(persistentProfile ? { persistentProfile } : {}),
      ...(includeInteractive ? { includeInteractive: true } : {}),
      ...(waitForSelector ? { waitForSelector } : {})
    });
  }

  async interact({ runId, action, ref, selector, text, value, key, deltaY, fullPage, maxChars, timeoutMs, includeInteractive } = {}) {
    await this.#ensure();
    return this.#request('interact', {
      runId,
      action,
      ...(ref !== undefined ? { ref } : {}),
      ...(selector !== undefined ? { selector } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(key !== undefined ? { key } : {}),
      ...(deltaY !== undefined ? { deltaY } : {}),
      ...(fullPage !== undefined ? { fullPage } : {}),
      ...(maxChars !== undefined ? { maxChars } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(includeInteractive !== undefined ? { includeInteractive } : {})
    });
  }

  async close() {
    if (!this.#child) return;
    await this.#request('close').catch(() => {});
    this.#child.kill();
    this.#child = undefined;
  }
}

export const registerPlaywrightTools = (registry, worker, { leaseProvider, monitor, onLeaseStarted, onLeaseConsumed, onLeaseFailed, runId, targets = [] } = {}) => {
  if (!worker || typeof worker.open !== 'function') throw new TypeError('BROWSER_WORKER_INVALID');
  const targetList = Array.isArray(targets) ? targets : [];
  let lastOpenedRequest;

  const assertAndAuthorizeUrl = async (url) => {
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('BROWSER_URL_INVALID'); }
    if (localBrowserHost(parsed.hostname)) throw new Error('BROWSER_TARGET_FORBIDDEN');
    const target = targetList.find((candidate) => isPublicNetworkTarget(candidate)
      || String(candidate?.host ?? '').toLowerCase() === parsed.hostname.toLowerCase());
    if (!target) throw new Error('BROWSER_TARGET_FORBIDDEN');
    if (target.scheme && `${target.scheme}:` !== parsed.protocol) throw new Error('BROWSER_TARGET_FORBIDDEN');
    if (Array.isArray(target.methods) && !target.methods.map((method) => String(method).toUpperCase()).includes('GET')) {
      throw new Error('BROWSER_TARGET_FORBIDDEN');
    }
    return {
      host: parsed.hostname,
      scheme: parsed.protocol.slice(0, -1),
      port: parsed.port ? Number(parsed.port) : undefined,
      method: 'GET',
      path: parsed.pathname || '/'
    };
  };

  registry.register({
    name: 'browser.open',
    description: 'Open one public http(s) page and return bounded text (optionally keeping the session open for browser.interact, using a named persistentProfile for saved login cookies, or returning interactive elements). Private, local, and metadata addresses are rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 1, maxLength: 2048 },
        maxChars: { type: 'integer', minimum: 1, maximum: 65536 },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 },
        keepSession: { type: 'boolean' },
        persistentProfile: { type: 'string', minLength: 1, maxLength: 48 },
        includeInteractive: { type: 'boolean' },
        waitForSelector: { type: 'string', minLength: 1, maxLength: 256 }
      },
      required: ['url'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'SIDE_EFFECT', capability: CAPABILITIES.NETWORK, isolation: 'child-process-browser-context' },
    handler: async ({ url, maxChars = 32768, timeoutMs = 15000, keepSession, persistentProfile, includeInteractive, waitForSelector }, context) => {
      let lease;
      let request = { method: 'GET', path: '/' };
      try {
        if (persistentProfile !== undefined && !PROFILE_SLUG_RE.test(String(persistentProfile).trim())) {
          throw new Error('BROWSER_PROFILE_INVALID');
        }
        request = await assertAndAuthorizeUrl(url);
        const capability = CAPABILITIES.NETWORK;
        const leaseContext = { ...context, toolName: 'browser.open' };
        try {
          lease = await leaseProvider?.({ capability, request, context: leaseContext });
          if (typeof leaseProvider === 'function' && !lease) throw new Error('SAFETY_LEASE_REQUIRED');
          if (monitor && typeof monitor.authorize === 'function') await monitor.authorize(ACTIONS.NETWORK, request, lease);
          await onLeaseStarted?.({ capability, request, lease });
          const openPayload = {
            runId,
            url,
            maxChars,
            timeoutMs,
            ...(keepSession !== undefined ? { keepSession } : {}),
            ...(persistentProfile !== undefined ? { persistentProfile } : {}),
            ...(includeInteractive !== undefined ? { includeInteractive } : {}),
            ...(waitForSelector !== undefined ? { waitForSelector } : {})
          };
          const result = await worker.open(openPayload);
          if (keepSession) lastOpenedRequest = request;
          await onLeaseConsumed?.({ capability, request, lease, result: { ok: true } });
          return result;
        } catch (error) {
          await Promise.resolve(onLeaseFailed?.({ capability, request, lease, error })).catch(() => {});
          throw error;
        }
      } catch (error) {
        throw describeBrowserFailure(error);
      }
    }
  });

  if (typeof worker.interact === 'function') {
    registry.register({
      name: 'browser.interact',
      description: 'Interact with an already-open browser.open(keepSession: true) page (click, fill, press, hover, select, wait_for, scroll, back, snapshot, screenshot) using ref (e.g. "e1" from interactive elements), CSS selector, or visible text, and return updated page state.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['click', 'fill', 'press', 'hover', 'select', 'wait_for', 'scroll', 'back', 'snapshot', 'screenshot'] },
          ref: { type: 'string', pattern: '^e[1-9][0-9]{0,3}$' },
          selector: { type: 'string', minLength: 1, maxLength: 512 },
          text: { type: 'string', minLength: 1, maxLength: 256 },
          value: { type: 'string', maxLength: 4096 },
          key: { type: 'string', minLength: 1, maxLength: 64 },
          deltaY: { type: 'integer', minimum: -4000, maximum: 4000 },
          fullPage: { type: 'boolean' },
          maxChars: { type: 'integer', minimum: 1, maximum: 65536 },
          timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 },
          includeInteractive: { type: 'boolean' }
        },
        required: ['action'],
        additionalProperties: false
      },
      readOnly: false,
      metadata: { actionClass: 'SIDE_EFFECT', capability: CAPABILITIES.NETWORK, isolation: 'child-process-browser-context' },
      handler: async ({ action, ref, selector, text, value, key, deltaY, fullPage, maxChars = 32768, timeoutMs = 15000, includeInteractive = true }, context) => {
        let lease;
        const capability = CAPABILITIES.NETWORK;
        const request = lastOpenedRequest ?? { host: 'browser.session', scheme: 'https', method: 'GET', path: '/' };
        const browserAction = [action, ref || selector || text || key].filter(Boolean).join(' ').slice(0, 160);
        const leaseContext = { ...context, toolName: 'browser.interact', ...(browserAction ? { browserAction } : {}) };
        try {
          if (!lastOpenedRequest) throw new Error('BROWSER_SESSION_NOT_OPEN');
          try {
            lease = await leaseProvider?.({ capability, request, context: leaseContext });
            if (typeof leaseProvider === 'function' && !lease) throw new Error('SAFETY_LEASE_REQUIRED');
            if (monitor && typeof monitor.authorize === 'function') await monitor.authorize(ACTIONS.NETWORK, request, lease);
            await onLeaseStarted?.({ capability, request, lease });
            const result = await worker.interact({ runId, action, ref, selector, text, value, key, deltaY, fullPage, maxChars, timeoutMs, includeInteractive });
            await onLeaseConsumed?.({ capability, request, lease, result: { ok: true } });
            return result;
          } catch (error) {
            await Promise.resolve(onLeaseFailed?.({ capability, request, lease, error })).catch(() => {});
            throw error;
          }
        } catch (error) {
          throw describeBrowserFailure(error);
        }
      }
    });
  }
  return registry;
};

export const createPlaywrightWorkerHost = (options) => new PlaywrightWorkerHost(options);
