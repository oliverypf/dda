// Isolated browser with simulated native event transport and delayed audit reads.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = resolve(process.env.DDA_UI_DIST ?? fileURLToPath(new URL('../dist/', import.meta.url)));
const output = resolve(process.env.DDA_UI_ARTIFACTS ?? fileURLToPath(new URL('../../.codex-tmp/settings-ui/', import.meta.url)));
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
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.on('pageerror', (error) => errors.push(error.message));
await page.addInitScript(() => {
  let id = 0;
  let saved = JSON.parse(localStorage.getItem('fixture-config') ?? 'null') ?? {
    schemaVersion: '1.0', provider: 'openai-chat', protocol: 'chat-completions', model: 'fixture-model',
    apiKeyEnv: 'FIXTURE_KEY', baseURL: 'https://example.test/v1',
    verifier: { criteria: ['提供证据'], repetitions: 2, maxComparisons: 32 }
  };
  window.__settingsTest = { saved: [], failSave: false, secrets: {} };
  window.__TAURI_INTERNALS__ = {
    transformCallback() { return ++id; },
    async invoke(command, args = {}) {
      if (command.startsWith('plugin:event|')) return ++id;
      if (command === 'runtime_snapshot') return { platform: 'WINDOWS', version: 'fixture', runtimeReady: true,
        readOnly: true, workspaceRead: true, commandExecution: false, networkSideEffects: false,
        releaseChannel: 'WINDOWS_PHASE1_5_CONTROLLED' };
      if (command === 'reconcile_runtime_state') return { ok: true, reconciled: 0 };
      if (command === 'default_workspace') return { rootLabel: 'Fixture', rootPath: 'C:/fixture' };
      if (command === 'list_workspace') return [];
      if (command === 'context_sidecar_status' || command === 'dream_maintenance_status'
        || command === 'start_dream_maintenance' || command === 'desktop_settings'
        || command === 'provider_model_catalog' || command === 'configured_model_ids') return undefined;
      if (command === 'access_mode') return { mode: 'REQUIRE_APPROVAL', scope: 'USER_FILESYSTEM' };
      if (command === 'runtime_dashboard') return { ok: true, summaryOnly: !args.details, threads: [],
        execution: { records: [] }, feedback: [], memories: [], dreams: [], plugins: [], pluginVersions: [],
        evolution: { proposals: [], reports: [], control: { enabled: true, changedAtMs: 0 } } };
      if (command === 'storage_capacity') return { ok: true, assessment: { level: 'OK', totalBytes: 1024 * 1024, maxBytes: 100 * 1024 * 1024, ratio: 0.01, fileCount: 2 } };
      if (command === 'model_config') return { config: saved, exists: true, configPath: 'C:/fixture/model-config.json' };
      if (command === 'provider_secret_status') return Boolean(window.__settingsTest.secrets[args.envName]);
      if (command === 'system_env_var_status') return false;
      if (command === 'save_provider_secret') {
        if (args.secret) {
          window.__settingsTest.secrets[args.envName] = true;
          return true;
        }
        delete window.__settingsTest.secrets[args.envName];
        return false;
      }
      if (command === 'save_model_config') {
        if (window.__settingsTest.failSave) throw Error('模拟保存失败');
        saved = args.config;
        localStorage.setItem('fixture-config', JSON.stringify(saved));
        window.__settingsTest.saved.push(saved);
        return { config: saved, exists: true, configPath: 'C:/fixture/model-config.json' };
      }
      throw Error(`Unexpected call ${command}`);
    }
  };
});
const open = async () => {
  await page.locator('[data-action="open-settings"]').click();
  await page.waitForSelector('[data-form="model-settings"]');
};
const section = (id) => page.locator(`[data-action="settings-section"][data-section="${id}"]`).click();
const assertFocusReturned = async (route) => {
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-action')), 'open-settings', `${route} returns focus to settings launcher`);
};
const assertFocusCycle = async () => {
  const count = await page.locator('[data-settings-dialog]').evaluate(dialog => [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)')].filter(el => el.getClientRects().length > 0).length);
  assert.ok(count > 1);
  await page.locator('.settings-back').focus();
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < count; i++) {
      await page.keyboard.press(key);
      const focused = await page.evaluate(() => ({ inDialog: Boolean(document.activeElement?.closest('[data-settings-dialog]')), tag: document.activeElement?.tagName, action: document.activeElement?.getAttribute('data-action'), name: document.activeElement?.getAttribute('name') }));
      assert.equal(focused.inDialog, true, `${key} stays in dialog (${i + 1}/${count}: ${JSON.stringify(focused)})`);
    }
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('settings-back')), true, `${key} wraps exactly once`);
  }
};
const save = async () => {
  await page.locator('[data-form="model-settings"] .send-button').click();
  await page.waitForSelector('.settings-message-success');
};
try {
  await mkdir(output, { recursive: true });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => document.querySelector('.connection-status')?.classList.contains('status-ready'));
  await open();
  const requiredSections = ['model', 'routing', 'jev', 'personalization', 'storage', 'archive'];
  for (const sectionId of requiredSections) {
    await section(sectionId);
    assert.equal(await page.locator(`[data-settings-panel="${sectionId}"]`).first().isVisible(), true, `${sectionId} settings panel is reachable`);
    if (['routing', 'storage'].includes(sectionId)) {
      assert.ok(await page.locator(`[data-settings-panel="${sectionId}"] .settings-field-readonly`).count() > 0, `${sectionId} settings panel exposes a read-only status`);
      assert.equal(await page.locator('.settings-save-area').isVisible(), false, `${sectionId} hides model save actions`);
    }
  }
  await section('model');
  await assertFocusCycle();
  // Open add provider card, test catalog preset add & custom API add.
  await page.locator('[data-action="open-add-provider"]').click();
  await page.waitForSelector('[data-add-provider-card]');
  assert.equal(await page.locator('[name="model"]').count(), 0, 'opening add card collapses row editor');
  await page.locator('[data-role="add-catalog-preset"]').selectOption('deepseek');
  await page.locator('[data-role="add-catalog-api-key"]').fill('sk-test-deepseek-123');
  await page.locator('[data-role="add-set-default"]').first().check();
  await page.locator('[data-action="confirm-add-provider"]').click();
  await page.waitForFunction(() => (window.__settingsTest.saved.at(-1)?.providers?.length ?? 0) === 2);
  let afterCatalog = await page.evaluate(() => ({
    saved: window.__settingsTest.saved.at(-1),
    secret: window.__settingsTest.secrets.DEEPSEEK_API_KEY
  }));
  assert.equal(afterCatalog.saved.activeProviderId, 'deepseek');
  assert.equal(afterCatalog.secret, true);
  assert.equal(await page.locator('[data-provider-card="deepseek"] .dsh-credential-dot.is-configured').count(), 1);

  await page.locator('[data-action="open-add-provider"]').click();
  await page.locator('[data-action="set-add-provider-mode"][data-mode="custom"]').click();
  await page.locator('[data-role="add-custom-name"]').fill('Acme Relay');
  await page.locator('[data-role="add-custom-base-url"]').fill('https://relay.example.test/v1');
  await page.locator('[data-role="add-custom-protocol"]').selectOption('chat-completions');
  await page.locator('[data-role="add-custom-model"]').fill('custom-coder');
  await page.locator('[data-role="add-custom-api-key"]').fill('sk-test-acme-456');
  await page.locator('[data-action="confirm-add-provider"]').click();
  await page.waitForFunction(() => (window.__settingsTest.saved.at(-1)?.providers?.length ?? 0) === 3);
  let afterCustom = await page.evaluate(() => ({
    saved: window.__settingsTest.saved.at(-1),
    secret: window.__settingsTest.secrets.ACME_RELAY_API_KEY
  }));
  assert.ok(afterCustom.saved.providers.some((p) => p.id === 'acme-relay' && p.model === 'custom-coder'));
  assert.equal(afterCustom.secret, true);
  assert.equal(await page.locator('[data-provider-card="acme-relay"] .dsh-provider-tag', { hasText: '自定义' }).count(), 1);
  assert.equal(await page.locator('[data-provider-card="acme-relay"] .dsh-credential-dot.is-configured').count(), 1);

  // Vision model is configured globally and never nested inside provider cards.
  assert.equal(await page.locator('[data-provider-card] [name="visionModel"]').count(), 0, 'vision model input must not live inside provider cards');
  assert.equal(await page.locator('#settings-panel-vision [name="visionModel"]').count(), 1, 'vision model input lives in global vision panel');
  await page.locator('#settings-panel-vision [name="visionModel"]').fill('acme-relay::gpt-4o');
  await save();
  let savedWithVision = await page.evaluate(() => window.__settingsTest.saved.at(-1));
  assert.equal(savedWithVision.visionModel, 'acme-relay::gpt-4o');
  assert.ok(savedWithVision.providers.every((p) => p.visionModel === undefined), 'providers must not store per-provider visionModel');

  // Switch default back to fixture provider and verify global visionModel stays intact.
  const firstProviderId = afterCustom.saved.providers[0].id;
  await page.locator(`[data-provider-card="${firstProviderId}"] [data-action="set-default-provider"]`).click();
  await page.waitForFunction((id) => window.__settingsTest.saved.at(-1)?.activeProviderId === id, firstProviderId);
  let afterSwitchDefault = await page.evaluate(() => window.__settingsTest.saved.at(-1));
  assert.equal(afterSwitchDefault.visionModel, 'acme-relay::gpt-4o', 'switching default provider must keep global visionModel');
  assert.ok(afterSwitchDefault.providers.every((p) => p.visionModel === undefined));
  assert.equal(await page.locator('#settings-panel-vision [name="visionModel"]').inputValue(), 'acme-relay::gpt-4o');
  await page.locator(`[data-provider-card="${firstProviderId}"] [data-action="select-settings-provider"]`).click();
  await page.waitForSelector('[name="model"]');
  await page.locator('[data-action="select-settings-provider"][data-provider-id="' + firstProviderId + '"]').click();
  assert.equal(await page.locator('[name="model"]').count(), 0, 'clicking 收起 collapses editor');
  await page.locator(`[data-provider-card="${firstProviderId}"] [data-action="select-settings-provider"]`).click();
  await page.waitForSelector('[name="model"]');
  await assertFocusCycle();

  let reachedModel = false;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    reachedModel = await page.evaluate(() => document.activeElement?.getAttribute('name') === 'model');
    if (reachedModel) break;
  }
  assert.ok(reachedModel, 'model field reachable by Tab');
  const focus = await page.locator('[name="model"]').evaluate(el => ({ visible: el.matches(':focus-visible'), outline: getComputedStyle(el).outlineStyle, width: getComputedStyle(el).outlineWidth }));
  assert.equal(focus.visible, true);
  assert.equal(focus.outline, 'solid', 'keyboard focus must retain an outline');
  assert.ok(parseFloat(focus.width) >= 2);
  const sidebar = await page.locator('.settings-sidebar').boundingBox();
  const content = await page.locator('.settings-main').boundingBox();
  assert.ok(sidebar.x + sidebar.width <= content.x + 1, 'sidebar is left of settings content');
  assert.equal(await page.locator('#settings-panel-model').isVisible(), true);
  await page.locator('[name="model"]').fill('draft-model');
  await section('personalization');
  const instructions = '每次回复都使用中文。\n先给结论，再解释原因。\n代码和命令保留原文。';
  await page.locator('[name="customInstructions"]').fill(instructions);
  await page.screenshot({ path: resolve(output, 'personalization-desktop.png') });
  await save();
  const saved = await page.evaluate(() => window.__settingsTest.saved.at(-1));
  assert.equal(saved.customInstructions, instructions);
  assert.equal(saved.model, 'draft-model');
  assert.equal(saved.decision?.enabled, false);
  assert.equal(saved.decision?.enforce, false);
  assert.deepEqual(saved.verifier, { criteria: ['提供证据'], repetitions: 2, maxComparisons: 32 });
  await page.locator('.settings-back').click();
  await assertFocusReturned('Back button');
  await page.reload();
  await open();
  await section('personalization');
  assert.equal(await page.locator('[name="customInstructions"]').inputValue(), instructions);
  // Search filters actual panels while preserving unsaved fields.
  await page.locator('.settings-search').fill('中文');
  assert.equal(await page.locator('[data-settings-panel="personalization"]').isVisible(), true);
  assert.equal(await page.locator('#settings-panel-model').isVisible(), false);
  await page.locator('.settings-search').fill('不存在的设置');
  assert.equal(await page.locator('[data-settings-empty]').isVisible(), true);
  await section('model');
  await page.screenshot({ path: resolve(output, 'model-desktop.png') });
  assert.equal(await page.locator('.settings-search').inputValue(), '');
  // Invalid hidden fields route back to the relevant panel for correction.
  await page.locator('[name="model"]').fill('');
  await section('personalization');
  await page.locator('[data-form="model-settings"] .send-button').click();
  assert.equal(await page.locator('#settings-panel-model').isVisible(), true);
  await page.locator('[name="model"]').fill('restored-model');
  await section('personalization');
  assert.equal(await page.locator('[name="customInstructions"]').inputValue(), instructions);
  await page.locator('[name="customInstructions"]').fill('');
  await save();
  assert.equal(await page.evaluate(() => window.__settingsTest.saved.at(-1).customInstructions), undefined);
  await page.locator('.settings-back').click();
  await open();
  assert.equal(await page.locator('[name="customInstructions"]').inputValue(), '');
  // Failed writes keep all unsaved edits and support retry.
  await page.locator('[name="customInstructions"]').fill(instructions);
  await page.evaluate(() => { window.__settingsTest.failSave = true; });
  await page.locator('[data-form="model-settings"] .send-button').click();
  await page.waitForSelector('.settings-save-area .settings-message-error');
  assert.equal(await page.locator('[name="customInstructions"]').inputValue(), instructions);
  await page.evaluate(() => { window.__settingsTest.failSave = false; });
  await save();
  await page.setViewportSize({ width: 390, height: 844 });
  await section('personalization');
  assert.equal(await page.locator('[data-settings-panel="personalization"]').isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const textarea = await page.locator('[name="customInstructions"]').boundingBox();
  assert.ok(textarea.x >= 0 && textarea.x + textarea.width <= 390);
  await page.screenshot({ path: resolve(output, 'personalization-mobile.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: resolve(output, 'personalization-dark.png') });
  await page.locator('[name="customInstructions"]').press('Escape');
  assert.equal(await page.locator('[data-settings-dialog]').count(), 0);
  assert.equal(await page.locator('.app-shell').evaluate((shell) => shell.inert), false);
  await assertFocusReturned('Escape');
  for (const selector of ['[aria-label="关闭设置"]', '[data-form="model-settings"] [data-action="close-settings"]']) {
    await open();
    await assertFocusCycle();
    await page.locator(selector).click();
    await assertFocusReturned(selector);
  }
  assert.deepEqual(errors, []);
  console.log('PASS settings keyboard focus cycling and close restoration, layout, section drafts, search, Chinese instructions, reload, clear, validation, retry, mobile and dark mode');
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
