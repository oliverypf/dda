// Isolated browser with simulated native event transport and delayed audit reads.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const output = process.env.DDA_UI_OUTPUT ?? fileURLToPath(new URL('../../.codex-tmp/execution-ui/', import.meta.url));
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const path = resolve(root, pathname === '/' ? 'index.html' : pathname.slice(1));
    assert.ok(path.startsWith(root.endsWith(sep) ? root : root + sep));
    res.setHeader('Content-Type', ({ '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' })[extname(path)] ?? 'application/octet-stream');
    res.end(await readFile(path));
  } catch { res.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ headless: true, channel: process.env.DDA_BROWSER_CHANNEL });
const errors = [];
const results = [];
async function fixture(viewport = { width: 1440, height: 960 }, { controlled = false } = {}) {
  const page = await browser.newPage({ viewport });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(({ controlled }) => {
    const callbacks = new Map(), listeners = new Map(), calls = [], auditWaiters = [];
    let callbackId = 0, sequence = 0, finish, runId, clientSessionId;
    const state = window.__executionTest = {
      calls, auditWaiters, expected: '', rootWrites: 0, navWrites: 0, longTasks: [],
      emit(kind, payload = {}, overrides = {}) {
        const event = { type: 'runtime_event', schemaVersion: '1.0', runId, clientSessionId,
          sequence: ++sequence, emittedAtMs: Date.now(), kind, payload, ...overrides };
        for (const id of listeners.get('runtime-event') ?? []) callbacks.get(id)({ payload: event });
      },
      delta(text) { state.expected += text; state.emit('model.text_delta', { text }); },
      complete(text = state.expected, verification = { status: 'PASS', summary: 'Fixture checks passed', checks: [] }) {
        state.emit('run.completed');
        finish({ ok: true, runId, text, threadId: 'thread-fixture',
          thread: { id: 'thread-fixture', title: 'Fixture', turnCount: 1, state: 'COMPLETED', createdAtMs: 1, updatedAtMs: Date.now(), cwd: '/fixture' },
          workspace: { entryCount: 0 }, executionMode: 'CONTROLLED', ...(verification === null ? {} : { verification }) });
      },
      rejectBeforeStart() { finish({ ok: false, error: 'Fixture transport failed before acknowledgement', plugins: [] }); },
      fail(checks) { state.emit('run.failed', { message: 'Verifier rejected task', checks }); finish({ ok: false, runId, error: 'Verifier rejected task', plugins: [] }); },
      releaseAudit() { for (const done of auditWaiters.splice(0)) done(); }
    };
    new PerformanceObserver((list) => state.longTasks.push(...list.getEntries().map((e) => ({ start: e.startTime, duration: e.duration })))).observe({ type: 'longtask', buffered: true });
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    Object.defineProperty(Element.prototype, 'innerHTML', { configurable: true,
      get() { return descriptor.get.call(this); }, set(value) { if (this.id === 'app') state.rootWrites++; descriptor.set.call(this, value); } });
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key === 'hmcodex.nav') state.navWrites++; return setItem.call(this, key, value); };
    window.__TAURI_INTERNALS__ = {
      transformCallback(fn) { callbacks.set(++callbackId, fn); return callbackId; },
      async invoke(command, args = {}) {
        calls.push({ command, args });
        if (command === 'plugin:event|listen') {
          listeners.set(args.event, [...(listeners.get(args.event) ?? []), args.handler]);
          return args.handler;
        }
        if (command.startsWith('plugin:event|')) return;
        if (command === 'runtime_snapshot') return { platform: 'WINDOWS', version: 'test', runtimeReady: true, readOnly: false, workspaceRead: true, commandExecution: controlled, networkSideEffects: false, releaseChannel: 'WINDOWS_PHASE1_5_CONTROLLED' };
        if (command === 'reconcile_runtime_state') return { ok: true, reconciled: 0 };
        if (command === 'default_workspace') return { rootLabel: 'Fixture', rootPath: '/fixture' };
        if (command === 'set_workspace') return { rootLabel: 'Fixture', rootPath: args.path ?? '/fixture' };
        if (command === 'list_workspace') return [];
        if (command === 'context_sidecar_status' || command === 'dream_maintenance_status') return undefined;
        if (command === 'runtime_dashboard') {
          if (args.details && finish) await new Promise((done) => auditWaiters.push(done));
          return { ok: true, summaryOnly: !args.details, threads: [],
            modelUsage: finish ? { status: 'REPORTED', calls: 2, cacheReportedCalls: 2,
              cacheEligibleInputTokens: 100, cachedInputTokens: 0, cacheHitRate: 0, cacheCoverage: 1 }
              : { status: 'UNKNOWN', calls: 1, cacheReportedCalls: 0, cacheHitRate: null, cacheCoverage: 0 }, execution: { records: [] }, feedback: [], memories: [], dreams: [], plugins: [], pluginVersions: [], evolution: { proposals: [], reports: [], control: { enabled: true, changedAtMs: 0 } } };
        }
        if (['list_execution_state', 'list_memories', 'list_dream_runs', 'list_plugin_governance', 'list_evolution'].includes(command)) {
          await new Promise((done) => auditWaiters.push(done));
          return {};
        }
        if (command === 'model_config') return { config: { schemaVersion: '1.0', provider: 'openai-chat', protocol: 'chat-completions', model: 'fixture', apiKeyEnv: 'FIXTURE_KEY' } };
        if (command === 'run_model_task') {
          sequence = 0; state.expected = ''; runId = `fixture-${calls.length}`;
          clientSessionId = args.clientSessionId;
          return new Promise((done) => {
            finish = done;
            if (state.deferStart) return;
            state.emit('run.started');
            state.emit('RoleContextAllocated', { role: 'executor', contextId: 'executor-fixture' });
          });
        }
        if (command === 'cancel_model_task') {
          finish({ ok: false, error: 'cancelled', runId });
          await new Promise((done) => setTimeout(done, 100));
          return { cancelled: true };
        }
        if (command === 'resolve_runtime_approval') return;
        throw Error(`Unexpected invoke: ${command}`);
      }
    };
  }, { controlled });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => document.querySelector('.connection-status')?.classList.contains('status-ready'));
  return page;
}
async function submit(page) {
  await page.locator('textarea[name="prompt"]').fill('Execution responsiveness fixture');
  await page.locator('.send-button').click();
  await page.waitForFunction(() => window.__executionTest.calls.some((c) => c.command === 'run_model_task'));
  await page.waitForSelector('.composer-stop');
}
async function mark(page) {
  await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const state = window.__executionTest;
    state.refs = ['.app-shell', '.composer', '.transcript', '.context-panel', '.composer-stop'].map((selector) => [selector, document.querySelector(selector)]);
    state.rootWrites = 0; state.navWrites = 0; state.started = performance.now();
    state.staticMutations = 0;
    state.staticObserver?.disconnect();
    state.staticObserver = new MutationObserver(records => { state.staticMutations += records.length; });
    for (const selector of ['.version-label', '.composer-note', '[data-region="thread-list"]']) {
      const element = document.querySelector(selector);
      if (element) state.staticObserver.observe(element, { subtree: true, childList: true, characterData: true });
    }
  });
}
async function identity(page) {
  return page.evaluate(() => ({ rootWrites: window.__executionTest.rootWrites,
    replaced: window.__executionTest.refs.filter(([selector, ref]) => document.querySelector(selector) !== ref).map(([selector]) => selector) }));
}
async function testExecution() {
  await mkdir(output, { recursive: true });
  const page = await fixture();
  await page.waitForFunction(() => document.querySelector('[data-model-cache="composer"]')?.textContent.includes('缓存命中率 未知'));
  assert.ok(!(await page.locator('[data-model-cache="composer"]').innerText()).includes('0.0%'));
  await submit(page);
  assert.equal(await page.locator('.subagent-panel').count(), 0, 'sub-agent panel is removed');
  if (process.argv.includes('--startup')) {
    assert.deepEqual(errors, []);
    console.log('PASS: sub-agent panel stays absent on startup');
    return;
  }
  const profiler = process.env.DDA_UI_PROFILE === '1' ? await page.context().newCDPSession(page) : undefined;
  if (profiler) {
    await profiler.send('Profiler.enable');
    await profiler.send('Profiler.start');
    await profiler.send('Tracing.start', { categories: 'devtools.timeline,v8.execute', transferMode: 'ReturnAsStream' });
  }
  await mark(page);
  const burst = await page.evaluate(async () => {
    const state = window.__executionTest;
    const before = performance.now();
    for (let i = 0; i < 120; i++) state.emit('role.text_delta', { role: 'executor', contextId: 'executor-fixture', chars: i + 1 });
    const handlerMs = performance.now() - before;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return { handlerMs, rootWrites: state.rootWrites, navWrites: state.navWrites };
  });
  console.log(JSON.stringify({ roleBurst: burst }));
  assert.deepEqual(await identity(page), { rootWrites: 0, replaced: [] });
  assert.ok(burst.navWrites <= 1, 'token events must not synchronously persist navigation');
  results.push({ name: 'role burst coalesces and preserves shell', ...burst });
  await page.evaluate(() => window.__executionTest.delta('first <tag> & text\nsecond line'));
  await page.waitForFunction(() => document.querySelector('.timeline-item[data-status="STREAMING"] .timeline-body')?.textContent.trimEnd() === window.__executionTest.expected.trimEnd());
  await page.evaluate(() => {
    const row = document.querySelector('.timeline-item[data-status="STREAMING"]');
    window.__executionTest.stream = row;
    const details = row?.querySelector('details');
    if (details) details.open = true;
  });
  await page.evaluate(async () => {
    const state = window.__executionTest;
    for (let batch = 0; batch < 16; batch++) {
      for (let i = 0; i < 64; i++) {
        state.emit('role.text_delta', { role: 'executor', contextId: 'executor-fixture', chars: i + 1 });
        state.delta(`\nline ${batch}:${i} <safe> & ${'x'.repeat(100)}`);
      }
      state.emit('workspace.snapshot', { entryCount: batch });
      await new Promise((done) => setTimeout(done, 16));
    }
  });
  await page.waitForFunction(() => window.__executionTest.stream.querySelector('.timeline-body')?.textContent.trimEnd() === window.__executionTest.expected.trimEnd());
  assert.equal(await page.evaluate(() => {
    const details = window.__executionTest.stream.querySelector('details');
    return window.__executionTest.stream.isConnected && (!details || details.open);
  }), true);
  assert.deepEqual(await identity(page), { rootWrites: 0, replaced: [] });
  const tasks = await page.evaluate(() => window.__executionTest.longTasks.filter((task) => task.start >= window.__executionTest.started));
  if (profiler) {
    const profile = await profiler.send('Profiler.stop');
    await writeFile(resolve(output, 'stream.cpuprofile'), JSON.stringify(profile.profile));
    const completed = new Promise(resolve => profiler.once('Tracing.tracingComplete', resolve));
    await profiler.send('Tracing.end');
    const { stream } = await completed;
    const chunks = [];
    for (;;) {
      const part = await profiler.send('IO.read', { handle: stream });
      chunks.push(part.base64Encoded ? Buffer.from(part.data, 'base64').toString('utf8') : part.data);
      if (part.eof) break;
    }
    await profiler.send('IO.close', { handle: stream });
    await writeFile(resolve(output, 'stream-trace.json'), chunks.join(''));
    await profiler.detach();
  }
  results.push({ name: 'event replay and paint must not freeze the main thread (>=150ms)', pass: tasks.length <= 3 && tasks.every((task) => task.duration < 150), longTasks: tasks });
  assert.ok(await page.evaluate(() => window.__executionTest.navWrites <= 1));
  const staticMutations = await page.evaluate(() => window.__executionTest.staticMutations);
  results.push({ name: 'unchanged labels and saved threads receive no DOM mutations', staticMutations });
  assert.equal(staticMutations, 0, 'stream events must not rewrite unchanged labels or saved threads');
  results.push({ name: '1024 mixed role/text deltas preserve exact output and row identity', longTasks: tasks });
  const chunkSpacing = await page.evaluate(() => {
    const chunks = [...window.__executionTest.stream.querySelectorAll('.stream-text-chunk')];
    return chunks.slice(0, -1).every((chunk) => Math.abs(chunk.getBoundingClientRect().height - 8 * parseFloat(getComputedStyle(chunk).lineHeight)) < 1);
  });
  assert.equal(chunkSpacing, true, 'stream chunk boundaries must not add blank lines');

  const conversationRows = await page.locator('[data-live-human] .timeline-item').count();
  await page.evaluate(() => {
    for (let i = 0; i < 600; i++) window.__executionTest.emit('model.route_resolved', { provider: 'fixture', model: `route-${i}` });
  });
  await page.waitForTimeout(50);
  assert.equal(await page.locator('[data-execution-group]').count(), 0);
  assert.equal(await page.locator('[data-live-human] .timeline-item').count(), conversationRows);
  results.push({ name: 'route audit events stay out of the conversation' });
  await page.evaluate(() => window.__executionTest.emit('tool.call_requested', {
    id: 'tool-visible', name: 'workspace.list', operationId: 'op-visible'
  }));
  await page.waitForSelector('[data-live-human] [data-tool-name="workspace.list"]');
  assert.match(await page.locator('[data-live-human] [data-tool-name="workspace.list"] .timeline-body').innerText(), /正在工作区目录/);
  await page.evaluate(() => window.__executionTest.emit('tool.result', {
    id: 'tool-visible', name: 'workspace.list', operationId: 'op-visible', ok: true, outputChars: 24
  }));
  await page.waitForFunction(() => document.querySelector('[data-live-human] [data-tool-name="workspace.list"] .timeline-body')?.textContent.includes('已完成'));
  results.push({ name: 'tool execution is readable in the conversation timeline while running and after completion' });
  await page.evaluate(() => window.__executionTest.emit('approval.requested', { requestId: 'approval-fixture', capability: 'fixture.read', requestDigest: 'sha256:fixture' }));
  await page.waitForSelector('[data-live-region="approvals"] [data-approved="false"]');
  await page.locator('[data-live-region="approvals"] [data-approved="false"]').click();
  assert.equal(await page.locator('[data-live-region="approvals"] [data-approved="false"]').isDisabled(), true);
  await page.evaluate(() => window.__executionTest.emit('approval.resolved', { requestId: 'approval-fixture', state: 'DECLINED' }));
  await page.waitForFunction(() => document.querySelectorAll('[data-live-region="approvals"] .approval-card').length === 0);
  results.push({ name: 'approvals remain responsive during streaming' });
  // Track the same text block on screen; scrollTop may legitimately change
  // when Chromium compensates for new content inserted above the reader.
  const readingY = await page.evaluate(() => {
    const transcript = document.querySelector('.transcript');
    transcript.scrollTop = Math.max(0, transcript.scrollHeight - transcript.clientHeight - 180);
    transcript.dispatchEvent(new Event('scroll'));
    const bounds = transcript.getBoundingClientRect();
    const chunks = [...document.querySelectorAll('[data-live-human] .stream-text-chunk, [data-live-human] .timeline-body p, [data-live-human] .timeline-item')];
    const isVisible = (chunk, requireTopInside) => {
      const box = chunk.getBoundingClientRect();
      if (box.height <= 0) return false;
      return requireTopInside
        ? box.top >= bounds.top && box.top < bounds.bottom
        : box.bottom > bounds.top && box.top < bounds.bottom;
    };
    const anchor = chunks.find(chunk => isVisible(chunk, true)) || chunks.find(chunk => isVisible(chunk, false));
    if (!anchor) throw Error('No visible reading anchor');
    window.__executionTest.readingAnchor = anchor;
    return anchor.getBoundingClientRect().top;
  });
  await page.evaluate(() => window.__executionTest.emit('approval.requested', { requestId: 'approval-reading', capability: 'fixture.read', requestDigest: 'sha256:reading' }));
  const readingCard = page.locator('[data-live-region="approvals"] article[data-approval-id="approval-reading"]');
  await readingCard.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const readingAfter = await page.evaluate(() => ({ connected: window.__executionTest.readingAnchor.isConnected, top: window.__executionTest.readingAnchor.getBoundingClientRect().top }));
  assert.equal(readingAfter.connected, true);
  assert.ok(Math.abs(readingAfter.top - readingY) < 2, 'approval preserves the same visible text block');
  assert.equal(await readingCard.getAttribute('aria-live'), 'assertive');
  await page.evaluate(() => window.__executionTest.emit('approval.resolved', { requestId: 'approval-reading', state: 'DECLINED' }));
  await readingCard.waitFor({ state: 'detached' });
  results.push({ name: 'approval arrival preserves the same on-screen reading anchor' });

  await page.evaluate(() => window.__executionTest.emit('tool.call_requested', {
    id: 'tool-clarify', name: 'user.clarify', operationId: 'op-clarify'
  }));
  await page.waitForSelector('[data-live-human] [data-tool-name="user.clarify"]');
  // Let the tool.call_requested animation frame settle completely before clarification.requested arrives.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => window.__executionTest.emit('clarification.requested', {
    requestId: 'clarify-immediate',
    question: '提交范围如何界定？',
    options: [
      { optionId: 'option-1', label: '只提交源码' },
      { optionId: 'option-2', label: '先暂不提交' }
    ]
  }));
  const clarificationCard = page.locator('[data-clarification-host] .clarification-card[data-clarification-request="clarify-immediate"]');
  await clarificationCard.waitFor({ timeout: 1000 });
  assert.match(await clarificationCard.innerText(), /需要你补充后才能继续/);
  assert.match(await page.locator('.run-status').innerText(), /等待你补充说明/);
  await page.evaluate(() => window.__executionTest.emit('clarification.resolved', {
    requestId: 'clarify-immediate', state: 'ANSWERED', answerPreview: '只提交源码'
  }));
  await page.evaluate(() => window.__executionTest.emit('tool.result', {
    id: 'tool-clarify', name: 'user.clarify', operationId: 'op-clarify', ok: true, outputChars: 12
  }));
  await clarificationCard.waitFor({ state: 'detached', timeout: 1000 });
  results.push({ name: 'clarification prompt renders immediately after tool.call_requested settles' });

  await page.evaluate(async () => {
    const transcript = document.querySelector('.transcript');
    if (!transcript || transcript.scrollHeight <= transcript.clientHeight) {
      throw new Error('Expected scrollable .transcript for auto-follow test');
    }
    transcript.scrollTop = transcript.scrollHeight;
    transcript.dispatchEvent(new Event('scroll'));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const wheelDownStick = await page.evaluate(() => {
    const transcript = document.querySelector('.transcript');
    transcript.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
    return window.__ddaTranscriptState();
  });
  assert.equal(wheelDownStick.stick, true, 'scrolling down at bottom must not disable transcriptStick');
  await page.evaluate(() => window.__executionTest.delta('\nscroll-follow-wheel-down-1\nscroll-follow-wheel-down-2\nscroll-follow-wheel-down-3'));
  await page.waitForFunction(() => document.querySelector('.timeline-item[data-status="STREAMING"] .timeline-body')?.textContent.includes('scroll-follow-wheel-down-3'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const distanceAfterWheelDown = await page.evaluate(() => {
    const t = document.querySelector('.transcript');
    return t.scrollHeight - t.scrollTop - t.clientHeight;
  });
  assert.ok(distanceAfterWheelDown <= 4, `expected transcript pinned after wheel-down + stream delta, got distance=${distanceAfterWheelDown}`);

  const nestedWheelStick = await page.evaluate(() => {
    const host = document.querySelector('.transcript-inner') || document.querySelector('.transcript');
    const nested = document.createElement('div');
    nested.className = 'timeline-tool-group-list';
    nested.style.cssText = 'overflow-y: auto; max-height: 60px; position: relative;';
    const spacer = document.createElement('div');
    spacer.style.cssText = 'flex: 0 0 240px; height: 240px; min-height: 240px;';
    spacer.textContent = 'nested-tool-output';
    nested.appendChild(spacer);
    host.appendChild(nested);
    nested.scrollTop = 80;
    nested.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true, cancelable: true }));
    const state = window.__ddaTranscriptState();
    nested.remove();
    return state;
  });
  assert.equal(nestedWheelStick.stick, true, `scrolling inside a nested container with remaining room must not disable outer transcriptStick: ${JSON.stringify(nestedWheelStick)}`);
  await page.evaluate(() => window.__executionTest.delta('\nscroll-follow-nested-1\nscroll-follow-nested-2'));
  await page.waitForFunction(() => document.querySelector('.timeline-item[data-status="STREAMING"] .timeline-body')?.textContent.includes('scroll-follow-nested-2'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const distanceAfterNested = await page.evaluate(() => {
    const t = document.querySelector('.transcript');
    return t.scrollHeight - t.scrollTop - t.clientHeight;
  });
  assert.ok(distanceAfterNested <= 4, `expected transcript pinned after nested wheel + stream delta, got distance=${distanceAfterNested}`);

  const keydownState = await page.evaluate(async () => {
    const transcript = document.querySelector('.transcript');
    transcript.scrollTop = transcript.scrollHeight;
    transcript.dispatchEvent(new Event('scroll'));
    transcript.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    const afterArrowDown = window.__ddaTranscriptState().stick;
    transcript.scrollTop = Math.max(0, transcript.scrollHeight - transcript.clientHeight - 120);
    transcript.dispatchEvent(new Event('scroll'));
    const afterScrollAway = window.__ddaTranscriptState().stick;
    transcript.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const afterEnd = window.__ddaTranscriptState().stick;
    return { afterArrowDown, afterScrollAway, afterEnd, distance: transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight };
  });
  assert.equal(keydownState.afterArrowDown, true, 'ArrowDown at bottom must keep transcriptStick=true');
  assert.equal(keydownState.afterScrollAway, false, 'scrolling away must set transcriptStick=false');
  assert.equal(keydownState.afterEnd, true, 'End key must re-enable transcriptStick');
  assert.ok(keydownState.distance <= 4, `End key must pin transcript to bottom, got distance=${keydownState.distance}`);

  const originalViewport = page.viewportSize() ?? { width: 1280, height: 800 };
  await page.setViewportSize({ width: originalViewport.width, height: Math.max(360, originalViewport.height - 160) });
  await page.waitForFunction(() => {
    const t = document.querySelector('.transcript');
    return t && (t.scrollHeight - t.scrollTop - t.clientHeight) <= 4;
  });
  await page.setViewportSize(originalViewport);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const trace = await page.evaluate(() => window.__ddaTranscriptTrace());
  assert.ok(Array.isArray(trace) && trace.length > 0, 'expected transcript diagnostic trace entries');
  for (const entry of trace) {
    assert.equal(typeof entry.ts, 'number');
    assert.equal(typeof entry.reason, 'string');
    assert.equal(typeof entry.stick, 'boolean');
    assert.equal(typeof entry.distanceFromBottom, 'number');
  }
  results.push({ name: 'transcript auto-follow survives wheel-down, nested wheel, keydown, resize and records trace' });
  await page.evaluate(() => {
    window.__executionTest.emit('approval.requested', { requestId: 'approval-keyboard', capability: 'shell.execute', commandPreview: 'echo keyboard', risk: 'HIGH', requestDigest: 'sha256:keyboard' });
  });
  const keyboardCard = page.locator('[data-live-region="approvals"] article[data-approval-id="approval-keyboard"]');
  await keyboardCard.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const approvalPlacement = await page.evaluate(() => {
    const transcript = document.querySelector('.transcript');
    const timeline = document.querySelector('[data-live-workbench] .timeline');
    const card = document.querySelector('[data-live-region="approvals"] article[data-approval-id="approval-keyboard"]');
    const actions = card?.querySelector('.approval-actions');
    const tBox = transcript?.getBoundingClientRect();
    const lBox = timeline?.getBoundingClientRect();
    const cBox = card?.getBoundingClientRect();
    const aBox = actions?.getBoundingClientRect();
    return {
      afterTimeline: Boolean(lBox && cBox && cBox.top >= lBox.bottom - 1),
      actionsVisible: Boolean(tBox && aBox && aBox.top >= tBox.top - 1 && aBox.bottom <= tBox.bottom + 2),
      tBox, lBox, cBox, aBox
    };
  });
  assert.equal(approvalPlacement.afterTimeline, true, `approval card must render below timeline: ${JSON.stringify(approvalPlacement)}`);
  assert.equal(approvalPlacement.actionsVisible, true, `approval card actions must stay visible at bottom of transcript without scrolling up: ${JSON.stringify(approvalPlacement)}`);
  await keyboardCard.locator('[data-approved="false"]').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-approved')), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.matches(':focus-visible')), true);
  const rejectFocus = await keyboardCard.locator('[data-approved="false"]').evaluate(el => ({ width: el.getBoundingClientRect().width, outline: getComputedStyle(el).outlineStyle }));
  const approveFocus = await keyboardCard.locator('[data-approved="true"]').evaluate(el => ({ width: el.getBoundingClientRect().width }));
  assert.ok(rejectFocus.width >= approveFocus.width - 1 && rejectFocus.outline === 'solid', 'reject has equal target size and visible keyboard focus');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-approved')), 'true');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-approved')), 'false');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__executionTest.calls.some(call => call.command === 'resolve_runtime_approval' && call.args.requestId === 'approval-keyboard' && call.args.approved === false));
  await page.evaluate(() => window.__executionTest.emit('approval.resolved', { requestId: 'approval-keyboard', state: 'DECLINED' }));
  await keyboardCard.waitFor({ state: 'detached' });
  results.push({ name: 'high-risk approval buttons have keyboard order, visible reject focus and direct Enter rejection' });

  await page.evaluate(() => window.__executionTest.emit('approval.requested', {
    requestId: 'approval-blind-write', capability: 'file.write', risk: 'HIGH', requestDigest: 'sha256:blind-write',
    reasonCodes: ['UNKNOWN_POLICY_A', 'UNKNOWN_POLICY_B', 'UNKNOWN_POLICY_C']
  }));
  const blindCards = page.locator('article[data-approval-id="approval-blind-write"]');
  await blindCards.first().waitFor();
  for (const card of await blindCards.all()) {
    assert.equal(await card.locator('[data-approved="true"]').isDisabled(), true);
    assert.equal(await card.locator('[data-approved="false"]').isEnabled(), true);
    assert.equal(await card.locator('.approval-reasons li').count(), 1);
    assert.match(await card.innerText(), /缺少文件路径或修改内容/);
  }
  await blindCards.first().locator('[data-approved="false"]').click();
  await page.waitForFunction(() => window.__executionTest.calls.some(call =>
    call.command === 'resolve_runtime_approval' && call.args.requestId === 'approval-blind-write' && call.args.approved === false));
  await page.evaluate(() => window.__executionTest.emit('approval.resolved', { requestId: 'approval-blind-write', state: 'DECLINED' }));
  results.push({ name: 'file approval without a review target or diff cannot be approved and only shows one generic reason' });

  await page.locator('textarea[name="prompt"]').focus();
  await page.evaluate(() => window.__executionTest.emit('approval.requested', {
    requestId: 'approval-outside-task', capability: 'shell.execute', risk: 'HIGH', reviewKind: 'REVIEW',
    canAllowForTask: true, command: 'echo', requestDigest: 'sha256:outside-task',
    commandPreview: JSON.stringify({ command: 'echo', args: ['hello'], cwd: '.' }, null, 2),
    reasonCodes: ['COMMAND_OUTSIDE_SESSION_LEASE']
  }));
  const outsideCard = page.locator('[data-live-region="approvals"] article[data-approval-id="approval-outside-task"]');
  await outsideCard.waitFor();
  assert.equal(await page.locator('dialog.approval-confirmation[open]').count(), 0, 'outside-lease command must not pop a blocking modal dialog');
  assert.equal(await page.evaluate(() => document.activeElement?.matches('textarea[name="prompt"]')), true, 'approval arrival must not steal composer focus');
  await outsideCard.locator('[data-allow-for-task="true"]').click();
  await page.waitForFunction(() => window.__executionTest.calls.some(call =>
    call.command === 'resolve_runtime_approval' && call.args.requestId === 'approval-outside-task'
    && call.args.approved === true && call.args.allowForTask === true));
  await page.evaluate(() => window.__executionTest.emit('approval.resolved', { requestId: 'approval-outside-task', state: 'APPROVED', taskAllowGranted: true }));
  await outsideCard.waitFor({ state: 'detached' });
  results.push({ name: 'ordinary review and outside-lease approvals never steal focus and allow one-click task approval' });

  const highRiskCalls = () => page.evaluate(() => window.__executionTest.calls.filter(call => call.command === 'resolve_runtime_approval' && call.args.requestId === 'approval-confirm').length);
  await page.evaluate(() => window.__executionTest.emit('approval.requested', {
    requestId: 'approval-confirm', capability: 'shell.execute', risk: 'HIGH', reviewKind: 'DANGER', command: 'echo', requestDigest: 'sha256:confirm',
    commandPreview: JSON.stringify({ command: 'echo', args: ['<review>'], cwd: 'desktop' }, null, 2),
    reasonCodes: ['UNKNOWN_POLICY_A', 'UNKNOWN_POLICY_B', 'DANGEROUS_INLINE_INTERPRETER']
  }));
  const confirmCard = page.locator('[data-live-region="approvals"] article[data-approval-id="approval-confirm"]');
  await confirmCard.locator('[data-approved="true"]').click();
  const confirmation = confirmCard.locator('[data-inline-approval-confirm="approval-confirm"]');
  await confirmation.waitFor();
  assert.equal(await page.locator('dialog.approval-confirmation[open]').count(), 0, 'high-risk confirmation stays inline inside the approval card');
  assert.equal(await highRiskCalls(), 0, 'opening confirmation must not authorize');
  const confirmGeometry = await confirmation.locator('button').evaluateAll(buttons => buttons.map(button => ({ y: button.getBoundingClientRect().y, height: button.getBoundingClientRect().height })));
  assert.ok(confirmGeometry.every(button => Math.abs(button.y - confirmGeometry[0].y) < 1 && Math.abs(button.height - confirmGeometry[0].height) < 1), 'desktop confirmation buttons align and have equal heights');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-confirmation')), 'back');
  assert.match(await confirmCard.locator('pre.approval-command-line').innerText(), /<review>/);
  assert.equal(await confirmCard.locator('review').count(), 0, 'command preview is rendered as text');
  assert.equal(await confirmCard.locator('.approval-reasons li').count(), 2);
  await page.keyboard.press('Enter');
  await confirmation.waitFor({ state: 'detached' });
  assert.equal(await highRiskCalls(), 0, 'repeated Enter returns without approval');
  await confirmCard.locator('[data-approved="true"]').click();
  await confirmation.waitFor();
  await page.keyboard.press('Escape');
  await confirmation.waitFor({ state: 'detached' });
  assert.equal(await highRiskCalls(), 0);
  await confirmCard.locator('[data-approved="true"]').click();
  await confirmation.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await confirmCard.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  const confirmWidths = await confirmation.locator('button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().width));
  assert.ok(Math.abs(confirmWidths[1] - confirmWidths[2]) < 1, 'reject and confirm have equal target widths on mobile');
  await page.screenshot({ path: resolve(output, 'high-risk-confirmation-mobile.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  await confirmation.locator('[data-confirmation="approve"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__executionTest.calls.some(call => call.command === 'resolve_runtime_approval' && call.args.requestId === 'approval-confirm' && call.args.approved === true));
  assert.equal(await highRiskCalls(), 1);
  await page.evaluate(() => window.__executionTest.emit('approval.resolved', { requestId: 'approval-confirm', state: 'APPROVED' }));
  await page.evaluate(() => window.__executionTest.emit('approval.requested', {
    requestId: 'approval-confirm-expire', capability: 'shell.execute', risk: 'HIGH', reviewKind: 'DANGER', requestDigest: 'sha256:expire',
    commandPreview: JSON.stringify({ command: 'echo', args: ['expires'], cwd: '.' }),
    reasonCodes: ['DANGEROUS_INLINE_INTERPRETER']
  }));
  await page.locator('[data-live-region="approvals"] [data-approval-id="approval-confirm-expire"] [data-approved="true"]').click();
  await page.locator('[data-inline-approval-confirm="approval-confirm-expire"]').waitFor();
  await page.evaluate(() => window.__executionTest.emit('approval.expired', { requestId: 'approval-confirm-expire' }));
  await page.locator('[data-inline-approval-confirm="approval-confirm-expire"]').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__executionTest.calls.filter(call => call.command === 'resolve_runtime_approval' && call.args.requestId === 'approval-confirm-expire').length), 0);
  results.push({ name: 'high-risk inline confirmation defaults to return; Enter and Escape cannot accidentally approve; explicit approval dispatches once; expiration dismisses stale confirmation' });

  const openPastApprovals = async () => {
    if (!(await page.locator('.app-shell').getAttribute('class')).includes('context-open')) {
      await page.locator('.context-toggle[data-action="toggle-context"]').click();
    }
    await page.evaluate(() => {
      for (const id of ['tools:permissions', 'permissions:past']) {
        const el = document.querySelector(`details[data-disclosure-id="${id}"]`);
        if (el && !el.open) el.querySelector('summary')?.click();
      }
    });
  };
  await openPastApprovals();
  await page.evaluate(() => window.__executionTest.emit('approval.requested', { requestId: 'approval-approved', intentId: 'intent-approved', capability: 'fixture.read', requestDigest: 'sha256:approved' }));
  await page.locator('[data-live-region="approvals"] [data-approved="true"]').click();
  await page.evaluate(() => window.__executionTest.emit('approval.resolved', { requestId: 'approval-approved', state: 'APPROVED' }));
  await page.waitForFunction(() => document.querySelectorAll('[data-live-region="approvals"] [data-approval-id="approval-approved"]').length === 0);
  const approvedCard = page.locator('[data-disclosure-id="permissions:past"] [data-approval-id="approval-approved"]').first();
  await approvedCard.filter({ hasText: '正在重新检查策略' }).waitFor();
  assert.match(await approvedCard.innerText(), /正在重新检查策略/);
  assert.equal(await approvedCard.locator('[data-action="resolve-approval"]').count(), 0);
  await page.evaluate(() => window.__executionTest.emit('lease.issued', { intentId: 'intent-approved', leaseId: 'lease-approved', expiresAt: Date.now() + 60000 }));
  await approvedCard.filter({ hasText: '已授权执行' }).waitFor();
  assert.match(await approvedCard.innerText(), /已授权执行/);
  await page.evaluate(() => window.__executionTest.emit('lease.claimed', { intentId: 'intent-approved', leaseId: 'lease-approved' }));
  await approvedCard.filter({ hasText: '执行器已领取授权' }).waitFor();
  assert.match(await approvedCard.innerText(), /执行器已领取授权/);
  await page.evaluate(() => window.__executionTest.emit('lease.consumed', { intentId: 'intent-approved', leaseId: 'lease-approved', ok: false }));
  await approvedCard.filter({ hasText: '授权已使用' }).waitFor();
  assert.match(await approvedCard.innerText(), /授权已使用.*执行器报告失败/);
  assert.doesNotMatch(await approvedCard.innerText(), /已授权执行/);
  await page.evaluate(() => {
    window.__executionTest.emit('approval.requested', { requestId: 'approval-failed', intentId: 'intent-failed', capability: 'fixture.read', requestDigest: 'sha256:failed' });
    window.__executionTest.emit('approval.resolved', { requestId: 'approval-failed', state: 'APPROVED' });
    window.__executionTest.emit('lease.failed', { intentId: 'intent-failed', errorCode: 'FIXTURE_UNKNOWN_OUTCOME' });
  });
  await page.waitForFunction(() => document.querySelectorAll('[data-live-region="approvals"] [data-approval-id="approval-failed"]').length === 0);
  const failedCard = page.locator('[data-disclosure-id="permissions:past"] [data-approval-id="approval-failed"]').first();
  await failedCard.filter({ hasText: '授权不可继续使用' }).waitFor({ timeout: 3000 });
  assert.match(await failedCard.innerText(), /授权不可继续使用.*执行结果不确定/);
  assert.equal(await failedCard.locator('[data-action="resolve-approval"]').count(), 0);
  await page.evaluate(() => window.__executionTest.emit('approval.requested', { requestId: 'approval-expired', capability: 'fixture.read', requestDigest: 'sha256:expired' }));
  await page.evaluate(() => window.__executionTest.emit('approval.expired', { requestId: 'approval-expired' }));
  await page.waitForFunction(() => document.querySelectorAll('[data-live-region="approvals"] [data-approval-id="approval-expired"]').length === 0);
  assert.equal(await page.locator('[data-action="resolve-approval"][data-approval-id="approval-expired"]').count(), 0);
  results.push({ name: 'resolved approvals hide from workbench while past list tracks lease lifecycle; expired request has no actions' });
  // The runtime may deliver expiration late: local deadlines must close the UI first.
  await page.evaluate(() => window.__executionTest.emit('approval.requested', { requestId: 'approval-timer', capability: 'fixture.read', requestDigest: 'sha256:timer', approvalExpiresAt: Date.now() + 400 }));
  await page.locator('[data-action="resolve-approval"][data-approval-id="approval-timer"]').first().waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-live-region="approvals"] [data-approval-id="approval-timer"]').length === 0);
  await page.locator('[data-disclosure-id="permissions:past"] [data-approval-id="approval-timer"]').filter({ hasText: '审批已过期' }).waitFor();
  assert.equal(await page.locator('[data-action="resolve-approval"][data-approval-id="approval-timer"]').count(), 0);
  await page.evaluate(() => window.__executionTest.emit('approval.requested', { requestId: 'approval-clock', capability: 'fixture.read', requestDigest: 'sha256:clock', approvalExpiresAt: Date.now() + 60000 }));
  await page.locator('[data-live-region="approvals"] [data-approved="true"][data-approval-id="approval-clock"]').waitFor();
  // Simulate waking with a stale button before the timeout callback gets a turn.
  await page.evaluate(() => {
    const originalNow = Date.now;
    Date.now = () => originalNow() + 120000;
    try { document.querySelector('[data-approved="true"][data-approval-id="approval-clock"]').click(); }
    finally { Date.now = originalNow; }
  });
  await page.waitForFunction(() => document.querySelectorAll('[data-live-region="approvals"] [data-approval-id="approval-clock"]').length === 0);
  await page.locator('[data-disclosure-id="permissions:past"] [data-approval-id="approval-clock"]').filter({ hasText: '审批已过期' }).waitFor();
  assert.equal(await page.evaluate(() => window.__executionTest.calls.some(c => c.command === 'resolve_runtime_approval' && ['approval-timer', 'approval-clock'].includes(c.args.requestId))), false);
  results.push({ name: 'local expiration disables both locations and rejects stale clicks before the timer fires' });
  await page.evaluate(() => { const transcript = document.querySelector('.transcript'); transcript.scrollTop = 100; transcript.dispatchEvent(new Event('scroll')); });
  const top = await page.locator('.transcript').evaluate((el) => el.scrollTop);
  await page.evaluate(() => window.__executionTest.delta('\nkeep reading position'));
  await page.waitForFunction(() => window.__executionTest.stream.querySelector('.timeline-body').textContent.trimEnd() === window.__executionTest.expected.trimEnd());
  assert.ok(Math.abs(await page.locator('.transcript').evaluate((el) => el.scrollTop) - top) < 2);
  await page.locator('[data-action="open-settings"]').click();
  await page.waitForSelector('[data-settings-dialog]');
  await mark(page);
  await page.evaluate(() => {
    window.__executionTest.delta('\nwhile settings are open');
    for (let i = 0; i < 100; i++) window.__executionTest.emit('role.text_delta', { role: 'executor', contextId: 'executor-fixture', chars: i });
  });
  await page.waitForTimeout(60);
  assert.deepEqual(await identity(page), { rootWrites: 0, replaced: [] });
  await page.locator('[data-action="close-settings"]').last().click();
  await page.waitForFunction(() => document.querySelector('.timeline-item[data-status="STREAMING"] .timeline-body')?.textContent.trimEnd() === window.__executionTest.expected.trimEnd());
  results.push({ name: 'reading position and settings survive live events' });
  await page.evaluate(() => window.__executionTest.emit('approval.requested', { requestId: 'approval-unsettled', capability: 'fixture.read', requestDigest: 'sha256:unsettled' }));
  await page.locator('[data-action="resolve-approval"][data-approval-id="approval-unsettled"]').first().waitFor();
  await page.evaluate(() => window.__executionTest.complete());
  await page.waitForFunction(() => document.querySelectorAll('[data-action="resolve-approval"][data-approval-id="approval-unsettled"]').length === 0);
  await page.waitForFunction(() => (document.querySelector('.composer-stop')?.disabled === true && document.querySelector('.send-button')?.disabled === false), undefined, { timeout: 5000 });
  await page.waitForFunction(() => window.__executionTest.auditWaiters.length > 0, undefined, { timeout: 5000 });
  assert.equal(await page.locator('.timeline-item[data-status="STREAMING"]').count(), 0);
  results.push({ name: 'completion visible while audit reads are still pending' });
  await page.evaluate(() => window.__executionTest.releaseAudit());
  if (!(await page.locator('.app-shell').getAttribute('class')).includes('context-open')) {
    await page.locator('.context-toggle[data-action="toggle-context"]').click();
  }
  await page.locator('.context-page-nav [data-action="navigate"][data-page="diagnostics"]').click();
  await page.waitForFunction(() => document.querySelector('[data-model-cache="diagnostics"]')?.textContent.includes('命中率 0.0%'));
  assert.match(await page.locator('[data-model-cache="diagnostics"]').innerText(), /覆盖率 100\.0%/);
  await page.locator('.context-page-nav [data-action="navigate"][data-page="workbench"]').click();
  results.push({ name: 'completed live task refreshes cache and displays real zero hits' });
  await page.screenshot({ path: resolve(output, 'desktop.png') });
  await page.locator('[data-action="new-task"]').click();
  // New task now opens the project chooser so the workspace boundary is
  // explicit. Continue through the current workspace when it is available.
  const chooser = page.locator('.project-picker-card');
  if (await chooser.count()) {
    await chooser.locator('.project-picker-none').click();
  }
  await page.waitForFunction(() => document.activeElement?.matches('textarea[name="prompt"]'));
  assert.equal(await page.locator('.approval-card').count(), 0, 'new task does not inherit prior approvals');
  await mark(page);
  await page.keyboard.type('typing in a new task', { delay: 30 });
  assert.equal(await page.locator('textarea[name="prompt"]').inputValue(), 'typing in a new task');
  assert.deepEqual(await identity(page), { rootWrites: 0, replaced: [] },
    'restoring expanded details must not repeatedly rebuild the new-task shell');
  results.push({ name: 'new task retains focus and accepts typing after expanding execution details' });

  const mobile = await fixture({ width: 390, height: 844 });
  await submit(mobile);
  await mobile.evaluate(() => window.__executionTest.delta('mobile output\n'.repeat(40)));
  await mobile.waitForSelector('.timeline-body');
  await mobile.locator('.composer-stop').click();
  await mobile.waitForFunction(() => (document.querySelector('.composer-stop')?.disabled === true && document.querySelector('.send-button')?.disabled === false));
  assert.equal(await mobile.locator('.stream-caret').count(), 0);
  await mobile.evaluate(() => window.__executionTest.delta('late cancelled text'));
  await mobile.waitForTimeout(50);
  assert.equal(await mobile.locator('.transcript').textContent().then((text) => text.includes('late cancelled text')), false);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mobile.screenshot({ path: resolve(output, 'mobile.png') });
  await mobile.waitForFunction(() => (document.querySelector('.composer-stop')?.disabled === true && document.querySelector('.send-button')?.disabled === false));
  results.push({ name: 'mobile cancellation responsive; late events discarded; settled reader unlocks composer' });
  const nonstream = await fixture();
  await submit(nonstream);
  if (!(await nonstream.locator('.app-shell').getAttribute('class')).includes('context-open')) {
    await nonstream.locator('.context-toggle[data-action="toggle-context"]').click();
  }
  await nonstream.locator('[data-page="workspace"]').click();
  await mark(nonstream);
  await nonstream.evaluate(() => window.__executionTest.complete('full nonstream response\n'.repeat(2000)));
  await nonstream.waitForFunction(() => (document.querySelector('.composer-stop')?.disabled === true && document.querySelector('.send-button')?.disabled === false), undefined, { timeout: 5000 });
  await nonstream.locator('.nav-list [data-page="workbench"]').click();
  await nonstream.waitForFunction(() => [...document.querySelectorAll('.timeline-body')].some((body) => body.textContent.trim() === 'full nonstream response\n'.repeat(2000).trim()));
  results.push({ name: 'nonstream response completes promptly while viewing another page' });
  const controlled = await fixture(undefined, { controlled: true });
  assert.equal(await controlled.locator('.mode-pill').count(), 0);
  assert.doesNotMatch(await controlled.locator('.version-label').innerText(), /受控模式|只读模式/);
  await submit(controlled);
  await controlled.evaluate(() => window.__executionTest.emit('approval.requested', { requestId: 'layout-approval', capability: 'file.write', path: 'example.txt', requestDigest: 'fixture' }));
  await controlled.locator('[data-live-region="approvals"] .approval-actions').waitFor();
  for (const width of [1440, 390]) {
    await controlled.setViewportSize({ width, height: 960 });
    const metrics = await controlled.locator('[data-live-region="approvals"] .approval-actions').evaluate(actions => [...actions.querySelectorAll('button')].map(button => {
      const range = document.createRange(); range.selectNodeContents(button);
      return { width: button.getBoundingClientRect().width, textHeight: range.getBoundingClientRect().height, fontSize: parseFloat(getComputedStyle(button).fontSize) };
    }));
    assert.ok(metrics[0].width >= metrics[1].width - 1, 'reject is as easy to target as approve');
    assert.ok(metrics.every(metric => metric.textHeight <= metric.fontSize * 1.6), 'approval action labels stay on one line');
    assert.equal(await controlled.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await controlled.setViewportSize({ width: 1440, height: 960 });
  const approvalCallsBeforeCancel = await controlled.evaluate(() => window.__executionTest.calls.filter(call => call.command === 'resolve_runtime_approval').length);
  await controlled.locator('[data-live-region="approvals"] .approval-card [data-action="cancel-run"]').click();
  await controlled.waitForFunction(() => (document.querySelector('.composer-stop')?.disabled === true && document.querySelector('.send-button')?.disabled === false));
  assert.equal(await controlled.locator('[data-action="resolve-approval"]').count(), 0, 'card cancellation closes all pending decisions');
  assert.equal(await controlled.evaluate(() => window.__executionTest.calls.filter(call => call.command === 'resolve_runtime_approval').length), approvalCallsBeforeCancel, 'cancellation does not approve or decline');
  assert.equal(await controlled.evaluate(() => window.__executionTest.calls.filter(call => call.command === 'cancel_model_task').length), 1);
  await controlled.waitForFunction(() => document.querySelector('.transcript')?.textContent.includes('已经执行的操作不会自动撤销'));
  assert.match(await controlled.locator('.transcript').textContent(), /已经执行的操作不会自动撤销/);
  assert.doesNotMatch(await controlled.locator('.transcript').textContent(), /只读运行没有产生外部副作用/);
  assert.doesNotMatch(await controlled.locator('.version-label').innerText(), /受控模式|只读模式/);
  results.push({ name: 'controlled mode stays on and cancellation does not promise rollback or no side effects' });
  for (const verification of [
    { status: 'FAIL', summary: 'Fixture failed', checks: [] },
    { status: 'UNKNOWN', summary: 'Fixture missing evidence', checks: [] },
    { status: 'PASS', summary: 'Rule checks passed', checks: [], semantic: { status: 'ABSTAIN', required: true, summary: 'No independent evidence' } },
    null
  ]) {
    const unverified = await fixture(undefined, { controlled: true });
    await submit(unverified);
    await unverified.evaluate(verification => window.__executionTest.complete('Preserve this output', verification), verification);
    await unverified.waitForFunction(() => (document.querySelector('.composer-stop')?.disabled === true && document.querySelector('.send-button')?.disabled === false));
    assert.match(await unverified.locator('.run-status').innerText(), /任务未完成/);
    // The failure reason is a conversation line now (no need to open the execution group).
    await unverified.locator('.transcript').getByText('未达到验收条件', { exact: true }).first().waitFor();
    assert.match(await unverified.locator('.transcript').innerText(), /未达到验收条件/);
    assert.match(await unverified.locator('.transcript').innerText(), /Preserve this output/);
    await unverified.close();
  }
  results.push({ name: 'failed, unknown, required abstention and missing verification never become successful runs' });
  const checksPage = await fixture();
  await submit(checksPage);
  await checksPage.evaluate(() => window.__executionTest.emit('workspace.snapshot', { path: '/fixture/README.md', summary: 'Evidence target' }, { eventId: 'workspace-evidence-1' }));
  await checksPage.evaluate(() => window.__executionTest.complete('Report retained', {
    status: 'UNKNOWN', summary: 'Evidence incomplete', checks: [
      { id: 'build', status: 'PASS', message: 'Compilation passed', evidence: ['event:workspace-evidence-1', 'build:sha256:fixture'] },
      { id: 'tests', status: 'FAIL', message: 'A test failed', evidence: ['test:fixture'] },
      { id: 'goal', status: 'UNKNOWN', message: 'Missing <coverage>', evidence: [] },
      { id: 'diff', status: 'SKIPPED', message: 'No diff check performed', evidence: [] }
    ]
  }));
  // 确定性验收检查 / 完成报告 panels are no longer rendered; the failed check and
  // the 未达到验收条件 reason are shown as conversation lines instead.
  await checksPage.locator('.transcript').getByText('未达到验收条件', { exact: true }).first().waitFor();
  assert.equal(await checksPage.locator('.verification-checks, [data-task-verification]').count(), 0);
  const checksTranscript = await checksPage.locator('.transcript').innerText();
  assert.match(checksTranscript, /失败 · tests/);
  assert.match(checksTranscript, /A test failed/);
  assert.doesNotMatch(checksTranscript, /通过 · build|已跳过 · diff|确定性验收检查|完成报告/);
  assert.match(await checksPage.locator('.run-status').innerText(), /任务未完成/);
  await checksPage.screenshot({ path: resolve(output, 'verification-failure-line-desktop.png') });
  await checksPage.setViewportSize({ width: 390, height: 844 });
  await checksPage.screenshot({ path: resolve(output, 'verification-failure-line-mobile.png') });
  const closeContext = checksPage.locator('.mobile-context-close');
  if (await closeContext.isVisible()) await closeContext.click();
  await checksPage.locator('[data-action="new-task"]').click();
  const mobileChooser = checksPage.locator('.project-picker-card');
  if (await mobileChooser.count()) await mobileChooser.locator('.project-picker-none').click();
  await checksPage.locator('.transcript').getByText('失败 · tests').waitFor({ state: 'detached' });
  await checksPage.close();
  results.push({ name: 'verifier report panels are hidden; failed check and 未达到验收条件 reason stay visible as timeline lines; new-task isolation' });
  const failedReport = await fixture();
  await submit(failedReport);
  await failedReport.evaluate(() => window.__executionTest.fail([
    { id: 'required-tests', status: 'FAIL', message: 'Required tests failed', evidence: ['test:failure'] },
    { id: 'uncertain', status: 'UNRECOGNIZED', message: 'Status not understood', evidence: [null, 'event:valid'] },
    null
  ]));
  await failedReport.waitForFunction(() => (document.querySelector('.composer-stop')?.disabled === true && document.querySelector('.send-button')?.disabled === false));
  assert.match(await failedReport.locator('.run-status').innerText(), /任务未完成/);
  assert.equal(await failedReport.locator('.submit-receipt').count(), 0, 'submit receipt card is not rendered');
  assert.equal(await failedReport.locator('.verification-checks, [data-task-verification]').count(), 0);
  const failedTranscript = await failedReport.locator('.transcript').innerText();
  assert.match(failedTranscript, /失败 · required-tests/);
  assert.match(failedTranscript, /Required tests failed/);
  assert.match(failedTranscript, /Verifier rejected task/);
  assert.doesNotMatch(failedTranscript, /未知状态 · uncertain/);
  await failedReport.screenshot({ path: resolve(output, 'failed-verification-report.png') });
  await failedReport.close();
  results.push({ name: 'run.failed shows the failure reason and failed check as timeline lines; malformed and non-failing checks stay hidden' });

  const unacknowledged = await fixture();
  await unacknowledged.evaluate(() => { window.__executionTest.deferStart = true; });
  await unacknowledged.locator('textarea[name="prompt"]').fill('No runtime acknowledgement');
  await unacknowledged.locator('.send-button').click();
  await unacknowledged.waitForFunction(() => window.__executionTest.calls.some(call => call.command === 'run_model_task'));
  assert.equal(await unacknowledged.locator('.submit-receipt').count(), 0, 'no receipt card while pending');
  await unacknowledged.evaluate(() => window.__executionTest.rejectBeforeStart());
  await unacknowledged.waitForFunction(() => (document.querySelector('.composer-stop')?.disabled === true && document.querySelector('.send-button')?.disabled === false));
  assert.equal(await unacknowledged.locator('.submit-receipt').count(), 0, 'no receipt card after pre-acknowledgement failure');
  const rejectError = unacknowledged.locator('.timeline-item.timeline-error[data-status="ERROR"]').filter({ hasText: 'Fixture transport failed before acknowledgement' });
  await rejectError.waitFor();
  assert.match(await rejectError.locator('.timeline-meta').innerText(), /Cordis runtime/);
  assert.doesNotMatch(await unacknowledged.locator('body').innerText(), /提交回执/);
  await unacknowledged.screenshot({ path: resolve(output, 'receipt-unconfirmed.png') });
  await unacknowledged.close();
  results.push({ name: 'submission and pre-acknowledgement failure render no submit receipt card' });
  assert.deepEqual(errors, []);
  const ok = results.every((result) => result.pass !== false);
  console.log(JSON.stringify({ ok, results }, null, 2));
  if (!ok) process.exitCode = 1;
  await writeFile(resolve(output, 'results.json'), JSON.stringify({ ok, results }, null, 2));
}
try {
  await testExecution();
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
