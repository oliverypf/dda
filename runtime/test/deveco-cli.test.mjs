import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  devecoCliPluginManifest,
  devecoCliWorkflow,
  hasHarmonyOsWorkspaceMarkers,
  isHarmonyOsWorkspacePrompt,
  matchesWorkflowPrompt,
  resolveRoleWorkflows,
  validateWorkflow
} from '../src/role-workflows.mjs';
import { listBuiltinSkills } from '../src/skill-tools.mjs';
import { manifests } from '../src/host/session-environment.mjs';
import { resolveWindowsProcessCommand } from '../src/platform/windows-command.mjs';
import { buildRuntimeEnv } from '../src/platform/environment-policy.mjs';
import { RestrictedWindowsExecutor } from '../src/restricted-windows-executor.mjs';
import { CAPABILITIES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import {
  classifyReadOnlyDevecoCliCommand,
  classifyReadOnlyShellCommand,
  readOnlyCommandDecisionEvidence
} from '../src/decision/workspace-context.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { buildTestProcessReceipt } from '../src/decision/build-test-verification.mjs';
import { classifyCliFailure, createCliFailureTracker } from '../src/cli-error-diagnostics.mjs';
import { CONNECTOR_TEMPLATES } from '../src/connector-store.mjs';
import { WORKSPACE_SYSTEM_INSTRUCTION } from '../src/access-mode-instructions.mjs';

const installedDevecoCliEntry = process.env.APPDATA
  ? join(process.env.APPDATA, 'npm', 'node_modules', '@deveco', 'deveco-cli', 'dist', 'cli.js')
  : '';
const hostDevecoCliAvailable = Boolean(installedDevecoCliEntry) && (() => {
  try { return statSync(installedDevecoCliEntry).isFile(); } catch { return false; }
})();

test('deveco-cli built-in skill validates, registers in manifests/skills, and matches prompts & HarmonyOS workspaces accurately', () => {
  assert.doesNotThrow(() => validateWorkflow(devecoCliWorkflow));
  assert.ok(devecoCliWorkflow.workflow.instructions.length <= 4000);
  assert.ok(manifests().some((manifest) => manifest.id === 'deveco-workflows'));
  assert.ok(listBuiltinSkills().some((skill) => skill.id === 'deveco-cli'));
  assert.match(WORKSPACE_SYSTEM_INSTRUCTION, /devecocli/u);

  const terms = devecoCliWorkflow.workflow.matches;
  for (const positive of [
    '用 devecocli 编译当前鸿蒙工程',
    '帮我查一下鸿蒙文档里的 List 组件用法',
    'How do I build a HarmonyOS app with DevEco CLI?',
    '用 ArkTS 写一个页面并用 hdc 查看 hilog',
    '检查 build-profile.json5 并打包 .hap'
  ]) {
    assert.equal(matchesWorkflowPrompt(positive, terms), true, positive);
  }
  for (const negative of [
    '修复 runtime 的 git commit scope bug',
    '帮我做一份关于 Rust 内存安全的 PPT',
    'Export the browser network trace as HAR archive'
  ]) {
    assert.equal(matchesWorkflowPrompt(negative, terms), false, negative);
  }

  const harmonyEntries = [{ path: 'build-profile.json5' }, { path: 'entry/src/main/ets/pages/Index.ets' }];
  const nodeOnlyEntries = [{ path: 'package.json' }, { path: 'src/index.mjs' }];
  assert.equal(hasHarmonyOsWorkspaceMarkers(harmonyEntries), true);
  assert.equal(hasHarmonyOsWorkspaceMarkers(nodeOnlyEntries), false);

  assert.equal(isHarmonyOsWorkspacePrompt('帮我编译一下 entry 模块', harmonyEntries), true);
  assert.equal(isHarmonyOsWorkspacePrompt('启动模拟器运行应用并看崩溃日志', harmonyEntries), true);
  assert.equal(isHarmonyOsWorkspacePrompt('跑一下 runtime 单测', harmonyEntries), false);
  assert.equal(isHarmonyOsWorkspacePrompt('打包 Windows 桌面端 exe 安装包', harmonyEntries), false);
  assert.equal(isHarmonyOsWorkspacePrompt('帮我编译一下 entry 模块', nodeOnlyEntries), false);

  const resolvedByKeyword = resolveRoleWorkflows({
    manifests: manifests(),
    prompt: '查一下鸿蒙官方文档 ArkUI 状态管理'
  });
  assert.deepEqual(resolvedByKeyword.executor?.refs, ['deveco-workflows:deveco-cli']);
  assert.match(resolvedByKeyword.executor.instructions, /devecocli docs search/u);
  assert.match(resolvedByKeyword.executor.instructions, /devecocli emulator license accept/u);

  const resolvedByWorkspace = resolveRoleWorkflows({
    manifests: manifests(),
    prompt: '帮我编译一下 entry 模块',
    workspaceEntries: harmonyEntries
  });
  assert.deepEqual(resolvedByWorkspace.executor?.refs, ['deveco-workflows:deveco-cli']);

  const resolvedByExplicitMention = resolveRoleWorkflows({
    manifests: [devecoCliPluginManifest()],
    prompt: '用 $deveco-cli 检查环境'
  });
  assert.deepEqual(resolvedByExplicitMention.executor?.refs, ['deveco-workflows:deveco-cli']);
});

test('resolveWindowsProcessCommand maps bare devecocli/devecocli.cmd to global Node CLI without reading wrappers', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-deveco-win-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const execDir = join(root, 'node-bin');
  const execPath = join(execDir, 'node.exe');
  await mkdir(execDir, { recursive: true });
  await writeFile(execPath, 'not-a-binary');

  const appData = join(root, 'Roaming');
  const missing = await resolveWindowsProcessCommand(
    { command: 'devecocli', args: ['--version'] },
    { platform: 'win32', execPath, homeDir: root, appDataDir: appData }
  );
  assert.deepEqual(missing, { command: 'devecocli', args: ['--version'] });

  const cliEntry = join(appData, 'npm', 'node_modules', '@deveco', 'deveco-cli', 'dist', 'cli.js');
  await mkdir(join(appData, 'npm', 'node_modules', '@deveco', 'deveco-cli', 'dist'), { recursive: true });
  await writeFile(cliEntry, '// fake devecocli\n');

  for (const command of ['devecocli', 'devecocli.cmd', 'DEVECOCLI.CMD']) {
    const resolved = await resolveWindowsProcessCommand(
      { command, args: ['docs', 'search', 'List'] },
      { platform: 'win32', execPath, homeDir: root, appDataDir: appData }
    );
    assert.equal(resolved.command, execPath, command);
    assert.deepEqual(resolved.args, [cliEntry, 'docs', 'search', 'List'], command);
  }

  for (const nonBare of ['C:\\tools\\devecocli.cmd', './devecocli', 'devecocli.ps1', 'devecocli.exe']) {
    const resolved = await resolveWindowsProcessCommand(
      { command: nonBare, args: ['--version'] },
      { platform: 'win32', execPath, homeDir: root, appDataDir: appData }
    );
    assert.deepEqual(resolved, { command: nonBare, args: ['--version'] }, nonBare);
  }

  const nonWin = await resolveWindowsProcessCommand(
    { command: 'devecocli', args: ['--version'] },
    { platform: 'linux', execPath, homeDir: root, appDataDir: appData }
  );
  assert.deepEqual(nonWin, { command: 'devecocli', args: ['--version'] });
});

test('RestrictedWindowsExecutor runs real installed devecocli cleanly and enforces command lease scope', {
  skip: process.platform !== 'win32' || !hostDevecoCliAvailable
}, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-deveco-live-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const monitor = new RuntimeSafetyMonitor({
    workspaceRoot: workspace,
    allowedCommands: ['devecocli', 'node']
  });
  const executor = new RestrictedWindowsExecutor({ monitor });

  // A lease scoped only to `node` must NOT authorize `devecocli` before mapping
  const nodeLease = monitor.issueLease({ capabilities: [CAPABILITIES.SHELL], commands: ['node'] });
  await assert.rejects(
    executor.shell({ command: 'devecocli', args: ['--version'] }, { lease: nodeLease }),
    { code: 'SAFETY_CAPABILITY_DENIED' }
  );

  // Real `devecocli --version` succeeds via `shell: false` Node CLI mapping
  const versionLease = monitor.issueLease({ capabilities: [CAPABILITIES.SHELL], commands: ['devecocli'] });
  const versionRes = await executor.shell({ command: 'devecocli', args: ['--version'], timeoutMs: 20_000 }, { lease: versionLease });
  assert.equal(versionRes.ok, true, versionRes.stderr);
  assert.match(versionRes.stdout, /\d+\.\d+\.\d+/u);

  // Real `devecocli docs catalog --format json` succeeds via `shell: false`
  const docsLease = monitor.issueLease({ capabilities: [CAPABILITIES.SHELL], commands: ['devecocli'] });
  const docsRes = await executor.shell({ command: 'devecocli', args: ['docs', 'catalog', '--format', 'json'], timeoutMs: 20_000 }, { lease: docsLease });
  assert.equal(docsRes.ok, true, docsRes.stderr);
  assert.match(docsRes.stdout, /harmonyos-guides/u);
});

test('classifyReadOnlyDevecoCliCommand accepts only strictly read-only invocations and rejects mutations or streaming', async (t) => {
  for (const [args, operation] of [
    [['--version'], 'devecocli --version'],
    [['-V'], 'devecocli -V'],
    [['--help'], 'devecocli --help'],
    [['help'], 'devecocli help'],
    [['help', 'build'], 'devecocli help'],
    [['docs', 'catalog'], 'devecocli docs catalog'],
    [['docs', 'catalog', '--format', 'json'], 'devecocli docs catalog'],
    [['docs', 'search', 'List', '--catalog', 'harmonyos-guides', '--limit', '5'], 'devecocli docs search'],
    [['docs', 'read', 'harmonyos-guides/application-models/arkts-page-start-overview'], 'devecocli docs read'],
    [['device', 'list'], 'devecocli device list'],
    [['device', 'view', '-t', '127.0.0.1:5555'], 'devecocli device view'],
    [['emulator', 'list'], 'devecocli emulator list'],
    [['emulator', 'image', 'list', '--device-type', 'phone', '--all', '--format', 'json'], 'devecocli emulator image list'],
    [['emulator', 'license', 'view'], 'devecocli emulator license view'],
    [['skills', 'list', '--long'], 'devecocli skills list'],
    [['skills', 'find', 'deveco'], 'devecocli skills find'],
    [['auth', 'status'], 'devecocli auth status'],
    [['auth', 'team', 'list', '--json'], 'devecocli auth team list'],
    [['log', '--crash', '--bundle-name', 'com.example.app', '--tail', '100'], 'devecocli log']
  ]) {
    assert.equal(classifyReadOnlyDevecoCliCommand({ command: 'devecocli', args })?.operation, operation, JSON.stringify(args));
    assert.equal(classifyReadOnlyShellCommand({ command: 'devecocli.cmd', args })?.operation, operation, JSON.stringify(args));
  }

  for (const args of [
    ['build'],
    ['build', 'clean'],
    ['run'],
    ['create', '--app-name', 'MyApp'],
    ['emulator', 'start', 'Phone'],
    ['emulator', 'stop', 'Phone'],
    ['emulator', 'create', 'MyPhone', '--device-type', 'phone', '--os-version', '6.0'],
    ['emulator', 'delete', 'MyPhone'],
    ['emulator', 'image', 'download', '--device-type', 'phone', '--os-version', '6.0'],
    ['emulator', 'image', 'remove', '--device-type', 'phone', '--os-version', '6.0'],
    ['emulator', 'license', 'accept'],
    ['skills', 'add', '--all'],
    ['skills', 'remove', '--skill', 'foo'],
    ['init', '--skill'],
    ['init', '--mcp'],
    ['update'],
    ['serve', 'mcp'],
    ['auth', 'login'],
    ['auth', 'logout'],
    ['log', '--follow', '--level', 'E'],
    ['docs', 'search'],
    ['docs', 'read', 'a', 'b']
  ]) {
    assert.equal(classifyReadOnlyDevecoCliCommand({ command: 'devecocli', args }), undefined, JSON.stringify(args));
  }

  for (const override of [{ command: './devecocli' }, { cwd: '..' }, { env: {} }]) {
    assert.equal(
      classifyReadOnlyDevecoCliCommand({ command: 'devecocli', args: ['docs', 'catalog'], ...override }),
      undefined
    );
  }

  const root = await mkdtemp(join(tmpdir(), 'dda-deveco-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = new ReadonlyWorkspace(root);
  const evidence = await readOnlyCommandDecisionEvidence({
    workspace,
    inspection: classifyReadOnlyShellCommand({ command: 'devecocli', args: ['docs', 'catalog'] })
  });
  assert.equal(evidence?.source, 'host-deveco-argv-and-workspace-preflight');
  assert.equal(JSON.parse(evidence.claim).hostCommandInspection.expectedEffect, 'READ_ONLY');
});

test('buildTestProcessReceipt recognizes devecocli build / hvigorw assembleHap and HarmonyOS artifacts', () => {
  const digest = `sha256:${'b'.repeat(64)}`;
  const hapBuild = buildTestProcessReceipt({
    tool: 'shell.execute',
    request: { command: 'devecocli', args: ['build', '--modules', 'entry'] },
    output: { ok: true, exitCode: 0, cwd: '.', stdout: 'artifact=entry/build/default/outputs/default/entry-default-signed.hap' },
    startedAtMs: 10,
    endedAtMs: 20,
    outputDigest: digest
  });
  assert.equal(hapBuild?.kind, 'BUILD');
  assert.deepEqual(hapBuild?.reportedArtifacts.map((a) => a.path), ['entry/build/default/outputs/default/entry-default-signed.hap']);

  const cleanCmd = buildTestProcessReceipt({
    tool: 'shell.execute',
    request: { command: 'devecocli', args: ['build', 'clean'] },
    output: { ok: true, exitCode: 0, cwd: '.', stdout: 'cleaned' },
    startedAtMs: 10,
    endedAtMs: 20,
    outputDigest: digest
  });
  assert.equal(cleanCmd, undefined);

  const hvigorBuild = buildTestProcessReceipt({
    tool: 'shell.execute',
    request: { command: 'hvigorw', args: ['--mode', 'module', 'assembleHap'] },
    output: { ok: true, exitCode: 0, cwd: '.', stdout: 'built application at: build/outputs/app-release.app' },
    startedAtMs: 10,
    endedAtMs: 20,
    outputDigest: digest
  });
  assert.equal(hvigorBuild?.kind, 'BUILD');
  assert.deepEqual(hvigorBuild?.reportedArtifacts.map((a) => a.path), ['build/outputs/app-release.app']);
});

test('classifyCliFailure diagnoses DevEco CLI license, signing, and device blockers cleanly', () => {
  const license = classifyCliFailure({
    command: 'devecocli.cmd',
    args: ['emulator', 'start', 'Phone'],
    exitCode: 1,
    stderr: 'License agreement must be accepted. Run `devecocli emulator license accept`.'
  });
  assert.equal(license?.category, 'DEVECO_LICENSE_REQUIRED');
  assert.equal(license?.commandKey, 'devecocli:emulator');
  assert.equal(license?.circuitBreakable, true);

  const sign = classifyCliFailure({
    command: 'devecocli',
    args: ['run'],
    exitCode: 1,
    stderr: 'error:install sign info inconsistent'
  });
  assert.equal(sign?.category, 'DEVECO_SIGN_INCONSISTENT');
  assert.match(sign?.hint ?? '', /--uninstall/u);

  const device = classifyCliFailure({
    command: 'devecocli',
    args: ['device', 'view'],
    exitCode: 1,
    stdout: 'No active devices.'
  });
  assert.equal(device?.category, 'DEVECO_DEVICE_SELECTION');
  assert.equal(device?.circuitBreakable, true);

  const tracker = createCliFailureTracker({ circuitBreakThreshold: 2 });
  const first = tracker.observeFailure({ command: 'devecocli', args: ['emulator', 'start', 'Phone'], exitCode: 1, stderr: 'Run devecocli emulator license accept' });
  const second = tracker.observeFailure({ command: 'devecocli', args: ['emulator', 'start', 'Phone'], exitCode: 1, stderr: 'Run devecocli emulator license accept' });
  assert.equal(first?.circuitBroken, false);
  assert.equal(second?.circuitBroken, true);
});

test('deveco-mcp connector template and runtime env policy cover HarmonyOS toolchain safely', () => {
  const tpl = CONNECTOR_TEMPLATES.find((item) => item.templateId === 'deveco-mcp');
  assert.ok(tpl, 'expected deveco-mcp connector template');
  assert.equal(tpl.type, 'mcp');
  assert.equal(tpl.transport, 'stdio');
  assert.equal(tpl.command, 'devecocli');
  assert.deepEqual(tpl.args, ['serve', 'mcp']);
  assert.deepEqual(tpl.readOnlyTools, ['check']);
  assert.equal(tpl.allowWrite, false);

  const env = buildRuntimeEnv({
    DEVECO_HOME: 'C:\\DevEco',
    DEVECO_CLI_STUDIO_PATH: 'C:\\Program Files\\Huawei\\DevEco Studio',
    DEVECO_API_TOKEN: 'secret-should-be-dropped',
    OHOS_SDK_HOME: 'C:\\Sdk',
    OHPM_HOME: 'C:\\ohpm',
    JAVA_HOME: 'C:\\jdk'
  });
  assert.equal(env.DEVECO_HOME, 'C:\\DevEco');
  assert.equal(env.DEVECO_CLI_STUDIO_PATH, 'C:\\Program Files\\Huawei\\DevEco Studio');
  assert.equal(env.OHOS_SDK_HOME, 'C:\\Sdk');
  assert.equal(env.OHPM_HOME, 'C:\\ohpm');
  assert.equal(env.JAVA_HOME, 'C:\\jdk');
  assert.equal(env.DEVECO_API_TOKEN, undefined);
});
