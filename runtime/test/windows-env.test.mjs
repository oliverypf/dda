import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildRegistryEnvSnapshot,
  clearWindowsSystemEnvCache,
  decodeRegistryBuffer,
  expandWindowsEnvPlaceholders,
  mergeWindowsPath,
  parseRegEnvOutput,
  readEnvWithWindowsFallback,
  resolveWindowsSystemEnv,
  syncProcessEnvFromWindowsRegistry
} from '../src/platform/windows-env.mjs';
import {
  CAPABILITIES,
  EXECUTION_MODES,
  RestrictedWindowsExecutor,
  RuntimeSafetyMonitor
} from '../src/safety-executor.mjs';
import { safeEnvironment } from '../src/restricted-windows-executor.mjs';
import { assessRequestRisk, createExplicitLeaseProvider, registerExecutorTools } from '../src/controlled-tools.mjs';
import { ToolRegistry } from '../src/tool-registry.mjs';

test('parses REG_SZ and REG_EXPAND_SZ, expands placeholders, and decodes UTF-8/GB18030', () => {
  const sample = [
    '',
    'HKEY_CURRENT_USER\\Environment',
    '    CARGO_HOME    REG_EXPAND_SZ    %USERPROFILE%\\.cargo',
    '    LLM_BASE_URL    REG_SZ    https://opencode.ai/zen/go/v1',
    '    Path    REG_EXPAND_SZ    %USERPROFILE%\\.cargo\\bin;C:\\Tools\\bin',
    '    IgnoredBinary    REG_BINARY    010203',
    ''
  ].join('\r\n');
  const parsed = parseRegEnvOutput(sample);
  assert.deepEqual(parsed, [
    { name: 'CARGO_HOME', value: '%USERPROFILE%\\.cargo', expand: true },
    { name: 'LLM_BASE_URL', value: 'https://opencode.ai/zen/go/v1', expand: false },
    { name: 'Path', value: '%USERPROFILE%\\.cargo\\bin;C:\\Tools\\bin', expand: true }
  ]);
  assert.equal(
    expandWindowsEnvPlaceholders('%USERPROFILE%\\.cargo;%UNKNOWN%', (k) => (k.toLowerCase() === 'userprofile' ? 'C:\\Users\\Alice' : undefined)),
    'C:\\Users\\Alice\\.cargo;%UNKNOWN%'
  );
  const utf8Text = 'C:\\中文路径\\bin';
  assert.equal(decodeRegistryBuffer(Buffer.from(utf8Text, 'utf8')), utf8Text);
  // GB18030 / GBK bytes for "中文"
  assert.equal(decodeRegistryBuffer(Buffer.from([0xD6, 0xD0, 0xCE, 0xC4])), '中文');
});

test('merges Machine and User registry values and deduplicates Path preserving System32', () => {
  const snapshot = buildRegistryEnvSnapshot(
    [
      { name: 'SHARED', value: 'machine', expand: false },
      { name: 'SystemDrive', value: 'C:', expand: false },
      { name: 'Path', value: 'C:\\Windows\\System32\\;C:\\Tools\\Machine', expand: true }
    ],
    [
      { name: 'shared', value: 'user', expand: false },
      { name: 'CARGO_HOME', value: '%USERPROFILE%\\.cargo', expand: true },
      { name: 'Path', value: '%USERPROFILE%\\.cargo\\bin;C:\\Tools\\Machine', expand: true }
    ],
    { USERPROFILE: 'C:\\Users\\Alice' }
  );
  assert.equal(snapshot.merged.shared, 'user');
  assert.equal(snapshot.merged.SystemDrive, 'C:');
  assert.equal(snapshot.merged.CARGO_HOME, 'C:\\Users\\Alice\\.cargo');
  assert.equal(
    mergeWindowsPath('C:\\Windows\\System32;C:\\Session\\Bin', snapshot.machinePath, snapshot.userPath),
    'C:\\Windows\\System32;C:\\Session\\Bin;C:\\Tools\\Machine;C:\\Users\\Alice\\.cargo\\bin'
  );
});

test('safeEnvironment inherits non-secret vars in both modes, gates secrets by accessMode, and isolates vault & DDA_* keys', () => {
  const baseEnv = {
    PATH: 'C:\\Windows\\System32',
    Path: 'C:\\Windows\\System32;C:\\Extra',
    SystemDrive: 'C:',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    GOPATH: 'D:\\go',
    LLM_BASE_URL: 'https://opencode.ai/zen/go/v1',
    OPENCODE_GO_API_KEY: 'live-os-key',
    VAULT_ONLY_API_KEY: 'vault-secret',
    RAW_TOKEN_VALUE: 'sk-1234567890abcdef1234567890',
    DDA_HOST_INJECTED_SECRET_ENVS: 'VAULT_ONLY_API_KEY',
    DDA_INTERNAL_FLAG: '1',
    DDA_API_KEY: 'internal-key'
  };
  const systemEnv = {
    merged: {
      CARGO_HOME: 'C:\\Users\\Alice\\.cargo',
      REGISTRY_KEY: 'reg-key-val'
    },
    machinePath: 'C:\\Windows\\System32;C:\\Tools\\M',
    userPath: 'C:\\Tools\\U'
  };

  // REQUIRE_APPROVAL inherits non-secret OS & registry vars, drops secrets/vault/DDA_*, no duplicate Path key.
  const controlled = safeEnvironment(undefined, undefined, { baseEnv, systemEnv, accessMode: 'REQUIRE_APPROVAL' });
  assert.equal(controlled.SystemDrive, 'C:');
  assert.equal(controlled['ProgramFiles(x86)'], 'C:\\Program Files (x86)');
  assert.equal(controlled.GOPATH, 'D:\\go');
  assert.equal(controlled.CARGO_HOME, 'C:\\Users\\Alice\\.cargo');
  assert.equal(controlled.LLM_BASE_URL, 'https://opencode.ai/zen/go/v1');
  assert.equal(controlled.OPENCODE_GO_API_KEY, undefined);
  assert.equal(controlled.REGISTRY_KEY, undefined);
  assert.equal(controlled.RAW_TOKEN_VALUE, undefined);
  assert.equal(controlled.VAULT_ONLY_API_KEY, undefined);
  assert.equal(controlled.DDA_INTERNAL_FLAG, undefined);
  assert.equal(controlled.DDA_API_KEY, undefined);
  assert.equal(controlled.DDA_HOST_INJECTED_SECRET_ENVS, undefined);
  const pathKeysControlled = Object.keys(controlled).filter((k) => k.toLowerCase() === 'path');
  assert.equal(pathKeysControlled.length, 1);
  assert.match(controlled[pathKeysControlled[0]], /C:\\Tools\\M/);
  assert.match(controlled[pathKeysControlled[0]], /C:\\Tools\\U/);

  // REQUIRE_APPROVAL with explicit inheritEnv passes OS secret, still blocks vault & DDA_*.
  const selective = safeEnvironment(undefined, undefined, {
    baseEnv,
    systemEnv,
    accessMode: 'REQUIRE_APPROVAL',
    inheritEnv: ['OPENCODE_GO_API_KEY', 'REGISTRY_KEY', 'VAULT_ONLY_API_KEY']
  });
  assert.equal(selective.OPENCODE_GO_API_KEY, 'live-os-key');
  assert.equal(selective.REGISTRY_KEY, 'reg-key-val');
  assert.equal(selective.VAULT_ONLY_API_KEY, undefined);

  // FULL_ACCESS inherits OS & registry secrets automatically, still blocks vault & DDA_*.
  const full = safeEnvironment(undefined, undefined, { baseEnv, systemEnv, accessMode: 'FULL_ACCESS' });
  assert.equal(full.OPENCODE_GO_API_KEY, 'live-os-key');
  assert.equal(full.REGISTRY_KEY, 'reg-key-val');
  assert.equal(full.RAW_TOKEN_VALUE, 'sk-1234567890abcdef1234567890');
  assert.equal(full.VAULT_ONLY_API_KEY, undefined);
  assert.equal(full.DDA_INTERNAL_FLAG, undefined);
  assert.equal(full.DDA_API_KEY, undefined);
  assert.equal(full.DDA_HOST_INJECTED_SECRET_ENVS, undefined);

  // inheritEnv rejects DDA_* names.
  assert.throws(() => safeEnvironment(undefined, undefined, { baseEnv, inheritEnv: ['DDA_PLATFORM'] }), /COMMAND_INVALID/);
});

test('RestrictedWindowsExecutor respects live accessMode and injected registry env for child processes', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'hmcodex-winenv-exec-'));
  let mode = 'REQUIRE_APPROVAL';
  const monitor = new RuntimeSafetyMonitor({
    mode: EXECUTION_MODES.CONTROLLED,
    workspaceRoot: workspace,
    commandAllowlist: ['node'],
    getAccessMode: () => mode
  });
  const executor = new RestrictedWindowsExecutor({
    monitor,
    resolveSystemEnv: async () => ({
      merged: {
        TEST_TOOL_REG_VAR: 'hello-reg',
        TEST_SECRET_REG_API_KEY: 'secret-reg-value'
      }
    })
  });
  const prevVault = process.env.TEST_VAULT_SECRET_API_KEY;
  const prevInjected = process.env.DDA_HOST_INJECTED_SECRET_ENVS;
  process.env.TEST_VAULT_SECRET_API_KEY = 'never-expose';
  process.env.DDA_HOST_INJECTED_SECRET_ENVS = 'TEST_VAULT_SECRET_API_KEY';
  try {
    const script = 'console.log(JSON.stringify({ns:process.env.TEST_TOOL_REG_VAR||null,sec:process.env.TEST_SECRET_REG_API_KEY||null,vault:process.env.TEST_VAULT_SECRET_API_KEY||null}))';
    const lease1 = monitor.issueLease({ capabilities: [CAPABILITIES.SHELL], commands: ['node'] });
    const resControlled = await executor.shell({ command: process.execPath, args: ['-e', script] }, { lease: lease1 });
    assert.equal(resControlled.ok, true);
    assert.deepEqual(JSON.parse(resControlled.stdout.trim()), { ns: 'hello-reg', sec: null, vault: null });

    mode = 'FULL_ACCESS';
    const lease2 = monitor.issueLease({ capabilities: [CAPABILITIES.SHELL], commands: ['node'] });
    const resFull = await executor.shell({ command: process.execPath, args: ['-e', script] }, { lease: lease2 });
    assert.equal(resFull.ok, true);
    assert.deepEqual(JSON.parse(resFull.stdout.trim()), { ns: 'hello-reg', sec: 'secret-reg-value', vault: null });
  } finally {
    if (prevVault === undefined) delete process.env.TEST_VAULT_SECRET_API_KEY;
    else process.env.TEST_VAULT_SECRET_API_KEY = prevVault;
    if (prevInjected === undefined) delete process.env.DDA_HOST_INJECTED_SECRET_ENVS;
    else process.env.DDA_HOST_INJECTED_SECRET_ENVS = prevInjected;
  }
});

test('assessRequestRisk flags DANGEROUS_SECRET_ENV_INHERITANCE in REQUIRE_APPROVAL only', () => {
  const req = { command: 'node', args: ['script.js'], inheritEnv: ['OPENCODE_GO_API_KEY'] };
  const restricted = assessRequestRisk({ capability: CAPABILITIES.SHELL, request: req, accessMode: 'REQUIRE_APPROVAL' });
  assert.ok(restricted.reasons.includes('DANGEROUS_SECRET_ENV_INHERITANCE'));
  const full = assessRequestRisk({ capability: CAPABILITIES.SHELL, request: req, accessMode: 'FULL_ACCESS' });
  assert.equal(full.reasons.includes('DANGEROUS_SECRET_ENV_INHERITANCE'), false);
  const bad = assessRequestRisk({ capability: CAPABILITIES.SHELL, request: { command: 'node', args: ['script.js'], inheritEnv: ['DDA_PLATFORM'] }, accessMode: 'FULL_ACCESS' });
  assert.ok(bad.reasons.includes('COMMAND_INVALID'));
});

test('readEnvWithWindowsFallback and syncProcessEnvFromWindowsRegistry hydrate missing keys without clobbering overrides', async () => {
  clearWindowsSystemEnvCache();
  const targetEnv = { OVERRIDDEN: 'session-val', DDA_PLATFORM: 'windows-desktop' };
  const readRegistry = async () => ({
    machineEntries: [{ name: 'MACHINE_FLAG', value: 'yes', expand: false }],
    userEntries: [
      { name: 'OPENCODE_GO_API_KEY', value: 'from-registry', expand: false },
      { name: 'OVERRIDDEN', value: 'reg-val', expand: false },
      { name: 'DDA_PLATFORM', value: 'evil', expand: false }
    ]
  });
  const value = await readEnvWithWindowsFallback('OPENCODE_GO_API_KEY', targetEnv, { readRegistry, useCache: false });
  assert.equal(value, 'from-registry');
  assert.equal(targetEnv.OPENCODE_GO_API_KEY, 'from-registry');

  await syncProcessEnvFromWindowsRegistry({ env: targetEnv, readRegistry, useCache: false });
  assert.equal(targetEnv.MACHINE_FLAG, 'yes');
  assert.equal(targetEnv.OVERRIDDEN, 'session-val');
  assert.equal(targetEnv.DDA_PLATFORM, 'windows-desktop');

  // Under NODE_TEST_CONTEXT without injected readRegistry, default reader stays hermetic.
  const hermetic = await resolveWindowsSystemEnv({ env: { NODE_TEST_CONTEXT: 'child-v8' } });
  assert.deepEqual(hermetic, { merged: {}, machinePath: undefined, userPath: undefined });
});

test('ToolRegistry shell.execute accepts env as array or object map and passes inheritEnv', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'hmcodex-winenv-registry-'));
  const monitor = new RuntimeSafetyMonitor({
    mode: EXECUTION_MODES.CONTROLLED,
    workspaceRoot: workspace,
    commandAllowlist: ['node'],
    getAccessMode: () => 'FULL_ACCESS'
  });
  const executor = new RestrictedWindowsExecutor({
    monitor,
    resolveSystemEnv: async () => ({ merged: { REG_HINT_FLAG: 'on' } })
  });
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerExecutorTools(registry, executor, {
    leaseProvider: createExplicitLeaseProvider({
      monitor,
      capabilities: [CAPABILITIES.SHELL],
      commands: ['node'],
      getWorkspaceAccessMode: () => 'FULL_ACCESS'
    })
  });
  const script = 'console.log(JSON.stringify({port:process.env.CUSTOM_PORT||null,reg:process.env.REG_HINT_FLAG||null}))';
  const fromArray = await registry.invoke('shell.execute', {
    command: process.execPath,
    args: ['-e', script],
    env: [{ name: 'CUSTOM_PORT', value: '8080' }],
    inheritEnv: ['REG_HINT_FLAG']
  });
  assert.equal(fromArray.ok, true);
  assert.deepEqual(JSON.parse(fromArray.stdout.trim()), { port: '8080', reg: 'on' });

  const fromObject = await registry.invoke('shell.execute', {
    command: process.execPath,
    args: ['-e', script],
    env: { CUSTOM_PORT: '9090' },
    inheritEnv: ['REG_HINT_FLAG']
  });
  assert.equal(fromObject.ok, true);
  assert.deepEqual(JSON.parse(fromObject.stdout.trim()), { port: '9090', reg: 'on' });
});
