import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureDesktopDependencies,
  ensureRuntimeDependencies,
  ensureTauriBuildPrerequisites,
  findMissingPackageDependencies,
  findMissingTauriBundleResources,
  findTauriCargoBinInconsistencies
} from './ensure-build-deps.mjs';
import { installRuntimeDependencies } from './install-runtime.mjs';

async function createFakeCheckout(t) {
  const root = await mkdtemp(join(tmpdir(), 'dda-build-deps-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const desktopRoot = join(root, 'desktop');
  const runtimeRoot = join(root, 'runtime');
  const tauriRoot = join(desktopRoot, 'src-tauri');
  await mkdir(tauriRoot, { recursive: true });
  await mkdir(join(runtimeRoot, 'src'), { recursive: true });
  await writeFile(join(desktopRoot, 'package.json'), JSON.stringify({
    name: 'dda-desktop',
    dependencies: { marked: '1.0.0' },
    devDependencies: { '@tauri-apps/cli': '2.0.0', typescript: '5.0.0', vite: '6.0.0' }
  }), 'utf8');
  await writeFile(join(desktopRoot, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3 }), 'utf8');
  await writeFile(join(runtimeRoot, 'package.json'), JSON.stringify({
    name: '@dda/windows-runtime',
    dependencies: { acorn: '8.18.0' }
  }), 'utf8');
  await writeFile(join(tauriRoot, 'tauri.conf.json'), JSON.stringify({
    bundle: {
      resources: {
        '../../runtime/src': 'runtime/src',
        '../../runtime/node_modules': 'runtime/node_modules',
        '../../runtime/package.json': 'runtime/package.json'
      }
    }
  }), 'utf8');
  return { root, desktopRoot, runtimeRoot, tauriRoot };
}

async function populateDesktopNodeModules(desktopRoot) {
  await mkdir(join(desktopRoot, 'node_modules', 'marked'), { recursive: true });
  await mkdir(join(desktopRoot, 'node_modules', '@tauri-apps', 'cli'), { recursive: true });
  await mkdir(join(desktopRoot, 'node_modules', 'typescript', 'bin'), { recursive: true });
  await mkdir(join(desktopRoot, 'node_modules', 'vite', 'bin'), { recursive: true });
  await writeFile(join(desktopRoot, 'node_modules', 'marked', 'package.json'), '{}', 'utf8');
  await writeFile(join(desktopRoot, 'node_modules', '@tauri-apps', 'cli', 'package.json'), '{}', 'utf8');
  await writeFile(join(desktopRoot, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), '', 'utf8');
  await writeFile(join(desktopRoot, 'node_modules', 'typescript', 'package.json'), '{}', 'utf8');
  await writeFile(join(desktopRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '', 'utf8');
  await writeFile(join(desktopRoot, 'node_modules', 'vite', 'package.json'), '{}', 'utf8');
  await writeFile(join(desktopRoot, 'node_modules', 'vite', 'bin', 'vite.js'), '', 'utf8');
}

async function populateRuntimeNodeModules(runtimeRoot) {
  await mkdir(join(runtimeRoot, 'node_modules', 'acorn'), { recursive: true });
  await writeFile(join(runtimeRoot, 'node_modules', 'acorn', 'package.json'), '{}', 'utf8');
}

test('installRuntimeDependencies never spawns npm.cmd directly on Windows', async (t) => {
  const { runtimeRoot } = await createFakeCheckout(t);
  const calls = [];
  const status = await installRuntimeDependencies({
    runtimeRoot,
    platform: process.platform,
    execPath: process.execPath,
    spawn: (command, args, options) => {
      calls.push({ command, args, options });
      return { status: 0 };
    }
  });
  assert.equal(status, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.cwd, runtimeRoot);
  assert.equal(calls[0].options.windowsHide, true);
  assert.doesNotMatch(calls[0].command, /\.cmd$/iu);
  if (process.platform === 'win32') {
    assert.equal(calls[0].command, process.execPath);
    assert.match(calls[0].args[0], /npm-cli\.js$/u);
    assert.deepEqual(calls[0].args.slice(1), ['install', '--omit=dev']);
  } else {
    assert.equal(calls[0].command, 'npm');
    assert.deepEqual(calls[0].args, ['install', '--omit=dev']);
  }
});

test('ensureDesktopDependencies installs missing worktree dependencies via npm ci and falls back to npm install', async (t) => {
  const { desktopRoot } = await createFakeCheckout(t);
  const calls = [];
  let ciAttempted = false;
  const fakeInstall = (command, args, options) => {
    calls.push({ command, args, options });
    if (args.includes('ci') && !ciAttempted) {
      ciAttempted = true;
      return { status: 1 };
    }
    return { status: 0 };
  };
  let installedOnDisk = false;
  const result = await ensureDesktopDependencies({
    desktopRoot,
    resolveCommand: async ({ command, args }) => ({ command, args }),
    spawn: (command, args, options) => {
      const res = fakeInstall(command, args, options);
      if (res.status === 0) installedOnDisk = true;
      return res;
    },
    exists: (path) => {
      if (path.includes('node_modules')) return installedOnDisk;
      return true;
    },
    readText: () => JSON.stringify({
      dependencies: { marked: '1.0.0' },
      devDependencies: { '@tauri-apps/cli': '2.0.0', typescript: '5.0.0', vite: '6.0.0' }
    }),
    log: () => {}
  });
  assert.equal(result.ok, true);
  assert.equal(result.installed, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ['ci', '--no-audit', '--no-fund', '--prefer-offline']);
  assert.deepEqual(calls[1].args, ['install', '--no-audit', '--no-fund', '--prefer-offline']);
});

test('ensureTauriBuildPrerequisites hydrates both desktop and runtime node_modules in a fresh worktree', async (t) => {
  const { desktopRoot, runtimeRoot } = await createFakeCheckout(t);
  assert.ok(findMissingPackageDependencies(desktopRoot, { includeDev: true }).length > 0);
  assert.ok(findMissingPackageDependencies(runtimeRoot, { includeDev: false }).length > 0);
  assert.equal(findMissingTauriBundleResources(desktopRoot).length, 1);

  const calls = [];
  const prereq = await ensureTauriBuildPrerequisites({
    desktopRoot,
    runtimeRoot,
    resolveCommand: async ({ command, args }) => ({ command, args }),
    spawn: (command, args, options) => {
      calls.push({ command, args, cwd: options.cwd });
      return { status: 0 };
    },
    exists: (path) => {
      if (path.startsWith(join(desktopRoot, 'node_modules'))) {
        return calls.some((c) => c.cwd === desktopRoot);
      }
      if (path.startsWith(join(runtimeRoot, 'node_modules'))) {
        return calls.some((c) => c.cwd === runtimeRoot);
      }
      return true;
    },
    log: () => {}
  });
  assert.equal(prereq.ok, true);
  assert.equal(prereq.desktopInstalled, true);
  assert.equal(prereq.runtimeInstalled, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].cwd, desktopRoot);
  assert.equal(calls[1].cwd, runtimeRoot);
  assert.deepEqual(calls[1].args, ['install', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline']);
});

test('ensureTauriBuildPrerequisites is a no-op when desktop and runtime dependencies are present', async (t) => {
  const { desktopRoot, runtimeRoot } = await createFakeCheckout(t);
  await populateDesktopNodeModules(desktopRoot);
  await populateRuntimeNodeModules(runtimeRoot);

  const calls = [];
  const prereq = await ensureTauriBuildPrerequisites({
    desktopRoot,
    runtimeRoot,
    spawn: (...args) => {
      calls.push(args);
      return { status: 0 };
    },
    log: () => {}
  });
  assert.equal(prereq.ok, true);
  assert.equal(prereq.desktopInstalled, false);
  assert.equal(prereq.runtimeInstalled, false);
  assert.deepEqual(calls, []);
});

test('ensureTauriBuildPrerequisites fails fast when a non-dependency bundle resource is missing', async (t) => {
  const { desktopRoot, runtimeRoot, tauriRoot } = await createFakeCheckout(t);
  await populateDesktopNodeModules(desktopRoot);
  await populateRuntimeNodeModules(runtimeRoot);
  await writeFile(join(tauriRoot, 'tauri.conf.json'), JSON.stringify({
    bundle: {
      resources: {
        '../../runtime/node_modules': 'runtime/node_modules',
        '../../runtime/missing-file.json': 'runtime/missing-file.json'
      }
    }
  }), 'utf8');

  const prereq = await ensureTauriBuildPrerequisites({
    desktopRoot,
    runtimeRoot,
    spawn: () => {
      throw new Error('should not spawn npm when dependencies already exist');
    },
    log: () => {}
  });
  assert.equal(prereq.ok, false);
  assert.equal(prereq.reason, 'missing_tauri_bundle_resources');
  assert.deepEqual(prereq.missing, ['../../runtime/missing-file.json']);
});

test('ensureRuntimeDependencies fails cleanly when npm install returns non-zero', async (t) => {
  const { runtimeRoot } = await createFakeCheckout(t);
  const result = await ensureRuntimeDependencies({
    runtimeRoot,
    resolveCommand: async ({ command, args }) => ({ command, args }),
    spawn: () => ({ status: 2 }),
    log: () => {}
  });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 2);
  assert.equal(result.reason, 'runtime_deps_install_failed');
});

test('ensureTauriBuildPrerequisites fails fast on retired src/bin/*.rs sidecar or missing externalBin', async (t) => {
  const { desktopRoot, runtimeRoot, tauriRoot } = await createFakeCheckout(t);
  await populateDesktopNodeModules(desktopRoot);
  await populateRuntimeNodeModules(runtimeRoot);
  await writeFile(join(tauriRoot, 'tauri.conf.json'), JSON.stringify({
    mainBinaryName: 'dda-desktop',
    bundle: { resources: { '../../runtime/node_modules': 'runtime/node_modules' } }
  }), 'utf8');
  await writeFile(join(tauriRoot, 'Cargo.toml'), [
    '[package]',
    'name = "dda-desktop"',
    'autobins = false',
    '',
    '[[bin]]',
    'name = "dda-desktop"',
    'path = "src/main.rs"'
  ].join('\n'), 'utf8');

  assert.deepEqual(findTauriCargoBinInconsistencies(desktopRoot), []);

  // Retired src/bin/openviking-server.rs triggers inconsistency even with autobins = false
  await mkdir(join(tauriRoot, 'src', 'bin'), { recursive: true });
  await writeFile(join(tauriRoot, 'src', 'bin', 'openviking-server.rs'), 'fn main() {}\n', 'utf8');
  const prereq = await ensureTauriBuildPrerequisites({
    desktopRoot,
    runtimeRoot,
    spawn: () => { throw new Error('should not spawn npm'); },
    log: () => {}
  });
  assert.equal(prereq.ok, false);
  assert.equal(prereq.reason, 'tauri_cargo_bin_inconsistency');
  assert.deepEqual(prereq.missing, ['src-tauri/src/bin/openviking-server.rs']);
  assert.equal(prereq.inconsistencies[0].autobinsDisabled, true);

  // Removing src/bin/*.rs and adding a missing externalBin catches the missing binary
  await rm(join(tauriRoot, 'src', 'bin'), { recursive: true, force: true });
  await writeFile(join(tauriRoot, 'tauri.conf.json'), JSON.stringify({
    mainBinaryName: 'dda-desktop',
    bundle: {
      resources: { '../../runtime/node_modules': 'runtime/node_modules' },
      externalBin: ['binaries/openviking-server']
    }
  }), 'utf8');
  const extIssues = findTauriCargoBinInconsistencies(desktopRoot);
  assert.equal(extIssues.length, 1);
  assert.equal(extIssues[0].kind, 'missing_external_bin');
});
