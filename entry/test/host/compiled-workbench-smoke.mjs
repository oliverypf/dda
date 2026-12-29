// Run after assembleHap: node entry/test/host/compiled-workbench-smoke.mjs [compiled Index.ts]
// Executes the business callbacks emitted by Hvigor. Rendering needs an ArkUI device.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { loadArkTS } from './sdk-host.mjs';

const localRequire = createRequire(import.meta.url);
const ide = process.env.DEVECO_STUDIO_HOME ?? 'C:/Program Files/Huawei/DevEco Studio';
const ts = localRequire(join(ide, 'tools/hvigor/hvigor-ohos-plugin/node_modules/typescript'));
const defaultCompiledIndex = fileURLToPath(
  new URL('../../build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/pages/Index.ts', import.meta.url)
);
const file = process.argv[2] ?? defaultCompiledIndex;
const source = readFileSync(file, 'utf8');
assert(source.includes('executeManualCommand') && source.includes('stageStoredTurn'), 'Rebuild the current HAP before running this smoke test');
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS } });
class ObservedValue {
  constructor(value) { this.value = value; }
  set(value) { this.value = value; }
  get() { return this.value; }
}
const image = { id: '833b60d8-0c57-4247-b4a7-7c0c474d56f8.png', name: '图.png', mime: 'image/png' };
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jgBUAAAAASUVORK5CYII=';
const pageModule = specifier => {
  if (specifier.includes('deviceInfo')) {
    return { default: { deviceType: 'phone', sdkApiVersion: 24 } };
  }
  if (specifier.includes('workbench-shared') || specifier.includes('workbench_shared')) {
    return loadArkTS('@dda/workbench-shared');
  }
  const name = specifier.match(/entry\/src\/main\/ets\/(.+)&$/)?.[1];
  if (['services/WorkbenchStore', 'models/CodexTypes', 'services/LocalImages',
    'services/LocalRoleOrchestrator', 'services/LocalCommandExecutor', 'services/HarnessContract',
    'services/LocalStorageMaintenance', 'services/LocalSchedules', 'services/LocalConnectors',
    'services/LocalWechat', 'services/LocalCouncils', 'services/LocalNotifications', 'services/LocalSubagents',
    'services/LocalBothub',
    'services/LocalDeliverableBuilders', 'services/LocalWorkspaceProbes',
    'services/LocalSafetyAndVerifier'].includes(name)) {
    return loadArkTS(name);
  }
  return {};
};
const Page = compileFunction(outputText + '\nreturn Index;', ['exports', 'require', 'ViewPU', 'registerNamedRoute',
  'ObservedPropertyObjectPU', 'ObservedPropertySimplePU', 'Scroller'], { filename: file })(
  {}, pageModule, class {}, () => {}, ObservedValue, ObservedValue, class { scrollEdge() {} }
);
const page = new Page(undefined, {});
// Exercise the actual compiled responsive state and back navigation, not a copy of the breakpoint logic.
assert.equal(page.capabilities.deviceType, 'phone');
assert.equal(page.capabilities.harmonyApi, 24);
for (const width of [280, 320, 360, 412, 600]) {
  page.updateViewport(width, 800);
  assert.equal(page.compactLayout, true);
  assert.equal(page.shortViewport, false);
  assert.equal(page.sheetWidth(720), width - 24);
}
page.composer = 'keep draft';
page.updateViewport(840, 360);
assert.equal(page.compactLayout, true);
assert.equal(page.shortViewport, true);
assert.equal(page.separateComposerOptions(), false);
page.updateViewport(360, 320);
assert.equal(page.shortViewport, true);
assert.equal(page.separateComposerOptions(), true);
page.updateViewport(0, 0);
assert.equal(page.availableWidth, 360);
page.openPanel('历史任务');
page.contextOpen = true;
page.settingsOpen = true;
assert.equal(page.onBackPress(), true);
assert.equal(page.settingsOpen, false);
assert.equal(page.contextOpen, true);
assert.equal(page.onBackPress(), true);
assert.equal(page.contextOpen, false);
assert.equal(page.panel, '历史任务');
assert.equal(page.onBackPress(), true);
assert.equal(page.panel, '任务对话');
assert.equal(page.onBackPress(), false);
assert.equal(page.composer, 'keep draft');
page.composer = '';
for (const type of ['tablet', '2in1']) {
  page.capabilities.deviceType = type;
  page.updateViewport(840, 800);
  assert.equal(page.compactLayout, false);
  page.updateViewport(1280, 800);
  assert.equal(page.sheetWidth(960), 960);
  page.contextOpen = true;
  page.updateViewport(360, 740);
  assert.equal(page.compactLayout, true);
  assert.equal(page.contextOpen, false);
}
page.capabilities.deviceType = 'phone';
console.log('Compiled phone viewport, sheet sizing, draft preservation, back navigation and wide-screen fallback passed.');
const filesDir = await mkdtemp(join(tmpdir(), 'dda-page-'));
try {
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const { WorkbenchStore } = loadArkTS('services/WorkbenchStore');
  const { SessionEventKind } = loadArkTS('models/CodexTypes');
  const workspace = new LocalWorkspace({ filesDir });
  await workspace.initialize();
  await workspace.createFile('/my note', 'real local file');
  await mkdir(join(filesDir, 'chat-images'));
  await writeFile(join(filesDir, 'chat-images', image.id), Buffer.from(pixel, 'base64'));
  const store = new WorkbenchStore({ filesDir });
  const snapshots = [];
  let state;
  let resumed = 0;
  Object.assign(page, { workspace, pageActive: true, switching: false, hydrated: true, getUIContext: () => ({
    getHostContext: () => ({ filesDir }) }), store: { async save(snapshot) {
      await store.save(snapshot);
      snapshots.push(await store.load());
    } } });
  page.commandInput = 'cat "/my note"';
  await page.executeManualCommand();
  assert.equal(page.commandResult.stdout, 'real local file');
  page.searchQuery = 'real local';
  await page.runWorkspaceSearch();
  assert.equal(page.searchMatches.length, 1);
  assert.equal(page.searchMatches[0].path, '/my note');
  assert.match(page.readModelSummaryText(), /运行状态/u);
  assert.equal(page.model, '');
  page.model = 'task';
  page.messages = [{ id: 'prior', role: 'assistant', text: 'Earlier response' }];
  page.draftImages = [image];
  page.session = { currentThread: () => 'thread', selectThread() {}, async sendPrompt(prompt) {
    assert.equal(prompt, '');
    const task = snapshots.at(-1).current;
    assert.equal(task.runId, 'prepared-run');
    assert.equal(task.incomplete, true);
    assert.deepEqual(task.messages.at(-1).images, [image]);
  } };
  page.localTransport = { configure() {}, updateAccessPolicy() {}, grantTurnAutoApprove() {}, isThreadRunning() { return false; }, async latestCheckpoint() { return state; },
    prepareTurn(history, instructions, images) {
      assert.deepEqual(history.map(item => item.id), ['prior']);
      assert.deepEqual(images, ['data:image/png;base64,' + pixel]);
      return 'prepared-run';
    }, async verifyCheckpoint(thread, run, revision) {
      assert.deepEqual([thread, run, revision], ['thread', 'prepared-run', 3]);
      state = { ...state, pending: undefined, revision: 4 };
      return state;
    }, async resumeTurn(thread, prompt) { assert.deepEqual([thread, prompt], ['thread', '']); resumed++; } };
  await page.sendPrompt();
  const original = snapshots[0].current;
  state = { runId: 'prepared-run', revision: 3, role: 'executor-only', phase: 'execute', receipts: [],
    round: 1, pending: { tool: 'create_file', path: '/note', expectedHash: 'mock-digest' } };
  page.isBusy = false;
  await page.displayTask({ ...original, draft: 'unsent', queued: ['follow up'] });
  await page.sendPrompt(false, state);
  assert.equal(resumed, 0);
  await page.updateCheckpoint(state, true);
  assert.equal(resumed, 1);
  assert.equal(page.composer, 'unsent');
  assert.deepEqual(page.queued, ['follow up']);
  assert.equal(page.messages.filter(message => message.role === 'user').length, 1);
  page.handleSessionEvent({ kind: SessionEventKind.RoleActivity, id: 'role', text: '复核者正在检查执行结果' });
  assert.equal(page.messages.at(-1).title, '角色编排');
  state = { ...state, phase: 'done', round: 2, draft: 'Final answer' };
  await page.displayTask(original);
  assert.equal(page.messages.at(-1).text, 'Final answer');
  assert.equal(page.checkpointState, undefined);
  assert((source.includes('this.activeTaskRow(') || source.includes('this.activeTaskRow.bind(this)(')) &&
    (source.includes('Text(this.currentTitle)') || source.includes('Text.create(this.currentTitle)')),
    'Sidebar active task row must bind directly to reactive @State currentTitle instead of value-passed @Builder params');
  assert(source.includes("task.threadId + '|' + task.title"),
    'Sidebar ForEach key must include task.title so renamed tasks refresh');
  assert(source.includes('enterKeyType(EnterKeyType.Send)') && source.includes('submitComposer'),
    'Composer TextArea must configure EnterKeyType.Send and onSubmit -> submitComposer');
  let keptEditable = 0;
  const submitEvent = { keepEditableState() { keptEditable++; } };
  page.composer = '   ';
  page.draftImages = [];
  page.isBusy = false;
  const enterSent = [];
  const sent = Promise.withResolvers();
  page.session = { currentThread: () => 'thread', selectThread() {}, async sendPrompt(prompt) {
    enterSent.push(prompt);
    sent.resolve();
  } };
  page.localTransport = { configure() {}, updateAccessPolicy() {}, grantTurnAutoApprove() {}, async latestCheckpoint() { return undefined; },
    prepareTurn() { return 'enter-run'; } };
  page.submitComposer(submitEvent);
  assert.equal(keptEditable, 1);
  assert.deepEqual(enterSent, []);
  page.composer = 'hello enter';
  page.submitComposer(submitEvent);
  // Persisting a turn can take longer than a frame on Windows; synchronize on the actual submission.
  const sendTimeout = setTimeout(() => sent.reject(new Error('Composer did not send')), 5000);
  try { await sent.promise; } finally { clearTimeout(sendTimeout); }
  assert.deepEqual(enterSent, ['hello enter']);
  page.isBusy = true;
  page.preparingTurn = false;
  page.composer = 'queued by enter';
  page.submitComposer(submitEvent);
  assert.equal(keptEditable, 3);
  assert.equal(page.composer, '');
  assert.equal(page.queued.at(-1), 'queued by enter');

  // Clarification submission via main composer resolves clarification instead of queueing.
  const resolvedClarifications = [];
  const steeredMessages = [];
  page.session = {
    currentThread: () => 'thread',
    selectThread() {},
    resolveClarification(id, answer) { resolvedClarifications.push({ id, answer }); },
    steerTurn(text) { steeredMessages.push(text); return true; }
  };
  page.handleSessionEvent({
    kind: SessionEventKind.ClarificationRequired,
    id: 'clarify-1',
    requestId: 'clarify-1',
    question: '同步代码指哪一种操作？',
    options: [{ optionId: 'option-1', label: 'git pull' }]
  });
  assert.equal(page.hasClarification, true);
  page.composer = '这个项目的代码';
  page.submitComposer(submitEvent);
  assert.equal(page.hasClarification, false);
  assert.equal(page.composer, '');
  assert.deepEqual(resolvedClarifications, [{ id: 'clarify-1', answer: '这个项目的代码' }]);

  // Mid-run steering from composer and from queued items.
  page.composer = '先只检查 entry 目录';
  page.steerComposer();
  assert.equal(page.composer, '');
  assert.equal(steeredMessages[0], '先只检查 entry 目录');
  assert.equal(page.messages.at(-1).title, '插队消息');

  const queuedBeforeSteer = page.queued.length;
  page.steerFromQueue();
  assert.equal(page.queued.length, queuedBeforeSteer - 1);
  assert.equal(steeredMessages.at(-1), 'queued by enter');

  assert(!JSON.stringify(snapshots).includes('real local file'));
  console.log('Compiled page callbacks passed: manual command, durable submission, gated recovery, role activity, clarification reply, mid-run steering, enter-to-send and final-answer reconciliation.');
} finally {
  clearTimeout(page.saveTimer);
  await rm(filesDir, { recursive: true, force: true });
}
