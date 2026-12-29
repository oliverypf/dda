// Run after build.mjs. Uses an isolated browser and a stubbed native bridge;
// it never launches the installed app or touches the user's Harness database.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const output = resolve(process.env.DDA_UI_ARTIFACTS ?? fileURLToPath(new URL('../../.codex-tmp/history-ui/', import.meta.url)));
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const path = resolve(root, pathname === '/' ? 'index.html' : pathname.slice(1));
    assert.ok(path.startsWith(root.endsWith(sep) ? root : root + sep));
    res.setHeader('Content-Type', types[extname(path)] ?? 'application/octet-stream');
    res.end(await readFile(path));
  } catch { res.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, channel: process.env.DDA_BROWSER_CHANNEL });
const results = [];
const errors = [];

async function openFixture({ savedThread = 'a', savedPage = 'workbench', staleActivePage, delaySummary = false, threadCount = 9, viewport = { width: 1440, height: 960 } } = {}) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(({ savedThread, savedPage, staleActivePage, delaySummary, threadCount }) => {
    localStorage.setItem('hmcodex.nav', JSON.stringify({ threadId: savedThread, page: savedPage }));
    localStorage.setItem('hmcodex.activePage', staleActivePage ?? savedPage);
    const threadIds = ['a', 'b', 'c', 'empty', 'broken', 'invalid', 'fresh', 'partial', 'full-turn'];
    threadIds.push(...Array.from({ length: Math.max(0, threadCount - threadIds.length) }, (_, index) => `scroll-${index}`));
    const threads = threadIds.map((id, index) => ({
      id, title: `History ${id}`, state: 'COMPLETED', turnCount: 600,
      createdAtMs: 1000 + index, updatedAtMs: 2000 + index, cwd: '/fixture'
    }));
    const waits = new Map();
    const gate = (name) => new Promise((done) => waits.set(name, done));
    const calls = [];
    const defer = new Set();
    const counts = new Map();
    const state = window.__historyTest = { calls, defer, waits,
      release(name) { const done = waits.get(name); if (!done) throw Error(`Missing gate: ${name}`); waits.delete(name); done(); },
      rootWrites: 0, longTasks: []
    };
    new PerformanceObserver((list) => state.longTasks.push(...list.getEntries().map((e) => ({ start: e.startTime, duration: e.duration }))))
      .observe({ type: 'longtask', buffered: true });
    let callbackId = 0;
    const callbacks = new Map();
    window.__TAURI_INTERNALS__ = {
      transformCallback(fn) { callbacks.set(++callbackId, fn); return callbackId; },
      async invoke(command, args = {}) {
        calls.push({ command, args, at: performance.now() });
        if (command.startsWith('plugin:event|')) return ++callbackId;
        if (command === 'runtime_snapshot') {
          await gate('health');
          return { platform: 'WINDOWS', version: 'test', readOnly: true, workspaceRead: true,
            commandExecution: false, networkSideEffects: false, runtimeReady: true, releaseChannel: 'WINDOWS_PHASE1_5_CONTROLLED' };
        }
        if (command === 'reconcile_runtime_state') { await gate('recovery'); return { ok: true, reconciled: 0 }; }
        if (command === 'default_workspace') return { rootLabel: 'Fixture', rootPath: '/fixture' };
        if (command === 'list_workspace') return [];
        if (command === 'context_sidecar_status' || command === 'dream_maintenance_status'
          || command === 'start_dream_maintenance' || command === 'desktop_settings'
          || command === 'provider_model_catalog' || command === 'configured_model_ids') return undefined;
        if (command === 'access_mode') return { mode: 'REQUIRE_APPROVAL', scope: 'USER_FILESYSTEM' };
        if (command === 'runtime_dashboard') {
          if (!args.details && delaySummary) await gate('summary');
          return { ok: true, summaryOnly: !args.details, threads,
            ...(args.details ? { modelUsage: { status: 'REPORTED', calls: 4, cacheReportedCalls: 3,
              inputTokens: 1200, cacheEligibleInputTokens: 1000, cachedInputTokens: 800,
              uncachedInputTokens: 200, cacheHitRate: 0.8, cacheCoverage: 0.75 } } : {}), execution: { records: [] },
            feedback: [], memories: [], dreams: [], plugins: [], pluginVersions: [],
            evolution: { proposals: [], reports: [], control: { enabled: true, changedAtMs: 0 } } };
        }
        if (command === 'list_thread_events') {
          const id = args.threadId;
          const count = (counts.get(id) ?? 0) + 1;
          counts.set(id, count);
          if (defer.has(id)) await gate(`events:${id}`);
          if (id === 'broken' && count === 1) throw Error('fixture history failure');
          if (id === 'full-turn') {
            const events = [
              {
                type: 'runtime_event', schemaVersion: '1.0', eventId: 'ft-1', runId: 'run-full-turn',
                sequence: 1, emittedAtMs: 2001, kind: 'history.task.run.created',
                payload: { persistedKind: 'TaskRunCreated', promptText: '编译exe' }
              },
              {
                type: 'runtime_event', schemaVersion: '1.0', eventId: 'ft-2', runId: 'run-full-turn',
                sequence: 2, emittedAtMs: 2002, kind: 'history.tool.call.requested',
                payload: { persistedKind: 'ToolCallRequested', id: 'project-executable-build', name: 'shell.execute', command: 'npm', args: ['run', 'build:windows:full-local'] }
              },
              {
                type: 'runtime_event', schemaVersion: '1.0', eventId: 'ft-3', runId: 'run-full-turn',
                sequence: 3, emittedAtMs: 2003, kind: 'history.tool.call.requested',
                payload: { persistedKind: 'ToolCallRequested', id: 'project-executable-build', name: 'shell.execute', command: 'npm', args: ['run', 'build:windows:full-local'] }
              },
              {
                type: 'runtime_event', schemaVersion: '1.0', eventId: 'ft-4', runId: 'run-full-turn',
                sequence: 4, emittedAtMs: 2004, kind: 'history.tool.invocation.completed',
                payload: { persistedKind: 'ToolInvocationCompleted', name: 'shell.execute', ok: true, outputChars: 3072, command: 'npm', args: ['run', 'build:windows:full-local'] }
              },
              {
                type: 'runtime_event', schemaVersion: '1.0', eventId: 'ft-5', runId: 'run-full-turn',
                sequence: 5, emittedAtMs: 2005, kind: 'history.semantic.verification.completed',
                payload: {
                  persistedKind: 'SemanticVerificationCompleted',
                  schemaVersion: '1.0',
                  type: 'RuntimeEvent',
                  kind: 'SemanticVerificationCompleted',
                  payload: {
                    status: 'PASS',
                    reasonCode: 'JEV_VERIFIED',
                    source: 'JEV_DECISION_PLANE',
                    failureCodes: [],
                    evidenceRefs: ['ev-1']
                  }
                }
              },
              {
                type: 'runtime_event', schemaVersion: '1.0', eventId: 'ft-6', runId: 'run-full-turn',
                sequence: 6, emittedAtMs: 2006, kind: 'history.task.run.completed',
                payload: { persistedKind: 'TaskRunCompleted', responseText: '构建完成' }
              }
            ];
            return { threadId: id, thread: threads.find((t) => t.id === id), events, limit: args.limit, hasMore: false };
          }
          const end = args.before ? Number(args.before) : 600;
          const start = Math.max(0, end - args.limit);
          const events = id === 'empty' ? [] : Array.from({ length: end - start }, (_, i) => ({
            type: 'runtime_event', schemaVersion: '1.0', eventId: `${id}-${start + i}`, runId: `run-${id}`,
            sequence: start + i + 1, emittedAtMs: 2000 + start + i,
            kind: 'history.task.run.completed', payload: { persistedKind: id === 'partial' && start + i === 599 ? 'TaskRunFailed' : 'TaskRunCompleted', outputDigest: `sha256:${id}-${start + i}`,
              ...(start + i === 599 ? { responseText: `原来的模型回复 ${id}\n\n- 已完成分析\n<script>window.historyInjected = true</script>` }
                : start + i === 598 ? { responseUnavailable: true } : { responseText: `历史回复 ${id}-${start + i}` }) }
          }));
          return { threadId: id === 'invalid' && count === 1 ? 'wrong-thread' : id,
            thread: threads.find((t) => t.id === id), events, limit: args.limit,
            hasMore: id !== 'empty' && start > 0, nextCursor: id !== 'empty' && start > 0 ? String(start) : undefined };
        }
        if (command === 'model_config') return { config: { schemaVersion: '1.0', provider: 'openai-chat',
          protocol: 'chat-completions', model: 'fixture', baseURL: 'https://example.invalid', apiKeyEnv: 'FIXTURE_KEY' } };
        if (command === 'bothub_action') return { ok: true, bots: [], rooms: [], messages: [], routines: [], spaces: [], checkins: [], pacts: [], memories: [] };
        throw Error(`Unexpected native call: ${command}`);
      }
    };
  }, { savedThread, savedPage, staleActivePage, delaySummary, threadCount });
  await page.goto(url);
  return page;
}

const choose = async (page, id) => {
  await page.locator(`[data-action="select-thread"][data-thread-id="${id}"]`).click();
  await page.waitForFunction((id) => document.querySelector('[data-history-title]')?.textContent === `History ${id}`
    && document.querySelector('[data-region="conversation"]')?.getAttribute('aria-busy') === 'false', id);
};
const identity = async (page) => page.evaluate(() => {
  window.__historyTest.rootWrites = 0;
  const selectors = ['.app-shell', '[data-region="thread-list"]', '[data-region="conversation"]', '.transcript', '.composer', 'textarea[name="prompt"]'];
  window.__historyTest.refs = selectors.map((selector) => [selector, document.querySelector(selector)]);
  const app = document.querySelector('#app');
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  Object.defineProperty(app, 'innerHTML', { configurable: true,
    get() { return descriptor.get.call(this); }, set(value) { window.__historyTest.rootWrites++; descriptor.set.call(this, value); } });
});
const assertIdentity = async (page) => assert.deepEqual(await page.evaluate(() => ({
  changed: window.__historyTest.refs.filter(([selector, element]) => document.querySelector(selector) !== element).map(([selector]) => selector),
  rootWrites: window.__historyTest.rootWrites
})), { changed: [], rootWrites: 0 });

try {
  await mkdir(output, { recursive: true });
  const page = await openFixture();
  await page.waitForSelector('[data-history-items] .timeline-item');
  await page.waitForFunction(() => document.querySelectorAll('[data-history-items] .timeline-item').length === 600);
  assert.equal(await page.locator('[data-history-items] .timeline-item').count(), 600);
  assert.equal(await page.locator('[data-action="history-older"]').isVisible(), false);
  assert.match(await page.locator('[data-history-items]').innerText(), /原来的模型回复 a/);
  assert.match(await page.locator('[data-history-items]').innerText(), /本地没有可恢复的模型回复正文/);
  assert.match(await page.locator('[data-history-status]').innerText(), /未保存模型回复正文/);
  assert.equal(await page.evaluate(() => window.historyInjected), undefined);
  const initial = await page.evaluate(() => window.__historyTest.calls);
  const dashboardCalls = initial.filter((c) => c.command === 'runtime_dashboard');
  assert.equal(dashboardCalls.filter((c) => c.args.details !== true).length, 1);
  assert.ok(dashboardCalls.filter((c) => c.args.details === true).length <= 1);
  assert.deepEqual(initial.filter((c) => c.command === 'list_thread_events').map((c) => c.args)[0], { threadId: 'a', limit: 100, before: undefined });
  assert.ok(!initial.some((c) => ['get_thread', 'reconcile_runtime_state'].includes(c.command)));
  results.push({ name: 'startup history before health/recovery, summaries plus one 100-event page', pass: true });

  assert.match(await page.locator('[data-model-cache="composer"]').innerText(), /缓存命中率/);
  assert.match(await page.locator('[data-model-cache="composer"]').innerText(), /0 轮/);
  await identity(page);
  await page.locator('textarea[name="prompt"]').fill('draft survives switching');
  await page.evaluate(() => window.__historyTest.release('health'));
  await page.waitForFunction(() => window.__historyTest.waits.has('recovery'));
  await choose(page, 'b');
  await assertIdentity(page);
  assert.equal(await page.locator('textarea[name="prompt"]').inputValue(), 'draft survives switching');
  await page.evaluate(() => window.__historyTest.release('recovery'));
  await choose(page, 'a');
  await assertIdentity(page);
  const metric = page.locator('[data-model-cache="composer"]');
  assert.match(await metric.innerText(), /缓存命中率 未知/);
  assert.doesNotMatch(await metric.innerText(), /80\.0%/);
  const box = await metric.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= page.viewportSize().height);
  await page.screenshot({ path: resolve(output, 'cache-history.png') });
  results.push({ name: 'history cache updates in viewport without replacing composer or requiring diagnostics', pass: true });
  results.push({ name: 'history switches during recovery without replacing shell/sidebar/composer/transcript', pass: true });

  await page.waitForFunction(() => document.querySelector('[data-history-items]').children.length === 600);
  assert.equal(await page.locator('[data-action="history-older"]').isVisible(), false);
  assert.equal(await page.locator('[data-history-items] .timeline-item').evaluateAll((rows) => new Set(rows.map((r) => r.dataset.itemId)).size), 600);
  await assertIdentity(page);
  results.push({ name: 'all older pages reachable, existing rows/disclosures preserved', pass: true });

  await page.evaluate(() => window.__historyTest.defer.add('c'));
  await page.locator('[data-action="select-thread"][data-thread-id="c"]').click();
  await page.waitForFunction(() => window.__historyTest.waits.has('events:c'));
  await choose(page, 'b');
  await page.evaluate(() => { window.__historyTest.defer.delete('c'); window.__historyTest.release('events:c'); });
  await page.waitForFunction(() => document.querySelector('[data-history-title]')?.textContent === 'History b');
  assert.ok((await page.locator('[data-history-items] .timeline-item').first().getAttribute('data-item-id')).includes('b-'));
  await assertIdentity(page);
  results.push({ name: 'late response cannot overwrite newer selection', pass: true });

  for (const id of ['broken', 'invalid']) {
    await choose(page, id);
    assert.ok(await page.locator('[data-history-status]').textContent());
    assert.equal(await page.locator('textarea[name="prompt"]').isDisabled(), true);
    await page.locator('[data-action="history-older"]').click();
    await page.waitForFunction(() => {
      const items = document.querySelectorAll('[data-history-items] .timeline-item').length;
      return items === 0 || items >= 100;
    });
    await page.waitForFunction(() => document.querySelector('textarea[name="prompt"]')?.disabled === false);
    if (id === 'broken') {
      await page.waitForFunction(() => document.querySelectorAll('[data-history-items] .timeline-item').length === 600);
      assert.equal(await page.locator('[data-history-items] .timeline-item').count(), 600);
    }
    assert.equal(await page.locator('textarea[name="prompt"]').isEnabled(), true);
  }
  await choose(page, 'partial');
  assert.match(await page.locator('[data-history-items]').innerText(), /中断前的回复/);
  assert.match(await page.locator('[data-history-items]').innerText(), /原来的模型回复 partial/);
  assert.equal(await page.locator('[data-history-items] .timeline-error').count(), 1);
  results.push({ name: 'interrupted response is restored alongside the failure', pass: true });
  await choose(page, 'empty');
  assert.equal(await page.locator('[data-history-items] .timeline-item').count(), 0);
  assert.match(await page.locator('[data-history-items]').innerText(), /此会话没有对话内容/);
  assert.equal(await page.locator('[data-action="history-older"]').isVisible(), false);
  results.push({ name: 'empty history, failed reads and invalid page identity recover correctly', pass: true });

  await choose(page, 'full-turn');
  await page.waitForSelector('[data-history-items] .timeline-user');
  const fullTurnText = await page.locator('[data-history-items]').innerText();
  assert.match(await page.locator('[data-history-items] .timeline-user').innerText(), /编译exe/);
  assert.equal(await page.locator('[data-history-items] .timeline-item[data-status="PENDING"], [data-history-items] .timeline-item[data-status="STREAMING"]').count(), 0);
  assert.doesNotMatch(fullTurnText, /正在执行命令|1\/2|等待中|未知状态|未提供摘要/);
  const completedToolText = await page.locator('[data-history-items] .timeline-tool-step[data-status="COMPLETE"]').innerText();
  assert.match(completedToolText, /执行命令/);
  assert.match(completedToolText, /npm run build:windows:full-local/);
  assert.equal(await page.locator('[data-history-items] .timeline-item', { hasText: '语义验证结果' }).count(), 0);
  assert.doesNotMatch(fullTurnText, /语义 Verifier 证据|语义验证结果/);
  assert.match(fullTurnText, /构建完成/);
  results.push({ name: 'full turn history restores user prompt, deduplicates tool calls, hides semantic verification noise and renders reply', pass: true });

  await choose(page, 'a');
  const historyCalls = await page.evaluate(() => window.__historyTest.calls.filter((c) => c.command === 'list_thread_events').length);
  if (!(await page.locator('.app-shell').getAttribute('class')).includes('context-open')) {
    await page.locator('.context-toggle[data-action="toggle-context"]').click();
  }
  await page.locator('.context-page-nav [data-action="navigate"][data-page="memory"]').click();
  await page.waitForFunction(() => window.__historyTest.calls.some((c) => c.command === 'runtime_dashboard' && c.args.details));
  await page.locator('[data-action="select-thread"][data-thread-id="a"]').click();
  await page.waitForSelector('[data-history-items] .timeline-item');
  assert.equal(await page.evaluate(() => window.__historyTest.calls.filter((c) => c.command === 'list_thread_events').length), historyCalls);
  await page.locator('[data-action="open-settings"]').click();
  await page.waitForSelector('[data-settings-dialog]');
  await page.locator('[data-action="close-settings"]').last().click();
  await page.waitForSelector('[data-history-items] .timeline-item');
  assert.equal(await page.locator('textarea[name="prompt"]').inputValue(), 'draft survives switching');
  results.push({ name: 'lazy details and returning from pages/settings preserve history and draft', pass: true });

  await page.locator('[data-action="open-bothub"]').click();
  await page.waitForFunction(() => document.querySelector('.app-shell')?.dataset.activePage === 'bothub');
  assert.equal(await page.locator('.rail-bothub').evaluate((el) => el.classList.contains('active')), true);
  assert.equal(await page.locator('.composer-wrap').isVisible(), false);
  await choose(page, 'a');
  await page.waitForFunction(() => document.querySelector('.app-shell')?.dataset.activePage === 'workbench');
  assert.equal(await page.locator('.rail-bothub').evaluate((el) => el.classList.contains('active')), false);
  assert.equal(await page.locator('.rail-bothub').getAttribute('aria-current'), null);
  assert.equal(await page.locator('.topbar').isVisible(), true);
  assert.equal(await page.locator('.run-strip').isVisible(), true);
  assert.equal(await page.locator('.composer-wrap').isVisible(), true);
  assert.equal(await page.locator('textarea[name="prompt"]').isVisible(), true);
  assert.equal(await page.locator('textarea[name="prompt"]').isEnabled(), true);
  assert.equal(await page.evaluate(() => localStorage.getItem('hmcodex.activePage')), 'workbench');
  await page.locator('[data-action="open-bothub"]').click();
  await page.waitForFunction(() => document.querySelector('.app-shell')?.dataset.activePage === 'bothub');
  await choose(page, 'b');
  await page.waitForFunction(() => document.querySelector('.app-shell')?.dataset.activePage === 'workbench');
  assert.equal(await page.locator('.composer-wrap').isVisible(), true);
  assert.equal(await page.locator('textarea[name="prompt"]').isEnabled(), true);
  assert.equal(await page.evaluate(() => localStorage.getItem('hmcodex.activePage')), 'workbench');
  const healed = await openFixture({ savedThread: 'a', savedPage: 'workbench', staleActivePage: 'bothub' });
  await healed.waitForSelector('[data-history-items] .timeline-item');
  assert.equal(await healed.locator('.app-shell').getAttribute('data-active-page'), 'workbench');
  assert.equal(await healed.evaluate(() => localStorage.getItem('hmcodex.activePage')), 'workbench');
  assert.equal(await healed.locator('.rail-bothub').evaluate((el) => el.classList.contains('active')), false);
  assert.equal(await healed.locator('.composer-wrap').isVisible(), true);
  assert.equal(await healed.locator('textarea[name="prompt"]').isVisible(), true);
  assert.equal(await healed.locator('textarea[name="prompt"]').isEnabled(), true);
  await healed.close();
  results.push({ name: 'returning from bothub to saved history restores composer chrome and heals stale activePage', pass: true });

  for (const id of ['c', 'b', 'a']) {
    await choose(page, id);
    await page.waitForFunction(() => document.querySelectorAll('[data-history-items] .timeline-item').length === 600);
  }
  await identity(page);
  const traceStart = await page.evaluate(() => performance.now());
  const historyCallsBeforeCachedSwitches = await page.evaluate(() => window.__historyTest.calls.filter((c) => c.command === 'list_thread_events').length);
  for (const id of ['b', 'c', 'a', 'b', 'c', 'a']) await choose(page, id);
  const historyCallsAfterCachedSwitches = await page.evaluate(() => window.__historyTest.calls.filter((c) => c.command === 'list_thread_events').length);
  assert.equal(historyCallsAfterCachedSwitches, historyCallsBeforeCachedSwitches,
    'returning to an unchanged task should reuse its recent history page');
  await assertIdentity(page);
  await page.screenshot({ path: resolve(output, 'desktop.png'), fullPage: true });
  const tasks = await page.evaluate((start) => window.__historyTest.longTasks.filter((task) => task.start >= start), traceStart);
  results.push({ name: 'six repeated 100-event switches', pass: true, longTasks: tasks });

  await page.evaluate(() => window.__historyTest.defer.add('fresh'));
  await page.locator('[data-action="select-thread"][data-thread-id="fresh"]').click();
  await page.waitForFunction(() => window.__historyTest.waits.has('events:fresh'));
  await page.locator('[data-action="new-task"]').click();
  const freshPicker = page.locator('.project-picker-card');
  if (await freshPicker.count()) await freshPicker.locator('.project-picker-none').click();
  await page.evaluate(() => { window.__historyTest.defer.delete('fresh'); window.__historyTest.release('events:fresh'); });
  assert.equal(await page.locator('[data-history-items]').count(), 0);
  assert.equal(await page.locator('textarea[name="prompt"]').isEnabled(), true);
  results.push({ name: 'new task invalidates pending history request', pass: true });

  const early = await openFixture({ delaySummary: true });
  await early.waitForFunction(() => window.__historyTest.waits.has('summary'));
  await early.locator('[data-action="new-task"]').click();
  const earlyPicker = early.locator('.project-picker-card');
  if (await earlyPicker.count()) await earlyPicker.locator('.project-picker-none').click();
  await early.evaluate(() => window.__historyTest.release('summary'));
  await early.waitForSelector('[data-action="select-thread"][data-thread-id="a"]');
  assert.equal(await early.locator('[data-history-items]').count(), 0);
  assert.ok(await early.evaluate(() => window.__historyTest.calls.filter((c) => c.command === 'list_thread_events').length <= 1));
  results.push({ name: 'startup restoration does not override early user navigation', pass: true });

  const mobile = await openFixture({ viewport: { width: 390, height: 844 } });
  await mobile.waitForSelector('[data-history-items] .timeline-item');
  await mobile.screenshot({ path: resolve(output, 'mobile.png'), fullPage: true });
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  results.push({ name: 'mobile layout has no page overflow', pass: true });

  const crowded = await openFixture({ threadCount: 80, viewport: { width: 1200, height: 745 } });
  await crowded.waitForSelector('[data-history-items] .timeline-item');
  assert.equal(await crowded.locator('[data-action="select-thread"]').count(), 80);
  const scrollState = () => crowded.evaluate(() => {
    const list = document.querySelector('[data-region="thread-list"]');
    const rail = document.querySelector('.navigation-rail');
    const brand = document.querySelector('.brand-row').getBoundingClientRect();
    return { top: list.scrollTop, max: list.scrollHeight - list.clientHeight,
      railTop: rail.scrollTop, brandTop: brand.top, pageWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth, height: list.clientHeight };
  });
  const initialScroll = await scrollState();
  assert.ok(initialScroll.max > 0 && initialScroll.height > 100, JSON.stringify(initialScroll));
  const list = crowded.locator('[data-region="thread-list"]');
  await list.hover();
  await crowded.mouse.wheel(0, 700);
  await crowded.waitForFunction(() => document.querySelector('[data-region="thread-list"]').scrollTop > 0);
  const wheeled = await scrollState();
  assert.equal(wheeled.brandTop, initialScroll.brandTop);
  assert.equal(wheeled.railTop, initialScroll.railTop);
  await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const bottom = await scrollState();
  assert.ok(Math.abs(bottom.top - bottom.max) <= 1);
  const last = list.locator('[data-action="select-thread"]').last();
  const lastBox = await last.boundingBox(), listBox = await list.boundingBox();
  assert.ok(lastBox && listBox && lastBox.y >= listBox.y && lastBox.y + lastBox.height <= listBox.y + listBox.height + 1);
  const switchId = await list.evaluate(element => [...element.querySelectorAll('[data-action="select-thread"]')]
    .reverse().find(row => row.dataset.threadId !== 'a').dataset.threadId);
  await choose(crowded, switchId);
  const switched = await scrollState();
  assert.ok(Math.abs(switched.top - bottom.top) <= 1, `switching tasks reset sidebar: ${JSON.stringify({ bottom, switched })}`);
  await crowded.screenshot({ path: resolve(output, 'sidebar-80-threads-bottom.png') });
  await crowded.evaluate(() => window.__historyTest.release('health'));
  await crowded.waitForFunction(() => window.__historyTest.waits.has('recovery'));
  await crowded.evaluate(() => window.__historyTest.release('recovery'));
  if (!(await crowded.locator('.app-shell').getAttribute('class')).includes('context-open')) {
    await crowded.locator('.context-toggle[data-action="toggle-context"]').click();
  }
  assert.equal(await crowded.locator('.task-value-section').innerText().then(text => text.includes('NaN')), false);
  await crowded.locator('.task-value-section [data-disclosure-id="task:options"] > summary').click();
  await crowded.waitForFunction(() => document.querySelector('.task-value-section')?.textContent.includes('token 未报告'));
  assert.match(await crowded.locator('.task-value-section').innerText(), /token 未报告/u);
  const clippedActions = await crowded.locator('.task-value-section').evaluate(element => {
    const box = element.getBoundingClientRect();
    return [...element.querySelectorAll('button')].filter(button => button.getClientRects().length).filter(button => {
      const item = button.getBoundingClientRect();
      return item.left < box.left - 1 || item.right > box.right + 1;
    }).map(button => button.dataset.action);
  });
  assert.deepEqual(clippedActions, [], 'all task actions must fit the panel');
  await crowded.setViewportSize({ width: 1200, height: 480 });
  await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const shorter = await scrollState();
  assert.ok(shorter.height > 60 && Math.abs(shorter.top - shorter.max) <= 1);
  assert.equal(shorter.pageWidth <= shorter.viewportWidth, true);
  await crowded.screenshot({ path: resolve(output, 'sidebar-80-threads-short-window.png') });
  results.push({ name: '80-task sidebar wheel, final-row access, task-switch position and short-window scrolling', pass: true,
    evidence: { initialScroll, wheeled, bottom, switched, shorter } });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, results, output }, null, 2));
  await writeFile(resolve(output, 'results.json'), JSON.stringify({ ok: true, results, errors }, null, 2));
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
