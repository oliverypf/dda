import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { describeBrowserFailure } from './browser-failure.mjs';
import { isSafeProxyValue, resolveWindowsSystemProxyEnv } from './platform/windows-proxy.mjs';
import { isPrivateNetworkAddress } from './runtime-safety-monitor.mjs';

let browser;
let initialized = false;
let publicNetwork = false;
let allowedHosts = new Set();
let profileRoot = '';
const contexts = new Map();
const persistentContexts = new Map();
const sessionPages = new Map();
const publicVerdicts = new Map();

const PROFILE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/iu;
const INTERACT_ACTIONS = new Set(['click', 'fill', 'press', 'hover', 'select', 'wait_for', 'scroll', 'back', 'snapshot', 'screenshot']);
const REF_ID_RE = /^e[1-9]\d{0,3}$/u;

const reply = (id, value, error) => {
  process.stdout.write(`${JSON.stringify({ id, ...(error ? { error: String(error.message || error) } : { result: value }) })}\n`);
};

const defaultProfileRoot = () => {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (process.platform === 'win32' && localAppData) {
    return join(localAppData, 'hmCodex', 'browser-profiles');
  }
  return join(homedir(), '.hmcodex', 'browser-profiles');
};

const resolvePersistentProfileDir = (slug) => {
  const trimmed = String(slug ?? '').trim().toLowerCase();
  if (!PROFILE_SLUG_RE.test(trimmed) || trimmed.includes('..')) {
    throw new Error('BROWSER_PROFILE_INVALID');
  }
  const base = resolve(profileRoot || defaultProfileRoot());
  const target = resolve(base, trimmed);
  if (!target.startsWith(`${base}`) || target === base) {
    throw new Error('BROWSER_PROFILE_INVALID');
  }
  return target;
};

const namedLocalHost = (hostname) => {
  const host = String(hostname ?? '').trim().toLowerCase();
  return !host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal');
};

const PUBLIC_VERDICT_TTL_MS = 5_000;

const publicHostAllowed = async (hostname) => {
  const host = String(hostname ?? '').trim().toLowerCase();
  const cached = publicVerdicts.get(host);
  if (cached && cached.expiresAt > Date.now()) return cached.allowed;
  const allowed = await (async () => {
    if (namedLocalHost(host) || isPrivateNetworkAddress(host)) return false;
    const records = await lookup(host, { all: true }).catch(() => null);
    const addresses = (Array.isArray(records) ? records : [records])
      .map((record) => typeof record === 'string' ? record : record?.address)
      .filter((value) => typeof value === 'string' && value);
    return addresses.length > 0 && addresses.every((address) => !isPrivateNetworkAddress(address));
  })();
  publicVerdicts.set(host, { allowed, expiresAt: Date.now() + PUBLIC_VERDICT_TTL_MS });
  return allowed;
};

const assertHost = async (value) => {
  let url;
  try { url = new URL(value); } catch { throw new Error('BROWSER_URL_INVALID'); }
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('BROWSER_TARGET_FORBIDDEN');
  if (publicNetwork) {
    if (!(await publicHostAllowed(url.hostname))) throw new Error('BROWSER_TARGET_FORBIDDEN');
    return url;
  }
  if (!allowedHosts.has(url.hostname.toLowerCase())) throw new Error('BROWSER_TARGET_FORBIDDEN');
  return url;
};

const DEFAULT_DESKTOP_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TRIVIAL_PAGE_TEXT_RE = /^(?:loading(?:\.{1,3}|…)?|加载中[.…]*|enable javascript|please enable javascript(?: to (?:run|view|use) (?:this|the) (?:app|site))?[.!]?)$/iu;
const MIN_HYDRATED_TEXT_CHARS = 80;

const desktopUserAgentFor = (launchedBrowser) => {
  const version = typeof launchedBrowser?.version === 'function' ? String(launchedBrowser.version() || '') : '';
  const major = /^(\d+)/u.exec(version)?.[1];
  return major
    ? `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
    : DEFAULT_DESKTOP_USER_AGENT;
};

const resolveBrowserProxyConfig = async () => {
  const explicit = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']
    .map((key) => process.env[key])
    .find((value) => isSafeProxyValue(value));
  const bypass = process.env.NO_PROXY || process.env.no_proxy || 'localhost,127.0.0.1,::1';
  if (explicit) return { server: explicit.trim(), bypass };
  const discovered = await resolveWindowsSystemProxyEnv({ env: process.env }).catch(() => ({}));
  const server = discovered.HTTPS_PROXY || discovered.HTTP_PROXY || discovered.ALL_PROXY;
  if (!server || !isSafeProxyValue(server)) return undefined;
  return { server, bypass: discovered.NO_PROXY || bypass };
};

const installContextRouteGuard = async (context) => {
  await context.route('**/*', async (route) => {
    try {
      const url = new URL(route.request().url());
      if (!['http:', 'https:'].includes(url.protocol)) return route.abort('blockedbyclient');
      if (publicNetwork) return (await publicHostAllowed(url.hostname)) ? route.continue() : route.abort('blockedbyclient');
      if (allowedHosts.has(url.hostname.toLowerCase())) return route.continue();
      return route.abort('blockedbyclient');
    } catch {
      return route.abort('blockedbyclient');
    }
  });
};

const launchBrowser = async () => {
  const { chromium } = await import('playwright');
  const proxy = await resolveBrowserProxyConfig();
  const base = { headless: true, ...(proxy ? { proxy } : {}) };
  const attempts = [
    base,
    { ...base, channel: 'chrome' },
    { ...base, channel: 'msedge' }
  ];
  let lastError;
  for (const options of attempts) {
    try {
      return await chromium.launch(options);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('BROWSER_LAUNCH_FAILED');
};

const launchPersistentBrowserContext = async (profileDir) => {
  const { chromium } = await import('playwright');
  await mkdir(profileDir, { recursive: true });
  const proxy = await resolveBrowserProxyConfig();
  const base = {
    headless: true,
    serviceWorkers: 'block',
    userAgent: DEFAULT_DESKTOP_USER_AGENT,
    viewport: { width: 1280, height: 800 },
    ...(proxy ? { proxy } : {})
  };
  const attempts = [
    base,
    { ...base, channel: 'chrome' },
    { ...base, channel: 'msedge' }
  ];
  let lastError;
  for (const options of attempts) {
    try {
      const context = await chromium.launchPersistentContext(profileDir, options);
      await installContextRouteGuard(context);
      return context;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('BROWSER_LAUNCH_FAILED');
};

const readRenderedPageText = async (page, maxChars) => {
  const raw = await page.evaluate((minChars) => {
    const clean = (value) => String(value ?? '')
      .replace(/[^\S\n]+/gu, ' ')
      .replace(/ *\n */gu, '\n')
      .replace(/\n{3,}/gu, '\n\n')
      .trim();
    const primary = document.querySelector('main, article, [role="main"]');
    const primaryText = primary ? clean(primary.innerText) : '';
    if (primaryText.length >= minChars) return primaryText;
    return clean(document.body?.innerText);
  }, MIN_HYDRATED_TEXT_CHARS).catch(() => '');
  return String(raw ?? '').slice(0, maxChars);
};

const readInteractiveElements = async (page, limit = 40) => {
  const elements = await page.evaluate((maxItems) => {
    const selector = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"]';
    const nodes = Array.from(document.querySelectorAll(selector));
    const out = [];
    for (const el of nodes) {
      if (out.length >= maxItems) break;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const tag = el.tagName.toLowerCase();
      const text = String(el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      const id = el.id ? `#${CSS.escape(el.id)}` : '';
      const nameAttr = el.getAttribute('name');
      const role = el.getAttribute('role') || '';
      const type = el.getAttribute('type') || '';
      const ref = `e${out.length + 1}`;
      el.setAttribute('data-dda-ref', ref);
      const hintSelector = id
        || (nameAttr ? `${tag}[name="${nameAttr.replace(/"/g, '\\"')}"]` : '')
        || (el.getAttribute('aria-label') ? `${tag}[aria-label="${el.getAttribute('aria-label').replace(/"/g, '\\"')}"]` : '')
        || `[data-dda-ref="${ref}"]`;
      out.push({
        index: out.length + 1,
        ref,
        tag,
        ...(role ? { role } : {}),
        ...(type ? { type } : {}),
        ...(text ? { text } : {}),
        selector: hintSelector
      });
    }
    return out;
  }, Math.min(Math.max(Number(limit) || 40, 1), 80)).catch(() => []);
  return Array.isArray(elements) ? elements : [];
};

const contextFor = async (runId, persistentProfile) => {
  if (persistentProfile) {
    const profileDir = resolvePersistentProfileDir(persistentProfile);
    if (!persistentContexts.has(profileDir)) {
      persistentContexts.set(profileDir, await launchPersistentBrowserContext(profileDir));
    }
    return persistentContexts.get(profileDir);
  }
  if (!contexts.has(runId)) {
    if (!browser) {
      browser = await launchBrowser();
    }
    const context = await browser.newContext({
      serviceWorkers: 'block',
      userAgent: desktopUserAgentFor(browser),
      viewport: { width: 1280, height: 800 }
    });
    await installContextRouteGuard(context);
    contexts.set(runId, context);
  }
  return contexts.get(runId);
};

const collectPageSnapshot = async (page, { maxChars = 32768, includeInteractive = false } = {}) => {
  const finalUrl = await assertHost(page.url());
  const text = await readRenderedPageText(page, maxChars);
  const title = await page.title().catch(() => '');
  const interactive = includeInteractive ? await readInteractiveElements(page) : undefined;
  return {
    ok: true,
    url: finalUrl.toString(),
    title: title.slice(0, 512),
    text,
    ...(interactive ? { interactive } : {})
  };
};

const closeAllResources = async () => {
  for (const page of sessionPages.values()) await page.close().catch(() => {});
  sessionPages.clear();
  for (const context of contexts.values()) await context.close().catch(() => {});
  contexts.clear();
  for (const context of persistentContexts.values()) await context.close().catch(() => {});
  persistentContexts.clear();
  await Promise.resolve(browser?.close?.()).catch(() => {});
  browser = undefined;
};

const handleInteract = async (message) => {
  if (typeof message.runId !== 'string' || !INTERACT_ACTIONS.has(message.action)) {
    throw new Error('BROWSER_REQUEST_INVALID');
  }
  const page = sessionPages.get(message.runId);
  if (!page || page.isClosed()) {
    throw new Error('BROWSER_SESSION_NOT_OPEN');
  }
  const timeoutMs = Math.min(Math.max(Number(message.timeoutMs) || 15000, 1000), 60000);
  const maxChars = Math.min(Math.max(Number(message.maxChars) || 32768, 1), 65536);
  const ref = typeof message.ref === 'string' && REF_ID_RE.test(message.ref.trim()) ? message.ref.trim() : undefined;
  const selector = ref
    ? `[data-dda-ref="${ref}"]`
    : (typeof message.selector === 'string' && message.selector.trim() ? message.selector.trim() : undefined);
  const textTarget = typeof message.text === 'string' && message.text.trim() ? message.text.trim() : undefined;

  if (message.action === 'click') {
    if (selector) await page.locator(selector).first().click({ timeout: timeoutMs });
    else if (textTarget) await page.getByText(textTarget, { exact: false }).first().click({ timeout: timeoutMs });
    else throw new Error('BROWSER_SELECTOR_REQUIRED');
    await page.waitForLoadState('domcontentloaded', { timeout: Math.min(timeoutMs, 5000) }).catch(() => {});
  } else if (message.action === 'hover') {
    if (selector) await page.locator(selector).first().hover({ timeout: timeoutMs });
    else if (textTarget) await page.getByText(textTarget, { exact: false }).first().hover({ timeout: timeoutMs });
    else throw new Error('BROWSER_SELECTOR_REQUIRED');
  } else if (message.action === 'select') {
    if (!selector || typeof message.value !== 'string') throw new Error('BROWSER_SELECTOR_REQUIRED');
    await page.locator(selector).first().selectOption(message.value, { timeout: timeoutMs });
  } else if (message.action === 'fill') {
    if (!selector || typeof message.value !== 'string') throw new Error('BROWSER_SELECTOR_REQUIRED');
    await page.locator(selector).first().fill(message.value, { timeout: timeoutMs });
  } else if (message.action === 'press') {
    const key = typeof message.key === 'string' && message.key.trim() ? message.key.trim() : 'Enter';
    if (selector) await page.locator(selector).first().press(key, { timeout: timeoutMs });
    else await page.keyboard.press(key);
    await page.waitForLoadState('domcontentloaded', { timeout: Math.min(timeoutMs, 3000) }).catch(() => {});
  } else if (message.action === 'wait_for') {
    if (selector) await page.locator(selector).first().waitFor({ state: 'visible', timeout: timeoutMs });
    else if (textTarget) await page.getByText(textTarget, { exact: false }).first().waitFor({ state: 'visible', timeout: timeoutMs });
    else await page.waitForLoadState('networkidle', { timeout: Math.min(timeoutMs, 8000) }).catch(() => {});
  } else if (message.action === 'scroll') {
    const deltaY = Number.isFinite(message.deltaY) ? Math.max(-4000, Math.min(4000, Number(message.deltaY))) : 600;
    await page.mouse.wheel(0, deltaY);
    await page.waitForTimeout(250);
  } else if (message.action === 'back') {
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {});
  } else if (message.action === 'screenshot') {
    const finalUrl = await assertHost(page.url());
    const buf = await page.screenshot({ type: 'png', fullPage: message.fullPage === true, timeout: timeoutMs });
    const title = await page.title().catch(() => '');
    const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
    return {
      ok: true,
      url: finalUrl.toString(),
      title: title.slice(0, 512),
      mimeType: 'image/png',
      bytes: buf.byteLength,
      width: viewport.width,
      height: viewport.height,
      contentDigest: `sha256:${createHash('sha256').update(buf).digest('hex')}`
    };
  }

  return collectPageSnapshot(page, {
    maxChars,
    includeInteractive: message.includeInteractive !== false
  });
};

const handle = async (message) => {
  if (!message || typeof message !== 'object') throw new Error('BROWSER_REQUEST_INVALID');
  if (message.op === 'init') {
    if (initialized) throw new Error('BROWSER_ALREADY_INITIALIZED');
    if (typeof message.profileRoot === 'string' && message.profileRoot.trim()) {
      profileRoot = message.profileRoot.trim();
    }
    if (message.publicNetwork === true) {
      publicNetwork = true;
      initialized = true;
      return { ok: true, publicNetwork: true };
    }
    if (!Array.isArray(message.allowedHosts) || message.allowedHosts.length < 1 || message.allowedHosts.length > 32) throw new Error('BROWSER_ALLOWLIST_INVALID');
    allowedHosts = new Set(message.allowedHosts.map((host) => String(host).trim().toLowerCase()).filter((host) => /^[a-z0-9.-]{1,253}$/u.test(host)));
    if (!allowedHosts.size) throw new Error('BROWSER_ALLOWLIST_INVALID');
    initialized = true;
    return { ok: true, allowedHosts: [...allowedHosts] };
  }
  if (!initialized) throw new Error('BROWSER_NOT_INITIALIZED');
  if (message.op === 'close') {
    await closeAllResources();
    setImmediate(() => process.exit(0));
    return { ok: true, closed: true };
  }
  if (message.op === 'interact') {
    return handleInteract(message);
  }
  if (message.op !== 'open' || typeof message.runId !== 'string') throw new Error('BROWSER_REQUEST_INVALID');
  const url = await assertHost(message.url);
  const keepSession = message.keepSession === true;
  const includeInteractive = message.includeInteractive === true;
  const context = await contextFor(message.runId, message.persistentProfile);
  let page = keepSession ? sessionPages.get(message.runId) : undefined;
  if (!page || page.isClosed()) {
    page = await context.newPage();
    if (keepSession) sessionPages.set(message.runId, page);
  }
  const totalTimeoutMs = Math.min(Math.max(Number(message.timeoutMs) || 15000, 1000), 60000);
  const deadline = Date.now() + totalTimeoutMs;
  const remainingMs = (capMs) => Math.max(0, Math.min(capMs, deadline - Date.now()));
  try {
    const response = await page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: totalTimeoutMs });
    if (typeof message.waitForSelector === 'string' && message.waitForSelector.trim()) {
      const waitMs = remainingMs(8000);
      if (waitMs >= 200) {
        await page.locator(message.waitForSelector.trim()).first().waitFor({ state: 'visible', timeout: waitMs }).catch(() => {});
      }
    }
    const finalUrl = await assertHost(page.url());
    const maxChars = Math.min(Math.max(Number(message.maxChars) || 32768, 1), 65536);
    let text = await readRenderedPageText(page, maxChars);
    if (!text || text.length < MIN_HYDRATED_TEXT_CHARS || TRIVIAL_PAGE_TEXT_RE.test(text)) {
      const hydrateWaitMs = remainingMs(8000);
      if (hydrateWaitMs >= 200) {
        await page.waitForFunction(
          (minChars) => {
            const content = (document.body?.innerText || '').trim();
            if (content.length < minChars) return false;
            return !/^(?:loading(?:\.{1,3}|…)?|加载中[.…]*)$/iu.test(content);
          },
          MIN_HYDRATED_TEXT_CHARS,
          { timeout: hydrateWaitMs }
        ).catch(() => {});
      }
      const settleWaitMs = remainingMs(2500);
      if (settleWaitMs >= 200) {
        await page.waitForLoadState('networkidle', { timeout: settleWaitMs }).catch(() => {});
      }
      text = await readRenderedPageText(page, maxChars);
    }
    const title = await page.title().catch(() => '');
    const interactive = includeInteractive ? await readInteractiveElements(page) : undefined;
    return {
      ok: true,
      url: finalUrl.toString(),
      title: title.slice(0, 512),
      text,
      status: response?.status?.() ?? null,
      ...(keepSession ? { sessionOpen: true } : {}),
      ...(interactive ? { interactive } : {})
    };
  } finally {
    if (!keepSession) {
      await page.close().catch(() => {});
    }
  }
};

const lines = createInterface({ input: process.stdin });
lines.on('line', async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  try { reply(message.id, await handle(message)); } catch (error) { reply(message.id, undefined, describeBrowserFailure(error)); }
});

process.on('SIGTERM', async () => {
  await closeAllResources();
  process.exit(0);
});
