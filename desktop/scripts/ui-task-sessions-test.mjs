import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = fileURLToPath(new URL('..', import.meta.url));
const EVIDENCE = resolve(process.env.DDA_UI_ARTIFACTS ?? fileURLToPath(new URL('../../.codex-tmp/task-sessions-ui/', import.meta.url)));
const reservePort = () => new Promise((resolvePort, reject) => {
  const srv = createServer();
  srv.unref();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => {
    const address = srv.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    srv.close((err) => (err ? reject(err) : resolvePort(port)));
  });
});
const PORT = process.env.DDA_UI_PORT ? Number(process.env.DDA_UI_PORT) : await reservePort();
await mkdir(EVIDENCE, { recursive: true });

const shim = `import { mockIPC, mockWindows } from '/node_modules/@tauri-apps/api/mocks.js';
mockWindows('main');
window.__accept = { calls: [], deferred: new Map(), reconcileHold: [] };
const grant = { granted: true, rootPath: 'C:/fixture-a', rootLabel: 'fixture-a' };
const snapshot = { releaseChannel: 'dev', platform: 'WINDOWS', version: '9.9.9-test', readOnly: false,
  workspaceRead: true, commandExecution: true, networkSideEffects: false, runtimeReady: true,
  nodeVersion: 'v24.0.0', model: null, configLoaded: false };
const defaultIpc = {
  runtime_snapshot: () => snapshot,
  list_threads: () => [],
  default_workspace: () => grant,
  list_workspace: () => [],
  workspace_grant: () => grant,
  set_workspace: (a) => ({ granted: true, rootPath: a?.path ?? grant.rootPath, rootLabel: 'fixture-a' }),
  open_workspace: (a) => ({ ...grant, rootPath: a?.path ?? grant.rootPath }),
  access_mode: () => ({ mode: 'REQUIRE_APPROVAL', scope: 'WORKSPACE' }),
  load_desktop_settings: () => ({}),
  list_execution_state: () => [],
  runtime_dashboard: () => ({ ok: true, threads: [], execution: { records: [] }, feedback: [], memories: [], dreams: [], plugins: [], evolution: { proposals: [], reports: [], control: { enabled: false } } }),
  dream_maintenance_status: () => ({}),
  evolve_status: () => ({}),
  history_query: () => ({ items: [], hasMore: false }),
  read_thread_events: () => ({ events: [] }),
  plugin_inventory: () => [],
  model_config: () => ({ provider: 'fixture', model: 'fixture-model' }),
  show_desktop_notification: () => ({ accepted: true }),
  pending_sub_agent_count: () => 0,
  cell_maintenance_status: () => ({}),
  list_projects: () => [],
  read_clipboard_images: () => []
};
mockIPC((cmd, args) => {
  window.__accept.calls.push({ cmd, args: JSON.parse(JSON.stringify(args ?? {})) });
  if (cmd === 'run_model_task') {
    return new Promise((resolve) => window.__accept.deferred.set(args.clientSessionId ?? 'untagged', resolve));
  }
  if (cmd === 'runtime_snapshot' && window.__accept.holdHydration) {
    return new Promise((resolve) => window.__accept.hydrationHold.push(resolve));
  }
  if (cmd === 'reconcile_runtime_state' && window.__accept.holdReconcile) {
    return new Promise((resolve) => window.__accept.reconcileHold.push(resolve));
  }
  if (cmd === 'reconcile_runtime_state') return { ok: true, reconciled: 0, execution: { reconciled: 0, records: [] }, roles: { reconciled: 0, contexts: [] }, pendingApprovals: 0 };
  if (cmd === 'resolve_runtime_approval') { window.__accept.calls.at(-1).targeted = true; return {}; }
  if (cmd === 'cancel_model_task') { window.__accept.calls.at(-1).targeted = true; return { cancelled: true }; }
  if (cmd in defaultIpc) return defaultIpc[cmd](args);
  // Unknown mandatory IPC must be loud — a missing shape is a fixture bug.
  throw new Error('FIXTURE_MISSING_IPC:' + cmd);
}, { shouldMockEvents: true });
window.__emit = (event) => import('/node_modules/@tauri-apps/api/event.js').then((mod) => mod.emit('runtime-event', event));
window.__notify = (payload) => import('/node_modules/@tauri-apps/api/event.js').then((mod) => mod.emit('desktop-notification-activated', payload));
window.__settle = (sessionId, payload) => { const r = window.__accept.deferred.get(sessionId); if (r) r(payload); };
await import('/src/main.ts?acceptance=1');
`;

const ev = (runId, seq, kind, payload, sessionId) => ({
  type: 'runtime_event', schemaVersion: '1.0', runId, sequence: seq, kind,
  payload: payload ?? {}, emittedAtMs: Date.now(),
  ...(sessionId ? { clientSessionId: sessionId } : {})
});

const probe = async () => fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok).catch(() => false);
let serverProcess;
if (!(await probe())) {
  serverProcess = spawn(
    process.execPath,
    [
      join(desktopDir, 'node_modules/vite/bin/vite.js'),
      '--config',
      join(desktopDir, 'vite.config.ts'),
      '--configLoader',
      'native',
      '--port',
      String(PORT),
      '--strictPort',
      '--host',
      '127.0.0.1'
    ],
    { cwd: desktopDir, shell: false, stdio: 'inherit', windowsHide: true }
  );
  const deadline = Date.now() + 30000;
  while (!(await probe())) {
    if (Date.now() > deadline) {
      serverProcess.kill();
      throw new Error('vite start timeout');
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

const browser = await chromium.launch({ headless: true, channel: process.env.DDA_BROWSER_CHANNEL || undefined });
const results = [];
const consoleErrors = [];
const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
const calls = (page) => page.evaluate(() => window.__accept.calls);

const submit = async (page, text) => {
  await page.fill('textarea[name="prompt"]', text);
  await page.click('[data-action="send-prompt"], form [type="submit"], .composer button.primary-action');
};
const sessionCalls = async (page) => page.evaluate(() => window.__accept.calls.filter((c) => c.cmd === 'run_model_task').map((c) => c.args));
const selectSession = async (page, id) => {
  await page.locator(`.session-row[data-session-id="${id}"]`).click({ timeout: 5000 });
};
const chooseCurrentProject = async (page) => {
  await page.waitForSelector('.project-picker-card', { timeout: 8000 });
  const chosen = await page.evaluate(() => {
    const button = document.querySelector('.project-picker-last-used')
      ?? [...document.querySelectorAll('[data-action="select-new-task-project"]')].find((item) => item.dataset.projectId !== '__projectless__');
    if (!button) return false;
    button.click();
    return true;
  });
  if (!chosen) throw new Error('project picker had no saved project');
  await page.waitForFunction(() => !document.querySelector('.project-picker-backdrop'), undefined, { timeout: 8000 });
};

// ── Scenario 1: interactive sessions ───────────────────────────────────────
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => consoleErrors.push('scenario1:' + String(e)));
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('scenario1:' + m.text()); });
await page.route(`**/src/main.ts`, (route) => route.fulfill({ contentType: 'application/javascript', body: shim }));
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });

try {
  await page.waitForSelector('textarea[name="prompt"]', { timeout: 20000 });

  // Native identity must be truthful with a valid snapshot.
  await page.waitForFunction(() => document.body.innerText.includes('本地运行时'), undefined, { timeout: 10000 });
  const brandText = await page.evaluate(() => document.querySelector('.brand-row')?.innerText ?? 'BRAND_ROW_MISSING');
  check('native WINDOWS label', brandText?.includes('Windows 本地运行时'), brandText);
  check('version label present', await page.evaluate(() => document.body.innerText.includes('v9.9.9-test')));

  // A: submit + bind
  await submit(page, 'task A inspect alpha');
  await page.waitForFunction(() => window.__accept.calls.some((c) => c.cmd === 'run_model_task'), undefined, { timeout: 15000 });
  const [callA] = await sessionCalls(page);
  const sessionA = callA.clientSessionId;
  check('A clientSessionId', Boolean(sessionA), sessionA);
  check('A frozen cwd', callA.workspacePath === 'C:/fixture-a', callA.workspacePath);
  await page.evaluate((e) => window.__emit(e), ev('run-a', 1, 'run.started', {}, sessionA));
  await page.evaluate((e) => window.__emit(e), ev('run-a', 2, 'run.state_changed', { to: 'EXECUTING' }, sessionA));
  await page.evaluate((e) => window.__emit(e), ev('run-a', 3, 'model.text_delta', { text: 'A-only' }, sessionA));

  // Rogue frames BEFORE anything else: duplicate seq, unknown session,
  // wrong-run tagged to A — all must be dropped while A is healthy.
  await page.evaluate((e) => window.__emit(e), ev('run-a', 3, 'model.text_delta', { text: 'dup-seq' }, sessionA));
  await page.evaluate((e) => window.__emit(e), ev('run-ghost', 1, 'model.text_delta', { text: 'ghost' }, 'ui-unknown'));
  await page.evaluate((e) => window.__emit(e), ev('run-other', 1, 'model.text_delta', { text: 'wrong-run' }, sessionA));
  check('duplicate seq dropped', await page.evaluate(() => !document.body.innerText.includes('dup-seq')));
  check('unknown session dropped', await page.evaluate(() => !document.body.innerText.includes('ghost')));
  check('wrong-run dropped', await page.evaluate(() => !document.body.innerText.includes('wrong-run')));

  // Approval A: distinct id/digest/future expiry.
  const future = Date.now() + 300000;
  await page.evaluate((e) => window.__emit(e), ev('run-a', 4, 'approval.requested',
    { requestId: 'req-a', capability: 'shell.execute', requestDigest: 'sha256:' + 'a'.repeat(64), approvalExpiresAt: future, command: 'cmd /c alpha' }, sessionA));

  // New task always opens the project picker first. A stays on screen until a project is chosen.
  await page.click('[data-action="new-task"]');
  await page.waitForSelector('.project-picker-card', { timeout: 8000 });
  check('new-task opens the project picker before leaving the live task', await page.evaluate(() => {
    const text = document.querySelector('.transcript')?.innerText ?? '';
    return Boolean(document.querySelector('.project-picker-card')) && text.includes('A-only');
  }));
  await chooseCurrentProject(page);
  await page.waitForFunction(() => {
    const ta = document.querySelector('textarea[name="prompt"]');
    const send = document.querySelector('[data-action="send-prompt"], form [type="submit"], .composer button.primary-action');
    return ta && ta.value === '' && !ta.disabled && send && !send.disabled;
  }, undefined, { timeout: 8000 });
  check('park → empty enabled composer', true);
  check('first new-task click clears live timeline immediately', await page.evaluate(() => {
    const human = document.querySelector('[data-live-human]');
    const transcriptText = document.querySelector('.transcript')?.innerText ?? '';
    return Boolean(human) && human.children.length === 0
      && !transcriptText.includes('task A inspect alpha')
      && !transcriptText.includes('A-only');
  }));
  check('first new-task click clears right context panel immediately', await page.evaluate(() => {
    const ctx = document.querySelector('.context-panel')?.innerText ?? '';
    return !ctx.includes('task A inspect alpha');
  }));
  check('still native WINDOWS after park', await page.evaluate(() => document.body.innerText.includes('Windows 本地运行时')));
  // Sessions render inside their project group; the global switcher is gone.
  check('session row inside project group', await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.session-row')];
    return rows.length >= 1 && rows.every((r) => r.closest('[data-project-group]'));
  }));
  check('no global session switcher', await page.evaluate(() => !document.querySelector('.session-switcher') && !document.querySelector('[data-session-switcher]')));
  check('pristine draft has no row', await page.evaluate(() => document.querySelectorAll('.session-row').length === 1));

  // A second new-task click on an untouched draft must ask again and must not stack draft rows.
  await page.click('[data-action="new-task"]');
  await page.waitForSelector('.project-picker-card', { timeout: 5000 });
  check('second new-task still asks for a project', true);
  check('no draft accumulation', await page.evaluate(() => document.querySelectorAll('.session-row').length === 1));
  await page.click('[data-action="close-project-picker"]');
  await page.waitForTimeout(200);

  // Draft retention: type B draft, switch to A (draft captured into B's
  // session → non-pristine → earns its own row), back (draft restored).
  await page.fill('textarea[name="prompt"]', 'task B build beta');
  await selectSession(page, sessionA);
  await page.waitForTimeout(300);
  check('session rows stay enabled after switch', await page.evaluate(() =>
    [...document.querySelectorAll('.session-row')].every((r) => !r.disabled)));
  check('non-empty draft earns a row', await page.evaluate(() => document.querySelectorAll('.session-row').length === 2));
  check('A transcript shows A text', await page.evaluate(() => {
    const text = document.querySelector('.transcript')?.innerText ?? '';
    return text.includes('A-only') && text.includes('task A inspect alpha') && !text.includes('task B build beta');
  }));
  check('A approval still REQUESTED', await page.evaluate(() => document.body.innerText.includes('req-a') || document.body.innerText.includes('批准一次')));
  const draftSessionId = await page.evaluate((sid) =>
    [...document.querySelectorAll('.session-row')].find((r) => r.dataset.sessionId !== sid)?.dataset.sessionId ?? '', sessionA);
  await selectSession(page, draftSessionId);
  await page.waitForTimeout(300);
  check('B draft survives switch', await page.evaluate(() => document.querySelector('textarea[name="prompt"]')?.value === 'task B build beta'));
  check('B draft view does not leak A timeline', await page.evaluate(() => {
    const text = document.querySelector('.transcript')?.innerText ?? '';
    return !text.includes('A-only') && !text.includes('task A inspect alpha');
  }));

  // Submit B from the restored draft.
  await page.click('[data-action="send-prompt"], form [type="submit"], .composer button.primary-action');
  await page.waitForFunction(() => window.__accept.calls.filter((c) => c.cmd === 'run_model_task').length === 2, undefined, { timeout: 15000 });
  const [, callB] = await sessionCalls(page);
  const sessionB = callB.clientSessionId;
  check('B distinct clientSessionId', sessionB && sessionB !== sessionA, sessionB);
  check('B same frozen cwd', callB.workspacePath === 'C:/fixture-a');
  await page.evaluate((e) => window.__emit(e), ev('run-b', 1, 'run.started', {}, sessionB));
  await page.evaluate((e) => window.__emit(e), ev('run-b', 4, 'model.text_delta', { text: 'beta-2' }, sessionB));
  await page.evaluate((e) => window.__emit(e), ev('run-b', 5, 'approval.requested',
    { requestId: 'req-b', capability: 'shell.execute', requestDigest: 'sha256:' + 'b'.repeat(64), approvalExpiresAt: future, command: 'cmd /c beta',
      commandPreview: JSON.stringify({ command: 'cmd', args: ['/c', 'beta'], cwd: '.' }) }, sessionB));
  await page.waitForTimeout(250);
  check('B transcript shows only B items', await page.evaluate(() => {
    const text = document.querySelector('.transcript')?.innerText ?? '';
    const ctx = document.querySelector('.context-panel')?.innerText ?? '';
    return text.includes('task B build beta') && text.includes('beta-2')
      && !text.includes('task A inspect alpha') && !text.includes('A-only')
      && !ctx.includes('task A inspect alpha');
  }));

  // Notification for A's approval selects A session before policy.
  await page.evaluate((p) => window.__notify(p), { kind: 'APPROVAL_REQUIRED', runId: 'run-a', requestId: 'req-a' });
  await page.waitForTimeout(400);
  check('notification selects A session without B bleed', await page.evaluate(() => {
    const text = document.querySelector('.transcript')?.innerText ?? '';
    const ctx = document.querySelector('.context-panel')?.innerText ?? '';
    return text.includes('A-only') && text.includes('task A inspect alpha')
      && !text.includes('task B build beta') && !text.includes('beta-2')
      && !ctx.includes('task B build beta');
  }));
  check('notification does not open right context panel by default', await page.evaluate(() =>
    !document.querySelector('.app-shell')?.classList.contains('context-open')));

  // Switch to B, approve via UI → targeted {sessionId:B, runId:run-b, digest-b}.
  await selectSession(page, sessionB);
  await page.waitForTimeout(300);
  check('B switch isolated and rows enabled', await page.evaluate(() => {
    const text = document.querySelector('.transcript')?.innerText ?? '';
    const rowsEnabled = [...document.querySelectorAll('.session-row')].every((r) => !r.disabled);
    return rowsEnabled && text.includes('beta-2') && !text.includes('A-only') && !text.includes('task A inspect alpha');
  }));
  await page.click('[data-action="resolve-approval"][data-approved="true"]');
  await page.waitForFunction(() => window.__accept.calls.some((c) => c.cmd === 'resolve_runtime_approval'), undefined, { timeout: 8000 });
  const approvalCall = await page.evaluate(() => window.__accept.calls.find((c) => c.cmd === 'resolve_runtime_approval').args);
  check('approval targets B session', approvalCall.sessionId === sessionB, approvalCall);
  check('approval carries real run-b', approvalCall.runId === 'run-b', approvalCall);
  check('approval digest exact', approvalCall.displayedDigest === 'sha256:' + 'b'.repeat(64));

  // A remains REQUESTED — switch back and confirm its approve button exists.
  await selectSession(page, sessionA);
  await page.waitForTimeout(300);
  check('A approval still pending', await page.evaluate(() => Boolean(document.querySelector('[data-action="resolve-approval"]'))));

  // Short-lived expiring approval on A: the expiry timer flips only A's
  // request; B's pending approval must be unaffected.
  await page.evaluate((e) => window.__emit(e), ev('run-a', 5, 'approval.requested',
    { requestId: 'req-a2', capability: 'shell.execute', requestDigest: 'sha256:' + 'c'.repeat(64), approvalExpiresAt: Date.now() + 1200, command: 'cmd /c short' }, sessionA));
  await page.waitForTimeout(2500);
  check('A short approval expired locally', await page.evaluate(() => !document.body.innerText.includes('cmd /c short') || document.body.innerText.includes('已过期') || document.body.innerText.includes('EXPIRED')));

  // Cancel A → mock {cancelled:true} → UI CANCELLED; late A failure can't regress.
  await page.click('[data-action="cancel-run"]');
  await page.waitForFunction(() => window.__accept.calls.some((c) => c.cmd === 'cancel_model_task'), undefined, { timeout: 8000 });
  const cancelCall = await page.evaluate(() => window.__accept.calls.find((c) => c.cmd === 'cancel_model_task').args);
  check('cancel targets A owner', cancelCall.sessionId === sessionA, cancelCall);
  check('cancel carries real run-a', cancelCall.runId === 'run-a', cancelCall);
  await page.waitForTimeout(400);
  check('A UI shows cancelled', await page.evaluate(() => document.body.innerText.includes('取消') || document.body.innerText.includes('CANCELLED')),
    await page.evaluate(() => document.querySelector('.task-summary-state, .run-state, [data-region="conversation"]')?.innerText?.slice(0, 120)));
  await page.evaluate(({ id }) => window.__settle(id, { ok: false, error: 'cancelled', plugins: [], runId: 'run-a' }), { id: sessionA });
  await page.waitForTimeout(400);
  check('A stays cancelled after failure settle', await page.evaluate(() => document.body.innerText.includes('取消') || document.body.innerText.includes('CANCELLED')));

  // B completes while A selected → view stays; all invocations drained.
  await page.evaluate(({ id }) => window.__settle(id, { ok: false, error: 'fixture terminal', plugins: [], runId: 'run-b' }), { id: sessionB });
  await page.waitForTimeout(500);
  check('view stays on A after B settles', await page.evaluate(() => document.body.innerText.includes('A-only')));
  check('composer enabled after all drained', await page.evaluate(() => {
    const ta = document.querySelector('textarea[name="prompt"]');
    return ta && !ta.disabled;
  }));
  // Idle new-task across project change must preserve settled A's timeline & root,
  // and cross-root switching back to A must never leave session rows disabled.
  await page.click('[data-action="new-task"]');
  await page.waitForSelector('[data-action="select-new-task-project"][data-project-id="__projectless__"]', { timeout: 5000 });
  await page.click('[data-action="select-new-task-project"][data-project-id="__projectless__"]');
  await page.waitForFunction(() => !document.querySelector('.project-picker-backdrop'), undefined, { timeout: 5000 });
  check('projectless new-task clears live timeline', await page.evaluate(() => {
    const text = document.querySelector('.transcript')?.innerText ?? '';
    return !text.includes('A-only') && !text.includes('task A inspect alpha');
  }));
  await selectSession(page, sessionA);
  await page.waitForTimeout(300);
  check('settled A survives cross-project new-task and rows remain enabled', await page.evaluate(() => {
    const text = document.querySelector('.transcript')?.innerText ?? '';
    const rowsEnabled = [...document.querySelectorAll('.session-row')].every((r) => !r.disabled);
    return rowsEnabled && text.includes('A-only') && text.includes('task A inspect alpha');
  }));
  const runCalls = await page.evaluate(() => window.__accept.calls.filter((c) => c.cmd === 'run_model_task').length);
  check('no stray model calls', runCalls === 2, runCalls);

  await page.screenshot({ path: `${EVIDENCE}/sessions-desktop.png` });

  // Mobile: close the context panel first, assert no horizontal overflow.
  await page.setViewportSize({ width: 375, height: 800 });
  if (await page.locator('.app-shell.context-open').count()) {
    const mobileClose = page.locator('.mobile-context-close[data-action="toggle-context"]');
    if (await mobileClose.isVisible()) await mobileClose.click();
    else await page.locator('.context-toggle[data-action="toggle-context"]').click();
  }
  await page.waitForTimeout(400);
  check('mobile no h-overflow', await page.evaluate(() => document.documentElement.scrollWidth <= 375));
  await page.screenshot({ path: `${EVIDENCE}/sessions-mobile.png` });
} catch (error) {
  check('scenario1 harness error', false, String(error));
  await page.screenshot({ path: `${EVIDENCE}/sessions-failure.png` }).catch(() => {});
}
const allCalls = await calls(page).catch(() => []);
await page.close();

// ── Scenario 2: deferred hydration ─────────────────────────────────────────
const page2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page2.on('pageerror', (e) => consoleErrors.push('scenario2:' + String(e)));
page2.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('scenario2:' + m.text()); });
const shim2 = shim
  .replace("window.__accept = { calls: [], deferred: new Map(), reconcileHold: [] };",
    "window.__accept = { calls: [], deferred: new Map(), reconcileHold: [], hydrationHold: [], holdHydration: true };");
await page2.route(`**/src/main.ts`, (route) => route.fulfill({ contentType: 'application/javascript', body: shim2 }));
await page2.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
try {
  await page2.waitForSelector('textarea[name="prompt"]', { timeout: 20000 });
  // Submit A while hydration is held → run_model_task must NOT fire yet.
  await submit(page2, 'early task A');
  await page2.waitForTimeout(600);
  check('A launch held during hydration', await page2.evaluate(() => window.__accept.calls.every((c) => c.cmd !== 'run_model_task')));
  // Park to a new task, submit B as well — both queued.
  await page2.click('[data-action="new-task"]');
  await chooseCurrentProject(page2);
  await submit(page2, 'early task B');
  await page2.waitForTimeout(400);
  // Release the hydration gate → both launches proceed with distinct owners.
  await page2.evaluate(() => {
    window.__accept.holdHydration = false;
    window.__accept.hydrationHold.forEach((r) => r({
      releaseChannel: 'dev', platform: 'WINDOWS', version: '9.9.9-test', readOnly: false,
      workspaceRead: true, commandExecution: true, networkSideEffects: false, runtimeReady: true,
      nodeVersion: 'v24.0.0', model: null, configLoaded: false
    }));
  });
  await page2.waitForFunction(() => window.__accept.calls.filter((c) => c.cmd === 'run_model_task').length === 2, undefined, { timeout: 15000 });
  const calls2 = await page2.evaluate(() => window.__accept.calls.filter((c) => c.cmd === 'run_model_task').map((c) => c.args));
  check('deferred A/B distinct owners', calls2[0].clientSessionId !== calls2[1].clientSessionId, calls2.map((c) => c.clientSessionId));
  check('deferred A frozen cwd', calls2[0].workspacePath === 'C:/fixture-a', calls2[0].workspacePath);
  check('deferred B frozen cwd', calls2[1].workspacePath === 'C:/fixture-a', calls2[1].workspacePath);
} catch (error) {
  check('scenario2 harness error', false, String(error));
  await page2.screenshot({ path: `${EVIDENCE}/sessions-scenario2-failure.png` }).catch(() => {});
}
await page2.close();

// ── Scenario 3: clipboard image paste, session isolation & image submission ──
const page3 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page3.on('pageerror', (e) => consoleErrors.push('scenario3:' + String(e)));
page3.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('scenario3:' + m.text()); });
await page3.route(`**/src/main.ts`, (route) => route.fulfill({ contentType: 'application/javascript', body: shim }));
await page3.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
try {
  await page3.waitForSelector('textarea[name="prompt"]', { timeout: 20000 });
  await page3.focus('textarea[name="prompt"]');
  // Simulate pasting a screenshot (both items and files populated like Chromium/WebView2).
  await page3.evaluate(() => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const raw = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([raw], 'image.png', { type: 'image/png' }));
    const textarea = document.querySelector('textarea[name="prompt"]');
    textarea.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
  });
  await page3.waitForSelector('.composer-attachment-chip img', { timeout: 5000 });
  check('clipboard paste renders single image chip (no duplicate)', await page3.evaluate(() =>
    document.querySelectorAll('.composer-attachment-chip').length === 1));

  // Remove button clears chip; pasting again restores it and allows image-only send.
  await page3.click('[data-action="remove-attachment"]');
  await page3.waitForFunction(() => document.querySelectorAll('.composer-attachment-chip').length === 0, undefined, { timeout: 5000 });
  check('remove-attachment removes pasted image', true);

  await page3.evaluate(() => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const raw = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([raw], 'bug-shot.png', { type: 'image/png' }));
    const textarea = document.querySelector('textarea[name="prompt"]');
    textarea.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
  });
  await page3.waitForSelector('.composer-attachment-chip img', { timeout: 5000 });

  // Submit image-only (empty textarea) → forwards images array via run_model_task and renders image in timeline.
  await page3.click('.composer .send-button');
  await page3.waitForFunction(() => window.__accept.calls.some((c) => c.cmd === 'run_model_task'), undefined, { timeout: 10000 });
  const imgCall = await page3.evaluate(() => window.__accept.calls.find((c) => c.cmd === 'run_model_task').args);
  check('image-only submit sends images payload to run_model_task',
    Array.isArray(imgCall.images) && imgCall.images.length === 1 && imgCall.images[0].mediaType === 'image/png'
    && imgCall.images[0].dataUrl.startsWith('data:image/png;base64,'), imgCall);
  check('submitted image renders in timeline user bubble and clears composer strip', await page3.evaluate(() =>
    document.querySelectorAll('.timeline-image-item img').length === 1
    && document.querySelectorAll('.composer-attachment-chip').length === 0));

  // Stream Cursor/Codex-style thinking deltas → open while streaming, auto-collapses when tool call starts.
  const imgSessionId = imgCall.clientSessionId;
  await page3.evaluate((e) => window.__emit(e), ev('run-img', 1, 'run.started', {}, imgSessionId));
  await page3.evaluate((e) => window.__emit(e), ev('run-img', 2, 'model.reasoning_delta', {
    round: 1,
    text: '先读取 Cargo.toml 与 tauri.conf.json 确认构建配置，再定位图标与打包入口。'
  }, imgSessionId));
  await page3.waitForSelector('.timeline-thinking-item', { timeout: 5000 });
  check('thinking block streams open while active', await page3.evaluate(() => {
    const details = document.querySelector('.timeline-thinking-details');
    const body = document.querySelector('.timeline-thinking-body')?.innerText ?? '';
    return Boolean(details?.open) && body.includes('Cargo.toml');
  }));
  await page3.evaluate((e) => window.__emit(e), ev('run-img', 3, 'tool.call_requested', {
    id: 'call-1',
    name: 'workspace.read',
    path: 'desktop/src-tauri/Cargo.toml'
  }, imgSessionId));
  await page3.waitForTimeout(200);
  check('thinking block auto-collapses on tool call and can be expanded', await page3.evaluate(() => {
    const details = document.querySelector('.timeline-thinking-details');
    const label = document.querySelector('.timeline-thinking-label')?.innerText ?? '';
    return details && !details.open && label.startsWith('已思考过程');
  }));
  await page3.click('.timeline-thinking-summary');
  check('clicking thinking header expands reasoning text', await page3.evaluate(() =>
    Boolean(document.querySelector('.timeline-thinking-details')?.open)));
  await page3.screenshot({ path: `${EVIDENCE}/sessions-image-paste.png` });
} catch (error) {
  check('scenario3 harness error', false, String(error));
  await page3.screenshot({ path: `${EVIDENCE}/sessions-scenario3-failure.png` }).catch(() => {});
}
await page3.close();

// ── Scenario 4: continuing an interrupted task in-place without splitting rows ──
const page4 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page4.on('pageerror', (e) => consoleErrors.push('scenario4:' + String(e)));
page4.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('scenario4:' + m.text()); });
const shim4 = shim.replace(
  'list_threads: () => [],',
  'list_threads: () => ({ threads: window.__accept.threads ?? [] }),'
);
await page4.route(`**/src/main.ts`, (route) => route.fulfill({ contentType: 'application/javascript', body: shim4 }));
await page4.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
try {
  await page4.waitForSelector('textarea[name="prompt"]', { timeout: 20000 });
  await submit(page4, '把自动启动做成开关');
  await page4.waitForFunction(() => window.__accept.calls.some((c) => c.cmd === 'run_model_task'), undefined, { timeout: 10000 });
  const [firstCall] = await sessionCalls(page4);
  const firstSession = firstCall.clientSessionId;

  // Runtime creates thread early, then gets killed by supervisor before turn completion (turnCount: 0, resumable PLAN).
  await page4.evaluate((e) => window.__emit(e), ev('run-int-1', 1, 'run.started', {}, firstSession));
  await page4.evaluate((e) => window.__emit(e), ev('run-int-1', 2, 'thread.created', { threadId: 'thread-int-1', title: '把自动启动做成开关' }, firstSession));
  await page4.evaluate(() => {
    window.__accept.threads = [{
      id: 'thread-int-1',
      title: '把自动启动做成开关',
      cwd: 'C:/fixture-a',
      turnCount: 0,
      state: 'RUNNING',
      resumable: true,
      resumeMode: 'PLAN',
      createdAtMs: Date.now() - 5000,
      updatedAtMs: Date.now()
    }];
  });
  await page4.evaluate(({ id }) => window.__settle(id, {
    ok: false,
    error: 'Cordis runtime 心跳超时，已由监督器终止（阶段: run.state_changed:EXECUTING）',
    plugins: [],
    runId: 'run-int-1'
  }), { id: firstSession });
  await page4.waitForFunction(() => {
    const ta = document.querySelector('textarea[name="prompt"]');
    return ta && !ta.disabled;
  }, undefined, { timeout: 8000 });

  // User types 继续 in the same task composer and submits.
  await submit(page4, '继续');
  await page4.waitForFunction(() => window.__accept.calls.filter((c) => c.cmd === 'run_model_task').length === 2, undefined, { timeout: 10000 });
  const [, secondCall] = await sessionCalls(page4);
  check('continue carries original threadId after early failure', secondCall.threadId === 'thread-int-1', secondCall);
  check('continue enables resume automatically for interrupted plan checkpoint', secondCall.resume === true, secondCall);
  check('continue does not split a duplicate sidebar row named 继续', await page4.evaluate(() => {
    const itemLabels = [...document.querySelectorAll('.project-thread-item .thread-title, .project-thread-item .session-row-label')]
      .map((el) => el.textContent?.trim() ?? '');
    return itemLabels.length === 1 && itemLabels[0] === '把自动启动做成开关';
  }), await page4.evaluate(() => [...document.querySelectorAll('.project-thread-item')].map((el) => el.innerText)));
} catch (error) {
  check('scenario4 harness error', false, String(error));
  await page4.screenshot({ path: `${EVIDENCE}/sessions-scenario4-failure.png` }).catch(() => {});
}
await page4.close();

// ── Scenario 5: Codex-style consecutive tool steps stream one-by-one and collapse together ──
const page5 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page5.on('pageerror', (e) => consoleErrors.push('scenario5:' + String(e)));
page5.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('scenario5:' + m.text()); });
await page5.route(`**/src/main.ts`, (route) => route.fulfill({ contentType: 'application/javascript', body: shim }));
await page5.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
try {
  await page5.waitForSelector('textarea[name="prompt"]', { timeout: 20000 });
  await submit(page5, '写一个介绍这个项目的视频');
  await page5.waitForFunction(() => window.__accept.calls.some((c) => c.cmd === 'run_model_task'), undefined, { timeout: 10000 });
  const [toolCallSession] = await sessionCalls(page5);
  const sid = toolCallSession.clientSessionId;

  await page5.evaluate((e) => window.__emit(e), ev('run-tools', 1, 'run.started', {}, sid));
  await page5.evaluate((e) => window.__emit(e), ev('run-tools', 2, 'tool.call_requested', {
    id: 'step-1', name: 'workspace.list'
  }, sid));
  await page5.waitForSelector('.timeline-tool-step[data-tool-name="workspace.list"]', { timeout: 5000 });
  check('single tool step renders compact row without redundant group wrapper', await page5.evaluate(() =>
    document.querySelectorAll('.timeline-tool-step').length === 1
    && document.querySelectorAll('.timeline-tool-group').length === 0));

  await page5.evaluate((e) => window.__emit(e), ev('run-tools', 3, 'tool.result', {
    id: 'step-1', name: 'workspace.list', ok: true, outputChars: 2047
  }, sid));

  const restSteps = [
    { id: 'step-2', name: 'workspace.list', path: 'docs', chars: 612 },
    { id: 'step-3', name: 'workspace.read', path: 'README.md', chars: 3312 },
    { id: 'step-4', name: 'workspace.read', path: 'oh-package.json5', chars: 204 },
    { id: 'step-5', name: 'workspace.list', path: 'desktop', chars: 480 },
    { id: 'step-6', name: 'workspace.list', path: 'packages', chars: 196 },
    { id: 'step-7', name: 'workspace.read', path: 'desktop/README.md', chars: 4890 }
  ];
  let seq = 4;
  for (let i = 0; i < restSteps.length; i += 1) {
    const step = restSteps[i];
    await page5.evaluate((e) => window.__emit(e), ev('run-tools', seq++, 'tool.call_requested', {
      id: step.id, name: step.name, path: step.path
    }, sid));
    if (i < restSteps.length - 1) {
      await page5.evaluate((e) => window.__emit(e), ev('run-tools', seq++, 'tool.result', {
        id: step.id, name: step.name, path: step.path, ok: true, outputChars: step.chars
      }, sid));
    }
  }
  await page5.waitForFunction(() => document.querySelector('.timeline-tool-group')?.getAttribute('data-tool-group-count') === '7', undefined, { timeout: 5000 });
  check('consecutive tool steps stream open one-by-one while running', await page5.evaluate(() => {
    const details = document.querySelector('.timeline-tool-group-details');
    const rows = document.querySelectorAll('.timeline-tool-group .timeline-tool-row');
    const summary = document.querySelector('.timeline-tool-group-label')?.textContent ?? '';
    return Boolean(details?.open) && rows.length === 7 && summary.includes('正在读取工作区文件 desktop/README.md');
  }));
  await page5.screenshot({ path: `${EVIDENCE}/codex-tools-streaming.png` });

  // Finish the 7th tool step and start streaming the assistant reply -> auto-collapses!
  await page5.evaluate((e) => window.__emit(e), ev('run-tools', seq++, 'tool.result', {
    id: 'step-7', name: 'workspace.read', path: 'desktop/README.md', ok: true, outputChars: 4890
  }, sid));
  await page5.evaluate((e) => window.__emit(e), ev('run-tools', seq++, 'model.text_delta', {
    round: 2, text: '已读取项目结构与核心文档，下面是视频脚本与分镜方案：\n\n1. 开场：跨平台受控本地 Agent 工作台…'
  }, sid));
  await page5.waitForFunction(() => {
    const details = document.querySelector('.timeline-tool-group-details');
    return details && !details.open;
  }, undefined, { timeout: 5000 });
  check('multiple completed tool steps auto-collapse into one Codex summary bar', await page5.evaluate(() => {
    const details = document.querySelector('.timeline-tool-group-details');
    const summary = document.querySelector('.timeline-tool-group-label')?.textContent ?? '';
    return Boolean(details && !details.open)
      && summary === '已完成 7 项操作 · 查看工作区目录 ×4、读取工作区文件 ×3';
  }));
  await page5.screenshot({ path: `${EVIDENCE}/codex-tools-collapsed.png` });

  await page5.click('.timeline-tool-group-summary');
  check('clicking the collapsed tool summary expands all individual tool rows', await page5.evaluate(() =>
    Boolean(document.querySelector('.timeline-tool-group-details')?.open)
    && document.querySelectorAll('.timeline-tool-group .timeline-tool-row').length === 7));
  await page5.screenshot({ path: `${EVIDENCE}/codex-tools-expanded.png` });

  // Multi-round interleaved thinking + tools: completed rounds merge into one collapsed bar while active thinking stays open.
  await page5.evaluate((e) => window.__emit(e), ev('run-tools', seq++, 'run.completed', { outputDigest: 'done-1' }, sid));
  await page5.evaluate(({ id }) => window.__settle(id, { ok: true, plugins: [], runId: 'run-tools' }), { id: sid });
  await page5.waitForFunction(() => document.querySelector('textarea[name="prompt"]')?.disabled === false, undefined, { timeout: 5000 });
  await submit(page5, '写一个介绍dda的短剧');
  await page5.waitForFunction(() => window.__accept.calls.filter((c) => c.cmd === 'run_model_task').length === 2, undefined, { timeout: 10000 });
  const [, multiCall] = await sessionCalls(page5);
  const msid = multiCall.clientSessionId;
  let mseq = 1;
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'run.started', {}, msid));
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'model.reasoning_delta', { round: 1, text: '第一轮思考：先查看仓库结构。' }, msid));
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'tool.call_requested', { id: 'm-s1', name: 'workspace.list' }, msid));
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'tool.result', { id: 'm-s1', name: 'workspace.list', ok: true, outputChars: 512 }, msid));
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'model.reasoning_delta', { round: 2, text: '第二轮思考：再读取 README。' }, msid));
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'tool.call_requested', { id: 'm-s2', name: 'workspace.read', path: 'README.md' }, msid));
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'tool.result', { id: 'm-s2', name: 'workspace.read', path: 'README.md', ok: true, outputChars: 1024 }, msid));
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'model.reasoning_delta', { round: 3, text: '第三轮思考：准备生成短剧内容。' }, msid));
  await page5.waitForFunction(() => {
    const groups = [...document.querySelectorAll('.timeline-tool-group')];
    const latestGroup = groups[groups.length - 1];
    const activeThinking = document.querySelector('.timeline-thinking-item[data-status="STREAMING"]');
    return Boolean(latestGroup && activeThinking && latestGroup.getAttribute('data-tool-group-count') === '4');
  }, undefined, { timeout: 5000 });
  check('interleaved completed thinking and tools collapse into one bar while active thinking streams below', await page5.evaluate(() => {
    const groups = [...document.querySelectorAll('.timeline-tool-group')];
    const latestGroup = groups[groups.length - 1];
    const details = latestGroup?.querySelector('.timeline-tool-group-details');
    const summary = latestGroup?.querySelector('.timeline-tool-group-label')?.textContent ?? '';
    const activeThinkingOpen = Boolean(document.querySelector('.timeline-thinking-item[data-status="STREAMING"] .timeline-thinking-details')?.open);
    const thinkingRows = latestGroup?.querySelectorAll('.timeline-thinking-row').length ?? 0;
    const allRows = latestGroup?.querySelectorAll('.timeline-tool-row').length ?? 0;
    return Boolean(details && !details.open)
      && summary.includes('已完成 2 项操作')
      && summary.includes('思考 2 次')
      && activeThinkingOpen
      && thinkingRows === 2
      && allRows === 4;
  }));
  await page5.evaluate((e) => window.__emit(e), ev('run-multi', mseq++, 'model.text_delta', { round: 3, text: '这是关于 dda 的短剧脚本。' }, msid));
  await page5.waitForFunction(() => {
    const groups = [...document.querySelectorAll('.timeline-tool-group')];
    const latestGroup = groups[groups.length - 1];
    return latestGroup?.getAttribute('data-tool-group-count') === '5';
  }, undefined, { timeout: 5000 });
  check('final reply folds the trailing completed thinking block into the same single summary bar', await page5.evaluate(() => {
    const groups = [...document.querySelectorAll('.timeline-tool-group')];
    const latestGroup = groups[groups.length - 1];
    const details = latestGroup?.querySelector('.timeline-tool-group-details');
    const summary = latestGroup?.querySelector('.timeline-tool-group-label')?.textContent ?? '';
    return Boolean(details && !details.open)
      && summary.includes('已完成 2 项操作')
      && summary.includes('思考 3 次')
      && document.querySelectorAll('.timeline-thinking-item').length === 0
      && latestGroup.querySelectorAll('.timeline-thinking-row').length === 3;
  }));
} catch (error) {
  check('scenario5 harness error', false, String(error));
  await page5.screenshot({ path: `${EVIDENCE}/sessions-scenario5-failure.png` }).catch(() => {});
}
await page5.close();

const summary = {
  ok: results.every((r) => r.ok) && consoleErrors.length === 0,
  results, consoleErrors,
  calls: (allCalls ?? []).slice(0, 60)
};
await writeFile(`${EVIDENCE}/sessions-acceptance.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ok: summary.ok, failed: results.filter((r) => !r.ok).map((r) => r.name + ' :: ' + JSON.stringify(r.detail)), consoleErrors }, null, 2));
await browser.close();
if (serverProcess && !serverProcess.killed) serverProcess.kill();
process.exit(summary.ok ? 0 : 1);
