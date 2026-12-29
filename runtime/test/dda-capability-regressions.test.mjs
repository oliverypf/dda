import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { loadOrCatchUpReadModel, rebuildReadModel } from '../src/read-model-rebuilder.mjs';
import { readModelUsage } from '../src/model-usage.mjs';
import { classifyCliFailure, createCliFailureTracker, detectShellWrapperFlagMismatch, normalizeCommandKey, normalizeShellCommandArgs } from '../src/cli-error-diagnostics.mjs';
import { registerExecutorTools } from '../src/controlled-tools.mjs';
import { evaluateDeliveryContracts } from '../src/delivery-contracts.mjs';
import { registerPlaywrightTools } from '../src/playwright-host.mjs';
import { isNetworkUrlReviewTool } from '../src/network-policy.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin, normalizeModelToolArguments } from '../src/plugins/task-runner.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';

test('loadOrCatchUpReadModel incrementally catches up only newly appended runs with exact parity to full rebuild', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-catchup-'));
  const dbPath = join(dir, 'hmcodex.db');
  const projectionPath = join(dir, 'hmcodex.db.read-model.json');
  const store = createHarnessEventStore({ storagePath: dbPath });
  await store.load();

  await store.append({
    runId: 'run-alpha',
    aggregateType: 'TaskRun',
    aggregateId: 'run-alpha',
    kind: 'TaskRunCreated',
    payload: { promptDigest: 'sha256:' + 'a'.repeat(64) }
  });
  await store.append({
    runId: 'run-alpha',
    aggregateType: 'TaskRun',
    aggregateId: 'run-alpha',
    kind: 'TaskRunCompleted',
    payload: { outcomeId: 'out-alpha', outcomeStatus: 'SUCCEEDED' }
  });

  // Initial build persists projection.
  const initial = await loadOrCatchUpReadModel({ eventStore: store, storagePath: projectionPath, now: () => 1000 });
  assert.equal(initial.runCount, 1);
  assert.equal(initial.sourceEventCount, 2);

  // Append a new run and track which iterate() queries are executed.
  await store.append({
    runId: 'run-beta',
    aggregateType: 'TaskRun',
    aggregateId: 'run-beta',
    kind: 'TaskRunCreated',
    payload: { promptDigest: 'sha256:' + 'b'.repeat(64) }
  });
  await store.append({
    runId: 'run-beta',
    aggregateType: 'TaskRun',
    aggregateId: 'run-beta',
    kind: 'ModelUsageRecorded',
    payload: { provider: 'openai', protocol: 'chat-completions', model: 'deepseek', inputTokens: 1000, cachedInputTokens: 800, uncachedInputTokens: 200, outputTokens: 100, cacheReported: true }
  });

  const observedQueries = [];
  const originalIterate = store.iterate.bind(store);
  store.iterate = async function* (opts = {}) {
    observedQueries.push(opts);
    yield* originalIterate(opts);
  };

  const caughtUp = await loadOrCatchUpReadModel({ eventStore: store, storagePath: projectionPath, now: () => 2000 });
  assert.deepEqual(observedQueries.map((q) => ({ runId: q.runId, minSequence: q.minSequence })), [
    { runId: 'run-beta', minSequence: 0 }
  ]);

  // Exact parity against a clean full rebuild.
  store.iterate = originalIterate;
  const full = await rebuildReadModel({ eventStore: store, now: () => 2000 });
  assert.deepEqual(caughtUp, full);

  // Corrupt cache falls back cleanly to full rebuild.
  await writeFile(projectionPath, '{"corrupt":true}', 'utf8');
  const recovered = await loadOrCatchUpReadModel({ eventStore: store, storagePath: projectionPath, now: () => 2000 });
  assert.deepEqual(recovered, full);

  // readModelUsage queries SQLite with kind filtering only.
  const usageQueries = [];
  store.iterate = async function* (opts = {}) {
    usageQueries.push(opts);
    yield* originalIterate(opts);
  };
  const usage = await readModelUsage(store);
  assert.equal(usage.calls, 1);
  assert.equal(usage.cachedInputTokens, 800);
  assert.deepEqual(usageQueries[0]?.kinds, ['ModelUsageRecorded', 'ModelEgressRecorded']);
});

test('CLI diagnostics classify git syntax/network failures and circuit-break repeated push loops in taskRunner', async (t) => {
  const syntax = classifyCliFailure({
    command: 'git',
    args: ['commit', '-m', 'feat: x', '- runtime: broken'],
    exitCode: 129,
    stderr: "error: unknown switch ` '\nusage: git commit ..."
  });
  assert.equal(syntax?.category, 'CLI_ARGUMENT_SYNTAX');
  assert.equal(syntax?.circuitBreakable, false);
  assert.match(syntax?.hint ?? '', /bullet line starting with `- `/);

  const pathspecMistake = classifyCliFailure({
    command: 'git',
    args: ['commit', '-m', 'feat: x', 'extra paragraph without -m'],
    exitCode: 1,
    stderr: "error: pathspec 'extra paragraph without -m' did not match any file(s) known to git"
  });
  assert.equal(pathspecMistake?.category, 'CLI_ARGUMENT_SYNTAX');
  assert.match(pathspecMistake?.hint ?? '', /pathspec/i);

  const psFlagMismatch = classifyCliFailure({
    command: 'node',
    args: ['-NoProfile', '-Command', 'node -e "1"'],
    exitCode: 9,
    stderr: 'node.exe: bad option: -NoProfile'
  });
  assert.equal(psFlagMismatch?.category, 'CLI_ARGUMENT_SYNTAX');
  assert.equal(psFlagMismatch?.circuitBreakable, false);
  assert.match(psFlagMismatch?.hint ?? '', /PowerShell/i);
  assert.match(psFlagMismatch?.hint ?? '', /shell:\s*false/i);

  // normalizeShellCommandArgs folds stray `"- ..."` bullet argv items into the preceding `-m` message
  // while leaving valid flags, `--` pathspecs, and non-dash pathspecs untouched.
  const repaired = normalizeShellCommandArgs('git', [
    'commit',
    '-m', 'feat: 完善多会话隔离',
    '-m', '- runtime: item 1',
    '- runtime: item 2',
    '- desktop: item 3',
    '--no-verify',
    '--',
    '- literal-file.txt'
  ]);
  assert.deepEqual(repaired.normalized, ['git-commit-merge-bullets:2']);
  assert.deepEqual(repaired.args, [
    'commit',
    '-m', 'feat: 完善多会话隔离',
    '-m', '- runtime: item 1\n- runtime: item 2\n- desktop: item 3',
    '--no-verify',
    '--',
    '- literal-file.txt'
  ]);

  // Does not alter non-dash pathspecs or commands without -m.
  const untouched = normalizeShellCommandArgs('git', ['commit', '-m', 'feat: x', 'src/index.mjs']);
  assert.deepEqual(untouched.normalized, []);
  assert.deepEqual(untouched.args, ['commit', '-m', 'feat: x', 'src/index.mjs']);

  // Folds stray numbered list items (e.g. "2) ...") omitted without -m into the preceding -m paragraph,
  // reproducing the real-world pathspec failure from multi-paragraph git commit calls.
  const repairedNumbered = normalizeShellCommandArgs('git', [
    'commit',
    '-m', 'fix(harmonyos): 修复思考过程流式折叠切换与 sync_repo 远程地址自动检测',
    '-m', '1) 思考过程：新增 activeThinkingId/expandedThinkingIds。',
    '2) sync_repo：importFolder 保留 .git/config 与 .git/HEAD；提示语同步更新。',
    '-m', '测试：新增导入保真与远端缓存回退用例。'
  ]);
  assert.deepEqual(repairedNumbered.normalized, ['git-commit-merge-paragraphs:1']);
  assert.deepEqual(repairedNumbered.args, [
    'commit',
    '-m', 'fix(harmonyos): 修复思考过程流式折叠切换与 sync_repo 远程地址自动检测',
    '-m', '1) 思考过程：新增 activeThinkingId/expandedThinkingIds。\n2) sync_repo：importFolder 保留 .git/config 与 .git/HEAD；提示语同步更新。',
    '-m', '测试：新增导入保真与远端缓存回退用例。'
  ]);

  // Folds dot-numbered continuations, unicode/star bullets, and prose paragraphs sandwiched before another -m.
  const repairedMixed = normalizeShellCommandArgs('git', [
    'commit',
    '-m', '1. first change',
    '2. second change',
    '* third bullet',
    'extra summary paragraph without flag',
    '-m', 'footer: done'
  ]);
  assert.deepEqual(repairedMixed.normalized, ['git-commit-merge-bullets:1', 'git-commit-merge-paragraphs:2']);
  assert.deepEqual(repairedMixed.args, [
    'commit',
    '-m', '1. first change\n2. second change\n* third bullet\nextra summary paragraph without flag',
    '-m', 'footer: done'
  ]);

  // Preserves valid file pathspecs (including spaces, git magic, Windows paths, and `--` args) and flag values.
  const untouchedSafeCases = [
    ['commit', '-m', 'feat: x', 'docs/my report.md'],
    ['commit', '-m', 'feat: x', '2. Notes.md'],
    ['commit', '-m', 'feat: x', ':(exclude)dist/bundle.js'],
    ['commit', '-m', 'feat: x', 'C:\\Users\\User\\repo\\file.txt'],
    ['commit', '-m', 'feat: x', '--author', 'John Doe <john@example.com>'],
    ['commit', '-m', 'feat: x', '--trailer', 'Co-authored-by: Alice <alice@example.com>'],
    ['commit', '-m', 'feat: x', '--', '2) literal file.txt']
  ];
  for (const argv of untouchedSafeCases) {
    const res = normalizeShellCommandArgs('git', argv);
    assert.deepEqual(res.normalized, [], `expected untouched for ${JSON.stringify(argv)}`);
    assert.deepEqual(res.args, argv);
  }

  const modelNorm = normalizeModelToolArguments('shell.execute', {
    command: 'git.exe',
    args: ['-C', 'sub', 'commit', '--message=feat: title', '- bullet 1', '- bullet 2']
  });
  assert.deepEqual(modelNorm.args.args, ['-C', 'sub', 'commit', '--message=feat: title\n- bullet 1\n- bullet 2']);
  assert.ok(modelNorm.normalized.includes('git-commit-merge-bullets:2'));

  // Drops `--short` / `--short=<n>` when `git rev-parse` is given multiple revisions without `--verify`
  // (Git makes `--short` imply `--verify`, which aborts with exit 128: `fatal: Needed a single revision`).
  const repairedRevParse = normalizeShellCommandArgs('git', [
    'rev-parse',
    '--short',
    'HEAD',
    'origin/fix/multi-session-isolation-and-git-scope'
  ]);
  assert.deepEqual(repairedRevParse.normalized, ['git-rev-parse-drop-short-multi-rev']);
  assert.deepEqual(repairedRevParse.args, [
    'rev-parse',
    'HEAD',
    'origin/fix/multi-session-isolation-and-git-scope'
  ]);

  const repairedRevParseLen = normalizeShellCommandArgs('git.exe', [
    '-C', 'sub',
    'rev-parse',
    '--short=8',
    'HEAD',
    'origin/main'
  ]);
  assert.deepEqual(repairedRevParseLen.normalized, ['git-rev-parse-drop-short-multi-rev']);
  assert.deepEqual(repairedRevParseLen.args, ['-C', 'sub', 'rev-parse', 'HEAD', 'origin/main']);

  // Preserves single-revision `--short`, explicit `--verify`, value-taking flags, and `--` separators.
  const untouchedRevParseCases = [
    ['rev-parse', '--short', 'HEAD'],
    ['rev-parse', '--short=7', 'HEAD'],
    ['rev-parse', '--verify', '--short', 'HEAD', 'origin/main'],
    ['rev-parse', '--short', '--default', 'HEAD', 'origin/main'],
    ['rev-parse', '--short', 'HEAD', '--', 'src/index.mjs'],
    ['rev-parse', '--parseopt', '--short', 'HEAD', 'origin/main']
  ];
  for (const argv of untouchedRevParseCases) {
    const res = normalizeShellCommandArgs('git', argv);
    assert.deepEqual(res.normalized, [], `expected untouched for ${JSON.stringify(argv)}`);
    assert.deepEqual(res.args, argv);
  }

  const revParseDiag = classifyCliFailure({
    command: 'git',
    args: ['rev-parse', '--verify', '--short', 'HEAD', 'origin/main'],
    exitCode: 128,
    stderr: 'fatal: Needed a single revision'
  });
  assert.equal(revParseDiag?.category, 'CLI_ARGUMENT_SYNTAX');
  assert.match(revParseDiag?.hint ?? '', /--short.*--verify|single revision/i);

  const tracker = createCliFailureTracker({ circuitBreakThreshold: 3 });
  for (let i = 1; i <= 3; i += 1) {
    const diag = tracker.observeFailure({
      command: 'git',
      args: ['push', 'origin', 'feat/x'],
      exitCode: 128,
      stderr: "fatal: unable to access 'https://github.com/org/repo.git/': schannel: server closed abruptly (missing close_notify)"
    });
    assert.equal(diag.category, 'NETWORK_PROXY_TLS');
    assert.equal(diag.circuitBroken, i === 3);
  }

  // End-to-end inside taskRunner: 3 consecutive network push failures force conclusion on turn 4 (no tools).
  const registry = new ToolRegistry({ allowSideEffects: true });
  let pushAttempts = 0;
  registry.register({
    name: 'shell.execute',
    description: 'Run shell command',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } },
      required: ['command']
    },
    handler: () => {
      pushAttempts += 1;
      return {
        ok: false,
        exitCode: 128,
        cwd: '.',
        stdout: '',
        stderr: "fatal: unable to access 'https://github.com/oliverypf/dda.git/': Failed to connect to github.com:443 after 21000 ms: Could not connect to server"
      };
    }
  });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  let req = 0;
  const seenToolChoices = [];
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream({ toolChoice }) {
      seenToolChoices.push(toolChoice);
      req += 1;
      if (req <= 3) {
        yield { type: 'tool-call', id: `call-${req}`, name: 'shell.execute', arguments: JSON.stringify({ command: 'git', args: ['push', 'origin', 'main'] }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: '推送因网络连接失败中止。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'cli-circuit-fixture'));
  await root.plugin(taskRunnerPlugin);

  const result = await root.taskRunner.run({
    prompt: '提交并推送代码',
    originalGoal: '提交并推送代码',
    workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    taskClass: 'execution'
  });
  assert.equal(pushAttempts, 3);
  assert.equal(seenToolChoices[3], 'none', '4th model turn should enforce toolChoice=none after circuit breaker trips');
  assert.match(result.text, /推送因网络连接失败中止/);
});

test('evaluateDeliveryContracts enforces both git commit and git push completion contracts', () => {
  const failedCommit = evaluateDeliveryContracts({
    prompt: '提交代码',
    actions: [{ name: 'shell.execute', command: 'git', args: ['commit', '-m', 'x'], state: 'FAILED' }]
  });
  assert.equal(failedCommit?.reasonCode, 'GIT_COMMIT_FAILED');
  assert.equal(failedCommit?.status, 'FAIL');

  const failedPush = evaluateDeliveryContracts({
    prompt: '提交并推送代码',
    actions: [
      { name: 'shell.execute', command: 'git', args: ['commit', '-m', 'x'], state: 'SUCCEEDED' },
      { name: 'shell.execute', command: 'git', args: ['push', 'origin', 'main'], state: 'FAILED' }
    ]
  });
  assert.equal(failedPush?.reasonCode, 'GIT_PUSH_FAILED');
  assert.equal(failedPush?.nextAction, 'RETRY_GIT_PUSH');

  const ok = evaluateDeliveryContracts({
    prompt: '提交并推送代码',
    actions: [
      { name: 'shell.execute', command: 'git', args: ['commit', '-m', 'x'], state: 'SUCCEEDED' },
      { name: 'shell.execute', command: 'git', args: ['push', 'origin', 'main'], state: 'SUCCEEDED' }
    ]
  });
  assert.equal(ok, undefined);

  const authFail = evaluateDeliveryContracts({
    prompt: '提交并推送代码',
    actions: [
      { name: 'shell.execute', command: 'git', args: ['commit', '-m', 'x'], state: 'SUCCEEDED' },
      { name: 'shell.execute', command: 'git', args: ['push', 'origin', 'feat/x'], state: 'FAILED', stderr: 'fatal: could not read Username' }
    ]
  });
  assert.equal(authFail?.reasonCode, 'GIT_PUSH_AUTH_REQUIRED');
  assert.equal(authFail?.nextAction, 'NEED_PUSH_CREDENTIALS');

  const unverifiedNoCreds = evaluateDeliveryContracts({
    prompt: '提交并推送代码',
    actions: [],
    hasPushCredentials: false
  });
  assert.equal(unverifiedNoCreds?.reasonCode, 'GIT_PUSH_UNVERIFIED');
  assert.equal(unverifiedNoCreds?.nextAction, 'NEED_PUSH_CREDENTIALS');

  const syncPushOk = evaluateDeliveryContracts({
    prompt: '提交并推送代码',
    actions: [{ name: 'sync_repo', mode: 'push', state: 'SUCCEEDED' }]
  });
  assert.equal(syncPushOk, undefined);

  // Negated git safety guardrails on build/compile prompts must not trigger delivery gaps.
  const negatedBuild = evaluateDeliveryContracts({
    prompt: '在 C:\\Users\\User\\hmCodex-local 执行一次完整 exe 编译流程。禁止进行 git push、删除文件、或改动生产配置等不可逆操作。',
    actions: []
  });
  assert.equal(negatedBuild, undefined);

  const commitOnlyNoPush = evaluateDeliveryContracts({
    prompt: '提交代码，禁止进行 git push',
    actions: [{ name: 'shell.execute', command: 'git', args: ['commit', '-m', 'feat: x'], state: 'SUCCEEDED' }]
  });
  assert.equal(commitOnlyNoPush, undefined);

  const pushDespiteNoForce = evaluateDeliveryContracts({
    prompt: '提交并推送代码，不要强推',
    actions: []
  });
  assert.equal(pushDespiteNoForce?.reasonCode, 'GIT_PUSH_UNVERIFIED');
});

test('interactive browser tools enforce session lifecycle, persistent profile validation, and SSRF allowlists', async () => {
  assert.equal(isNetworkUrlReviewTool('browser.interact'), true);
  const calls = [];
  const worker = {
    async open(payload) {
      calls.push({ op: 'open', payload });
      return { ok: true, url: payload.url, title: 'Inbox', text: 'Welcome', sessionOpen: Boolean(payload.keepSession), interactive: [{ index: 1, tag: 'button', text: 'Next' }] };
    },
    async interact(payload) {
      calls.push({ op: 'interact', payload });
      return { ok: true, url: 'https://mail.example.test/inbox', title: 'Inbox', text: 'Updated', interactive: [] };
    }
  };
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerPlaywrightTools(registry, worker, {
    runId: 'run-browser-1',
    targets: [{ host: 'mail.example.test' }]
  });

  // Rejects interact before any open(keepSession: true).
  await assert.rejects(registry.invoke('browser.interact', { action: 'snapshot' }), /BROWSER_SESSION_NOT_OPEN/);

  // Rejects unsafe persistentProfile traversal.
  await assert.rejects(
    registry.invoke('browser.open', { url: 'https://mail.example.test/', persistentProfile: '../escape' }),
    /BROWSER_PROFILE_INVALID/
  );

  // Rejects loopback SSRF.
  await assert.rejects(
    registry.invoke('browser.open', { url: 'http://127.0.0.1:8080/', keepSession: true }),
    /BROWSER_TARGET_FORBIDDEN/
  );

  // Open with keepSession + persistentProfile, then interact cleanly.
  const opened = await registry.invoke('browser.open', {
    url: 'https://mail.example.test/home',
    keepSession: true,
    persistentProfile: 'work-mail',
    includeInteractive: true
  });
  assert.equal(opened.sessionOpen, true);
  assert.equal(calls[0].payload.persistentProfile, 'work-mail');

  const interacted = await registry.invoke('browser.interact', { action: 'click', text: 'Next' });
  assert.equal(interacted.text, 'Updated');
  assert.equal(calls[1].payload.action, 'click');
});

test('taskRunner repairs stray git commit bullet argv before execution and front-loads diagnosticHint on CLI failures', async (t) => {
  const executed = [];
  const events = [];
  const seenToolResultTexts = [];
  const registry = new ToolRegistry({ allowSideEffects: true });
  registry.register({
    name: 'shell.execute',
    description: 'Run shell command',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } },
      required: ['command']
    },
    handler: ({ command, args = [] }) => {
      executed.push({ command, args });
      if (args[0] === 'commit' && args.includes('stray non-bullet')) {
        return {
          ok: false,
          exitCode: 1,
          cwd: '.',
          stdout: '',
          stderr: `error: pathspec 'stray non-bullet' did not match any file(s) known to git\n${'usage-line\n'.repeat(6000)}`
        };
      }
      return { ok: true, exitCode: 0, cwd: '.', stdout: '[main abc1234] ok', stderr: '' };
    }
  });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  let req = 0;
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream({ messages }) {
      req += 1;
      for (const msg of messages) {
        for (const block of msg.content ?? []) {
          if (block?.type === 'tool-result') {
            for (const item of block.content ?? []) {
              if (typeof item?.text === 'string') seenToolResultTexts.push(item.text);
            }
          } else if (typeof block?.text === 'string') {
            seenToolResultTexts.push(block.text);
          }
        }
      }
      if (req === 1) {
        // Stray bullet lines after `-m` are repaired automatically before reaching the handler.
        yield {
          type: 'tool-call',
          id: 'call-1',
          name: 'shell.execute',
          arguments: JSON.stringify({
            command: 'git',
            args: ['commit', '-m', 'feat: subject', '-m', '- item 1', '- item 2', '- item 3']
          })
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (req === 2) {
        // Non-dash stray argument triggers CLI_ARGUMENT_SYNTAX diagnosticHint at the front of the tool result.
        yield {
          type: 'tool-call',
          id: 'call-2',
          name: 'shell.execute',
          arguments: JSON.stringify({
            command: 'git',
            args: ['commit', '-m', 'feat: subject', 'stray non-bullet']
          })
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: '完成验证。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'git-commit-repair-fixture'));
  await root.plugin(taskRunnerPlugin);

  const result = await root.taskRunner.run({
    prompt: '运行自定义 git 校验任务',
    originalGoal: '运行自定义 git 校验任务',
    workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    taskClass: 'execution',
    onEvent: (event) => { events.push(event); }
  });
  assert.equal(result.text, '完成验证。');
  assert.deepEqual(executed[0], {
    command: 'git',
    args: ['commit', '-m', 'feat: subject', '-m', '- item 1\n- item 2\n- item 3']
  });
  const failedEvent = events.find((e) => e.kind === 'tool.result' && e.ok === false);
  assert.equal(failedEvent?.diagnosticCategory, 'CLI_ARGUMENT_SYNTAX');
  assert.match(failedEvent?.diagnosticHint ?? '', /pathspec/i);
  const failedToolMsg = seenToolResultTexts.find((txt) => txt.includes('CLI_ARGUMENT_SYNTAX'));
  assert.ok(failedToolMsg, 'diagnosticHint must survive truncation at the front of the tool result even with huge stderr');
  assert.ok(failedToolMsg.indexOf('diagnosticHint') < 250);
});

test('CLI diagnostics normalize script/wrapper keys, classify Windows WinError 5/17/32 rename/lock failures, and circuit-break ppt.py mak retries', async (t) => {
  const longScriptPath = 'C:\\Users\\Admin\\AppData\\Roaming\\skills\\ppt-maker\\scripts\\ppt.py';

  // normalizeCommandKey stabilizes script + subcommand keys across long paths, py flags, and shell wrappers.
  assert.equal(normalizeCommandKey('python', [longScriptPath, 'mak', 'C:\\Temp\\t1\\out.pptx']), 'python:ppt.py:mak');
  assert.equal(normalizeCommandKey('python', [longScriptPath, 'mak', 'C:\\Temp\\t2\\out.pptx']), 'python:ppt.py:mak');
  assert.equal(normalizeCommandKey('py', ['-3.12', '-u', 'C:\\long\\path\\ppt.py', 'mak']), 'py:ppt.py:mak');
  assert.equal(
    normalizeCommandKey('powershell', ['-NoProfile', '-Command', 'python "C:\\long\\path\\ppt.py" mak C:\\tmp\\1.pptx']),
    'python:ppt.py:mak'
  );
  assert.equal(
    normalizeCommandKey('cmd', ['/d', '/s', '/c', 'python C:\\long\\path\\ppt.py mak C:\\tmp\\2.pptx']),
    'python:ppt.py:mak'
  );
  assert.equal(normalizeCommandKey('python', ['C:\\long\\path\\ppt.py', 'check']), 'python:ppt.py:check');
  assert.equal(normalizeCommandKey('python', ['C:\\long\\path\\deliver_ppt.py', 'C:\\tmp\\a.pptx', 'D:\\out\\b.pptx']), 'python:deliver_ppt.py');

  // Cross-temp-dir WinError 5 rename traceback -> FS_RENAME_OR_LOCK with actionable fallback hint.
  const winRenameErr = classifyCliFailure({
    command: 'python',
    args: [longScriptPath, 'mak', 'D:\\work\\deck.pptx'],
    exitCode: 1,
    stderr: "PermissionError: [WinError 5] 拒绝访问。: 'C:\\Users\\Admin\\AppData\\Local\\Temp\\tmp_1\\deck.pptx' -> 'D:\\work\\deck.pptx'"
  });
  assert.equal(winRenameErr?.category, 'FS_RENAME_OR_LOCK');
  assert.equal(winRenameErr?.circuitBreakable, true);
  assert.equal(winRenameErr?.commandKey, 'python:ppt.py:mak');
  assert.match(winRenameErr?.hint ?? '', /os\.replace.*shutil\.move/i);

  // Cross-volume WinError 17 and Node EXDEV rename errors -> FS_RENAME_OR_LOCK.
  const winCrossVol = classifyCliFailure({
    command: 'python',
    args: [longScriptPath, 'mak'],
    exitCode: 1,
    stderr: "OSError: [WinError 17] 系统无法将文件移到不同的磁盘驱动器。: 'C:\\Temp\\a.pptx' -> 'D:\\out\\a.pptx'"
  });
  assert.equal(winCrossVol?.category, 'FS_RENAME_OR_LOCK');

  const nodeExdev = classifyCliFailure({
    command: 'node',
    args: ['C:\\very\\long\\scripts\\move-deck.mjs'],
    exitCode: 1,
    stderr: "Error: EXDEV: cross-device link not permitted, rename '/tmp/a.pptx' -> '/data/a.pptx'"
  });
  assert.equal(nodeExdev?.category, 'FS_RENAME_OR_LOCK');
  assert.equal(nodeExdev?.commandKey, 'node:move-deck.mjs');

  // Locked file WinError 32 -> FS_RENAME_OR_LOCK with locked-file hint.
  const winLock = classifyCliFailure({
    command: 'python',
    args: [longScriptPath, 'mak'],
    exitCode: 1,
    stderr: "PermissionError: [WinError 32] 另一个程序正在使用此文件，进程无法访问。: 'D:\\work\\deck.pptx'"
  });
  assert.equal(winLock?.category, 'FS_RENAME_OR_LOCK');
  assert.match(winLock?.hint ?? '', /locked by another process/i);

  // Non-rename Chinese WinError 5 -> AUTH_OR_PERMISSION.
  const plainPerm = classifyCliFailure({
    command: 'python',
    args: [longScriptPath, 'mak'],
    exitCode: 1,
    stderr: "PermissionError: [WinError 5] 拒绝访问。: 'D:\\protected\\deck.pptx'"
  });
  assert.equal(plainPerm?.category, 'AUTH_OR_PERMISSION');
  assert.equal(plainPerm?.circuitBreakable, true);

  // Explicit script retry-guardrail marker trips circuit breaker at streak 2.
  const guardTracker = createCliFailureTracker({ circuitBreakThreshold: 3 });
  const guard1 = guardTracker.observeFailure({
    command: 'python',
    args: [longScriptPath, 'mak'],
    exitCode: 78,
    stderr: '[FATAL_NO_RETRY] [RETRY_GUARD_BLOCKED] identical arguments failed'
  });
  assert.equal(guard1?.category, 'SCRIPT_NON_RETRYABLE');
  assert.equal(guard1?.circuitBroken, false);
  const guard2 = guardTracker.observeFailure({
    command: 'python',
    args: [longScriptPath, 'mak'],
    exitCode: 78,
    stderr: '[FATAL_NO_RETRY] [RETRY_GUARD_BLOCKED] identical arguments failed'
  });
  assert.equal(guard2?.category, 'SCRIPT_NON_RETRYABLE');
  assert.equal(guard2?.circuitBroken, true);

  // End-to-end inside taskRunner: 3 consecutive ppt.py mak WinError 5 rename failures (even with different temp args)
  // trip the circuit breaker and force toolChoice='none' on turn 4, preventing a 4th blind retry.
  const registry = new ToolRegistry({ allowSideEffects: true });
  let pptAttempts = 0;
  registry.register({
    name: 'shell.execute',
    description: 'Run shell command',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } },
      required: ['command']
    },
    handler: () => {
      pptAttempts += 1;
      return {
        ok: false,
        exitCode: 1,
        cwd: '.',
        stdout: '',
        stderr: `PermissionError: [WinError 5] 拒绝访问。: 'C:\\Temp\\run-${pptAttempts}\\deck.pptx' -> 'D:\\work\\out.pptx'`
      };
    }
  });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  let req = 0;
  const seenToolChoices = [];
  const events = [];
  const seenToolResultTexts = [];
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream({ toolChoice, messages }) {
      seenToolChoices.push(toolChoice);
      for (const msg of messages) {
        for (const block of msg.content ?? []) {
          if (block?.type === 'tool-result') {
            for (const item of block.content ?? []) {
              if (typeof item?.text === 'string') seenToolResultTexts.push(item.text);
            }
          }
        }
      }
      req += 1;
      if (req <= 3) {
        yield {
          type: 'tool-call',
          id: `call-ppt-${req}`,
          name: 'shell.execute',
          arguments: JSON.stringify({
            command: 'python',
            args: [longScriptPath, 'mak', `C:\\Temp\\arg-${req}\\out.pptx`]
          })
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: '因跨临时目录 rename 拒绝访问，已中止重试。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'ppt-winerror5-circuit-fixture'));
  await root.plugin(taskRunnerPlugin);

  const result = await root.taskRunner.run({
    prompt: '生成 PPT',
    originalGoal: '生成 PPT',
    workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    taskClass: 'execution',
    onEvent: (event) => { events.push(event); }
  });
  assert.equal(pptAttempts, 3);
  assert.equal(seenToolChoices[3], 'none', '4th model turn should enforce toolChoice=none after WinError 5 circuit breaker trips');
  assert.match(result.text, /已中止重试/);
  const failedEvent = events.find((e) => e.kind === 'tool.result' && e.ok === false);
  assert.equal(failedEvent?.diagnosticCategory, 'FS_RENAME_OR_LOCK');
  assert.match(failedEvent?.diagnosticHint ?? '', /os\.replace.*shutil\.move/i);
  const failedToolMsg = seenToolResultTexts.find((txt) => txt.includes('FS_RENAME_OR_LOCK'));
  assert.ok(failedToolMsg, 'diagnosticHint must be surfaced to the model');
  assert.ok(failedToolMsg.indexOf('diagnosticHint') < 250);
});

test('shell.execute rejects PowerShell wrapper flags on non-PowerShell binaries before lease or executor runs', async () => {
  const mismatch = detectShellWrapperFlagMismatch('node', ['-NoProfile', '-Command', 'node -e "1"']);
  assert.equal(mismatch?.causeCode, 'SHELL_WRAPPER_FLAG_MISMATCH');
  assert.equal(detectShellWrapperFlagMismatch('powershell', ['-NoProfile', '-Command', 'Get-Date']), null);
  assert.equal(detectShellWrapperFlagMismatch('node', ['-e', 'console.log(1)']), null);

  const registry = new ToolRegistry({ allowSideEffects: true });
  let executorCalls = 0;
  let leaseCalls = 0;
  registerExecutorTools(registry, {
    shell: async () => {
      executorCalls += 1;
      return { ok: true, exitCode: 0, stdout: '', stderr: '', cwd: '.', durationMs: 1 };
    },
    writeFile: async () => ({ ok: true }),
    test: async () => ({ ok: true, exitCode: 0, stdout: '', stderr: '', cwd: '.', durationMs: 1 })
  }, {
    leaseProvider: async () => {
      leaseCalls += 1;
      return { leaseId: 'lease-test-1', capability: 'SHELL' };
    }
  });

  await assert.rejects(
    () => registry.invoke('shell.execute', {
      command: 'node',
      args: ['-NoProfile', '-Command', 'node -e "1"'],
      cwd: 'desktop'
    }),
    (err) => err?.code === 'TOOL_INVALID_INPUT'
      && err?.causeCode === 'SHELL_WRAPPER_FLAG_MISMATCH'
      && /"command":"powershell"/u.test(err.message)
  );
  assert.equal(leaseCalls, 0);
  assert.equal(executorCalls, 0);
});

test('createCliFailureTracker warns on 2nd and breaks on 3rd identical unedited build failure across Chinese and English errors', () => {
  const tracker = createCliFailureTracker({ circuitBreakThreshold: 3 });
  const buildFail = {
    command: 'npm',
    args: ['run', 'build:windows:installer'],
    cwd: 'desktop',
    exitCode: 1,
    stderr: 'Error failed to bundle project: openviking-server.exe: 系统找不到指定的文件。 (os error 2)'
  };
  assert.equal(tracker.observeFailure(buildFail), null);
  const second = tracker.observeFailure(buildFail);
  assert.equal(second?.circuitBroken, false);
  assert.equal(second?.nextAction, 'INSPECT_CONFIG_OR_CHANGE_APPROACH_BEFORE_RETRY');
  // Different cwd or args do not share the same identical-invocation streak.
  assert.equal(tracker.observeFailure({ ...buildFail, cwd: 'runtime' }), null);
  const third = tracker.observeFailure(buildFail);
  assert.equal(third?.circuitBroken, true);
  assert.equal(third?.nextAction, 'STOP_REPEATED_CLI_FAILURE');

  // Mutation clears the streak so rebuilding after a fix is allowed.
  tracker.notifyMutation();
  assert.equal(tracker.observeFailure(buildFail), null);

  // English missing-file error (`no such file or directory`) also triggers repeat breaker on 2nd/3rd identical call.
  tracker.notifyMutation();
  const enBuildFail = {
    command: 'npm',
    args: ['run', 'build:windows:installer'],
    cwd: 'desktop',
    exitCode: 1,
    stderr: 'openviking-server.exe: no such file or directory'
  };
  const en1 = tracker.observeFailure(enBuildFail);
  assert.equal(en1?.category, 'COMMAND_OR_DEPENDENCY_MISSING');
  assert.equal(en1?.circuitBroken, false);
  const en2 = tracker.observeFailure(enBuildFail);
  assert.equal(en2?.circuitBroken, false);
  assert.equal(en2?.nextAction, 'INSPECT_CONFIG_OR_CHANGE_APPROACH_BEFORE_RETRY');
  const en3 = tracker.observeFailure(enBuildFail);
  assert.equal(en3?.circuitBroken, true);
});
