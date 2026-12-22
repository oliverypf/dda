import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearWindowsSystemProxyCache,
  parseInternetSettingsRegOutput,
  parsePacProxyDirectives,
  parseWindowsProxyOverride,
  parseWindowsProxyServer,
  resolveWindowsSystemProxyEnv
} from '../src/platform/windows-proxy.mjs';
import {
  CAPABILITIES,
  EXECUTION_MODES,
  RestrictedWindowsExecutor,
  RuntimeSafetyMonitor
} from '../src/safety-executor.mjs';

test('parses Windows Internet Settings registry output for manual and PAC proxies', () => {
  const output = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    172.16.100.2:10808
    ProxyOverride    REG_SZ    localhost;127.*;<local>
    AutoConfigURL    REG_SZ    http://127.0.0.1:10811/pac?t=123456
`;
  assert.deepEqual(parseInternetSettingsRegOutput(output), {
    proxyEnable: 0,
    proxyServer: '172.16.100.2:10808',
    proxyOverride: 'localhost;127.*;<local>',
    autoConfigUrl: 'http://127.0.0.1:10811/pac?t=123456'
  });

  const enabled = parseInternetSettingsRegOutput('    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:10808\n');
  assert.equal(enabled.proxyEnable, 1);
  assert.equal(enabled.proxyServer, '127.0.0.1:10808');
});

test('parses Windows ProxyServer strings and PAC directives safely', () => {
  assert.deepEqual(parseWindowsProxyServer('127.0.0.1:10808'), {
    http: 'http://127.0.0.1:10808',
    https: 'http://127.0.0.1:10808'
  });
  assert.deepEqual(parseWindowsProxyServer('http=127.0.0.1:10809;https=127.0.0.1:10809;socks=127.0.0.1:10808'), {
    http: 'http://127.0.0.1:10809',
    https: 'http://127.0.0.1:10809',
    all: 'socks5h://127.0.0.1:10808'
  });
  assert.deepEqual(parseWindowsProxyServer('http://user:secret@127.0.0.1:10808'), {});

  const pac = `
    var fallback = 'SOCKS5 127.0.0.1:10809; DIRECT;';
    var proxy = 'PROXY 127.0.0.1:10808;DIRECT;';
    function FindProxyForURL(url, host) { return proxy; }
  `;
  assert.deepEqual(parsePacProxyDirectives(pac), [
    { directive: 'PROXY', url: 'http://127.0.0.1:10808' },
    { directive: 'SOCKS5', url: 'socks5h://127.0.0.1:10809' }
  ]);

  assert.equal(
    parseWindowsProxyOverride('localhost;127.*;10.*;<local>'),
    'localhost,127.0.0.1,::1,127.*,10.*'
  );
});

test('resolveWindowsSystemProxyEnv resolves live PAC and manual proxies while skipping dead or explicit env proxies', async () => {
  clearWindowsSystemProxyCache();
  // PAC mode (ProxyEnable=0, AutoConfigURL set) with live loopback proxy.
  const pacEnv = await resolveWindowsSystemProxyEnv({
    platform: 'win32',
    env: {},
    readSettings: async () => ({
      proxyEnable: 0,
      proxyServer: '172.16.100.2:10808',
      proxyOverride: 'localhost;127.*;10.*',
      autoConfigUrl: 'http://127.0.0.1:10811/pac?t=1'
    }),
    fetchPac: async () => "var proxy = 'PROXY 127.0.0.1:10808;DIRECT;';",
    probeTcp: async (host, port) => host === '127.0.0.1' && port === 10808
  });
  assert.equal(pacEnv.HTTP_PROXY, 'http://127.0.0.1:10808');
  assert.equal(pacEnv.HTTPS_PROXY, 'http://127.0.0.1:10808');
  assert.equal(pacEnv.http_proxy, 'http://127.0.0.1:10808');
  assert.equal(pacEnv.https_proxy, 'http://127.0.0.1:10808');
  assert.equal(pacEnv.NO_PROXY, 'localhost,127.0.0.1,::1,127.*,10.*');

  // Stale/dead proxy port must be skipped so direct connections are not broken.
  const deadEnv = await resolveWindowsSystemProxyEnv({
    platform: 'win32',
    env: {},
    readSettings: async () => ({
      proxyEnable: 1,
      proxyServer: '127.0.0.1:19999',
      proxyOverride: '',
      autoConfigUrl: ''
    }),
    probeTcp: async () => false
  });
  assert.deepEqual(deadEnv, {});

  // Explicit env proxy or opt-out flag bypasses Windows system discovery.
  const explicitEnv = await resolveWindowsSystemProxyEnv({
    platform: 'win32',
    env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
    readSettings: async () => { throw new Error('should not query registry'); }
  });
  assert.deepEqual(explicitEnv, {});

  const disabledEnv = await resolveWindowsSystemProxyEnv({
    platform: 'win32',
    env: { DDA_DISABLE_SYSTEM_PROXY: '1' },
    readSettings: async () => { throw new Error('should not query registry'); }
  });
  assert.deepEqual(disabledEnv, {});

  const linuxEnv = await resolveWindowsSystemProxyEnv({
    platform: 'linux',
    env: {},
    readSettings: async () => { throw new Error('should not query registry on linux'); }
  });
  assert.deepEqual(linuxEnv, {});

  // PAC mode with dead PAC HTTP port falls back to live ProxyServer (or loopback 127.0.0.1:<port>).
  const pacDeadServerLive = await resolveWindowsSystemProxyEnv({
    platform: 'win32',
    env: {},
    readSettings: async () => ({
      proxyEnable: 0,
      proxyServer: '172.16.100.2:10808',
      proxyOverride: 'localhost;127.*;<local>',
      autoConfigUrl: 'http://127.0.0.1:10811/pac?t=1'
    }),
    fetchPac: async () => '',
    probeTcp: async (host, port) => host === '172.16.100.2' && port === 10808
  });
  assert.equal(pacDeadServerLive.HTTPS_PROXY, 'http://172.16.100.2:10808');

  const pacDeadLoopbackLive = await resolveWindowsSystemProxyEnv({
    platform: 'win32',
    env: {},
    readSettings: async () => ({
      proxyEnable: 0,
      proxyServer: '172.16.100.2:10808',
      proxyOverride: 'localhost;127.*;<local>',
      autoConfigUrl: 'http://127.0.0.1:10811/pac?t=1'
    }),
    fetchPac: async () => '',
    probeTcp: async (host, port) => host === '127.0.0.1' && port === 10808
  });
  assert.equal(pacDeadLoopbackLive.HTTPS_PROXY, 'http://127.0.0.1:10808');

  // Proxy explicitly disabled (proxyEnable=0 and empty autoConfigUrl) must never use stale ProxyServer.
  const proxyDisabled = await resolveWindowsSystemProxyEnv({
    platform: 'win32',
    env: {},
    readSettings: async () => ({
      proxyEnable: 0,
      proxyServer: '172.16.100.2:10808',
      proxyOverride: '',
      autoConfigUrl: ''
    }),
    probeTcp: async () => true
  });
  assert.deepEqual(proxyDisabled, {});
});

test('RestrictedWindowsExecutor injects resolved system proxy env into child processes when process.env has none', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'hmcodex-system-proxy-exec-'));
  const monitor = new RuntimeSafetyMonitor({
    mode: EXECUTION_MODES.CONTROLLED,
    workspaceRoot: workspace,
    commandAllowlist: ['node']
  });
  const executor = new RestrictedWindowsExecutor({
    monitor,
    resolveSystemProxyEnv: async () => ({
      HTTP_PROXY: 'http://127.0.0.1:10808',
      HTTPS_PROXY: 'http://127.0.0.1:10808',
      http_proxy: 'http://127.0.0.1:10808',
      https_proxy: 'http://127.0.0.1:10808',
      NO_PROXY: 'localhost,127.0.0.1,::1',
      no_proxy: 'localhost,127.0.0.1,::1'
    })
  });
  const prev = {};
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy']) {
    prev[key] = process.env[key];
    delete process.env[key];
  }
  try {
    const lease = monitor.issueLease({ capabilities: [CAPABILITIES.SHELL], commands: ['node'] });
    const result = await executor.shell({
      command: process.execPath,
      args: ['-e', 'console.log(JSON.stringify({http:process.env.HTTP_PROXY||null,https:process.env.HTTPS_PROXY||null,no:process.env.NO_PROXY||null}))']
    }, { lease });
    assert.equal(result.ok, true);
    assert.deepEqual(JSON.parse(result.stdout.trim()), {
      http: 'http://127.0.0.1:10808',
      https: 'http://127.0.0.1:10808',
      no: 'localhost,127.0.0.1,::1'
    });

    // Explicit request.env proxy overrides system proxy auto-injection.
    const lease2 = monitor.issueLease({ capabilities: [CAPABILITIES.SHELL], commands: ['node'] });
    const overrideResult = await executor.shell({
      command: process.execPath,
      args: ['-e', 'console.log(JSON.stringify({http:process.env.HTTP_PROXY||null,https:process.env.HTTPS_PROXY||null}))'],
      env: { HTTPS_PROXY: 'http://127.0.0.1:7890' }
    }, { lease: lease2 });
    assert.equal(overrideResult.ok, true);
    assert.deepEqual(JSON.parse(overrideResult.stdout.trim()), {
      http: null,
      https: 'http://127.0.0.1:7890'
    });
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
