import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  acquireBuildLock,
  buildCompileOnlyTauriConfig,
  bumpDesktopInstallerVersion,
  computeDesktopBinaryInputFingerprint,
  computeDesktopFrontendInputFingerprint,
  ensureDesktopFrontendBuilt,
  incrementPatchVersion,
  parseNsisCompression,
  prepareBuildTarget,
  probeExecutableLock,
  replaceWorkspaceBinaryFile,
  resolveCargoBuildTargetDir,
  resolveNativeCrossLinker,
  resolveRustLldLinker,
  runDirectCargoDesktopBuild,
  runFullLocalBuild,
  selectReportedBundleInstallers,
  shouldAutoBumpVersion,
  syncCargoOutputsToWorkspace,
  syncWorkspaceRuntimeMirror
} from './build-full-local.mjs';

test('incrementPatchVersion increments patch segment and rejects invalid semver', () => {
  assert.equal(incrementPatchVersion('0.1.0'), '0.1.1');
  assert.equal(incrementPatchVersion('0.1.9'), '0.1.10');
  assert.equal(incrementPatchVersion('1.2.99'), '1.2.100');
  assert.throws(() => incrementPatchVersion('0.1'), /Unsupported desktop version format/u);
  assert.throws(() => incrementPatchVersion('0.1.0-beta.1'), /Unsupported desktop version format/u);
});

test('shouldAutoBumpVersion only enables auto bump for non-fast installer builds', () => {
  assert.equal(shouldAutoBumpVersion({ bundles: ['nsis'], stageOnly: false, fast: false, argv: ['--bundles', 'nsis'] }), true);
  assert.equal(shouldAutoBumpVersion({ bundles: [], stageOnly: false, fast: false, argv: [] }), false);
  assert.equal(shouldAutoBumpVersion({ bundles: ['nsis'], stageOnly: true, fast: false, argv: ['--bundles', 'nsis'] }), false);
  assert.equal(shouldAutoBumpVersion({ bundles: ['nsis'], stageOnly: false, fast: true, argv: ['--bundles', 'nsis'] }), false);
  assert.equal(shouldAutoBumpVersion({ bundles: ['nsis'], stageOnly: false, fast: false, argv: ['--bundles', 'nsis', '--no-bump-version'] }), false);
});

test('bumpDesktopInstallerVersion updates manifests in sync and supports rollback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-version-bump-'));
  try {
    await mkdir(join(root, 'src-tauri'), { recursive: true });
    const tauriConfPath = join(root, 'src-tauri', 'tauri.conf.json');
    const cargoTomlPath = join(root, 'src-tauri', 'Cargo.toml');
    const packageJsonPath = join(root, 'package.json');
    const packageLockPath = join(root, 'package-lock.json');

    const tauriOriginal = '{\n  "productName": "dda",\n  "version": "0.1.0",\n  "icon": ["a.png", "b.ico"]\n}\n';
    const cargoOriginal = '[package]\nname = "dda-desktop"\nversion = "0.1.0"\n\n[dependencies]\nserde = { version = "1" }\n';
    const pkgOriginal = '{\n  "name": "dda-desktop",\n  "version": "0.1.0"\n}\n';
    const lockOriginal = '{\n  "name": "dda-desktop",\n  "version": "0.1.0",\n  "packages": {\n    "": {\n      "name": "dda-desktop",\n      "version": "0.1.0"\n    },\n    "node_modules/foo": {\n      "version": "0.1.0"\n    }\n  }\n}\n';

    await writeFile(tauriConfPath, tauriOriginal, 'utf8');
    await writeFile(cargoTomlPath, cargoOriginal, 'utf8');
    await writeFile(packageJsonPath, pkgOriginal, 'utf8');
    await writeFile(packageLockPath, lockOriginal, 'utf8');

    const bumped = await bumpDesktopInstallerVersion({ desktopRoot: root });
    assert.equal(bumped.previousVersion, '0.1.0');
    assert.equal(bumped.nextVersion, '0.1.1');

    const tauriAfter = await readFile(tauriConfPath, 'utf8');
    assert.match(tauriAfter, /"version": "0\.1\.1"/u);
    assert.match(tauriAfter, /"icon": \["a\.png", "b\.ico"\]/u);

    const cargoAfter = await readFile(cargoTomlPath, 'utf8');
    assert.match(cargoAfter, /\[package\]\nname = "dda-desktop"\nversion = "0\.1\.1"/u);
    assert.match(cargoAfter, /serde = \{ version = "1" \}/u);

    const pkgAfter = JSON.parse(await readFile(packageJsonPath, 'utf8'));
    assert.equal(pkgAfter.version, '0.1.1');

    const lockAfter = JSON.parse(await readFile(packageLockPath, 'utf8'));
    assert.equal(lockAfter.version, '0.1.1');
    assert.equal(lockAfter.packages[''].version, '0.1.1');
    assert.equal(lockAfter.packages['node_modules/foo'].version, '0.1.0');

    await bumped.rollback();
    assert.equal(await readFile(tauriConfPath, 'utf8'), tauriOriginal);
    assert.equal(await readFile(cargoTomlPath, 'utf8'), cargoOriginal);
    assert.equal(await readFile(packageJsonPath, 'utf8'), pkgOriginal);
    assert.equal(await readFile(packageLockPath, 'utf8'), lockOriginal);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('selectReportedBundleInstallers emits only newly generated installers when present and newest reused otherwise', () => {
  const oldArm64 = {
    path: 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.0_arm64-setup.exe',
    sha256: 'sha256:' + '1'.repeat(64),
    identity: [1, 10, 6776870, 1000, 1000],
    mtimeMs: 1000
  };
  const oldX64 = {
    path: 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.1_x64-setup.exe',
    sha256: 'sha256:' + '2'.repeat(64),
    identity: [1, 11, 8363142, 2000, 2000],
    mtimeMs: 2000
  };
  const newX64 = {
    path: 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.2_x64-setup.exe',
    sha256: 'sha256:' + '3'.repeat(64),
    identity: [1, 12, 8368391, 3000, 3000],
    mtimeMs: 3000
  };

  const before = new Map([
    [oldArm64.path, oldArm64],
    [oldX64.path, oldX64]
  ]);
  const afterWithNew = new Map([
    [oldArm64.path, oldArm64],
    [oldX64.path, oldX64],
    [newX64.path, newX64]
  ]);

  const generatedOnly = selectReportedBundleInstallers(before, afterWithNew);
  assert.deepEqual(
    generatedOnly.map(({ path, disposition }) => ({ path, disposition })),
    [{ path: newX64.path, disposition: 'GENERATED' }]
  );

  const reusedFallback = selectReportedBundleInstallers(before, before);
  assert.deepEqual(
    reusedFallback.map(({ path, disposition }) => ({ path, disposition })),
    [
      { path: oldX64.path, disposition: 'REUSED' },
      { path: oldArm64.path, disposition: 'REUSED' }
    ]
  );
});

test('acquireBuildLock serializes concurrent callers and recovers stale dead-PID locks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-build-lock-test-'));
  const lockPath = join(root, 'target', '.dda-build.lock');
  try {
    const first = await acquireBuildLock({ lockPath, metadata: { profile: 'release' }, pollIntervalMs: 15 });
    const waited = [];
    const secondPromise = acquireBuildLock({
      lockPath,
      metadata: { profile: 'release' },
      pollIntervalMs: 15,
      onWait: (info) => waited.push(info)
    });

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 60));
    assert.equal(waited.length, 1);
    assert.equal(waited[0].holderPid, process.pid);

    await first.release();
    const second = await secondPromise;
    assert.ok(second.waitedMs >= 0);
    await second.release();

    // Dead PID lock should be reclaimed immediately.
    await writeFile(lockPath, JSON.stringify({ version: 1, token: 'dead', pid: 999999, startedAtMs: Date.now() }), 'utf8');
    const reclaimed = await acquireBuildLock({
      lockPath,
      pollIntervalMs: 15,
      isProcessAlive: (pid) => pid !== 999999
    });
    await reclaimed.release();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolveNativeCrossLinker selects Hostarm64 linker on ARM64 Windows when available', () => {
  const workspaceRoot = 'C:\\work\\hmCodex-local';
  const configPath = join(workspaceRoot, '.cargo', 'config.toml');
  const arm64Linker = 'C:\\VS\\bin\\Hostarm64\\x64\\link.exe';
  const x64Linker = 'C:\\VS\\bin\\HostX64\\x64\\link.exe';
  const configContent = `[target.x86_64-pc-windows-msvc]\nlinker = '${x64Linker}'\n`;

  assert.equal(resolveNativeCrossLinker({
    workspaceRoot,
    platform: 'win32',
    arch: 'arm64',
    environment: {},
    exists: (p) => p === configPath || p === arm64Linker,
    readText: () => configContent
  }), arm64Linker);

  // Skip on x64 hosts.
  assert.equal(resolveNativeCrossLinker({
    workspaceRoot,
    platform: 'win32',
    arch: 'x64',
    environment: {},
    exists: () => true,
    readText: () => configContent
  }), undefined);

  // Respect explicit caller env override.
  assert.equal(resolveNativeCrossLinker({
    workspaceRoot,
    platform: 'win32',
    arch: 'arm64',
    environment: { CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER: x64Linker },
    exists: () => true,
    readText: () => configContent
  }), undefined);
});

test('resolveCargoBuildTargetDir prefers explicit CARGO_TARGET_DIR then LocalAppData on Windows', () => {
  const desktopRoot = 'C:\\work\\hmCodex-local\\desktop';
  assert.equal(
    resolveCargoBuildTargetDir({
      desktopRoot,
      platform: 'win32',
      environment: { LOCALAPPDATA: 'C:\\Users\\User\\AppData\\Local' }
    }),
    join('C:\\Users\\User\\AppData\\Local', 'dda', 'cargo-target')
  );
  assert.equal(
    resolveCargoBuildTargetDir({
      desktopRoot,
      platform: 'win32',
      environment: { CARGO_TARGET_DIR: 'C:\\custom\\target', LOCALAPPDATA: 'C:\\Users\\User\\AppData\\Local' }
    }),
    'C:\\custom\\target'
  );
  assert.equal(
    resolveCargoBuildTargetDir({
      desktopRoot,
      platform: 'linux',
      environment: {}
    }),
    join(desktopRoot, 'src-tauri', 'target')
  );
});

test('syncCargoOutputsToWorkspace mirrors exe and newly built installers back to workspace target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-sync-cargo-'));
  try {
    const cargoExe = join(root, 'cargo-target', 'x86_64-pc-windows-msvc', 'release', 'dda-desktop.exe');
    const cargoNsisDir = join(root, 'cargo-target', 'x86_64-pc-windows-msvc', 'release', 'bundle', 'nsis');
    const wsExe = join(root, 'workspace', 'desktop', 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release', 'dda-desktop.exe');
    const wsNsisDir = join(root, 'workspace', 'desktop', 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release', 'bundle', 'nsis');
    await mkdir(cargoNsisDir, { recursive: true });
    await writeFile(cargoExe, 'new-exe', 'utf8');
    await writeFile(join(dirname(cargoExe), 'openviking-server.exe'), 'stale-sidecar', 'utf8');
    await writeFile(join(cargoNsisDir, 'dda_0.1.5_x64-setup.exe'), 'new-installer', 'utf8');

    await syncCargoOutputsToWorkspace({
      cargoSourceExecutable: cargoExe,
      workspaceSourceExecutable: wsExe,
      bundles: ['nsis'],
      compileStartedAtMs: Date.now() - 5000
    });

    assert.equal(await readFile(wsExe, 'utf8'), 'new-exe');
    assert.equal(await readFile(join(wsNsisDir, 'dda_0.1.5_x64-setup.exe'), 'utf8'), 'new-installer');
    await assert.rejects(readFile(join(dirname(wsExe), 'openviking-server.exe')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('prepareBuildTarget retries transient locks before renaming target executable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-prep-retry-'));
  try {
    const target = join(root, 'dda-desktop.exe');
    await writeFile(target, 'current-exe', 'utf8');
    let calls = 0;
    const result = await prepareBuildTarget({
      path: target,
      platform: 'win32',
      retryAttempts: 3,
      retryDelayMs: 5,
      spawn: () => {
        calls += 1;
        return { status: calls < 2 ? 32 : 0 };
      }
    });
    assert.equal(calls, 2);
    assert.equal(result.disposition, 'REUSED_TARGET');
    assert.equal(await readFile(target, 'utf8'), 'current-exe');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('replaceWorkspaceBinaryFile retries transient EBUSY and falls back to rename-aside when persistently locked', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-replace-bin-'));
  try {
    const srcExe = join(root, 'cargo-dda-desktop.exe');
    const dstExe = join(root, 'dda-desktop.exe');
    await writeFile(srcExe, 'fresh-exe-v2', 'utf8');
    await writeFile(dstExe, 'old-exe-v1', 'utf8');

    // Case 1: transient EBUSY clears on second rename attempt without creating a backup.
    let transientCalls = 0;
    const { rename: realRename } = await import('node:fs/promises');
    const transientRes = await replaceWorkspaceBinaryFile(srcExe, dstExe, {
      retryAttempts: 3,
      retryDelayMs: 5,
      renameImpl: async (from, to) => {
        transientCalls += 1;
        if (transientCalls === 1) {
          const err = new Error('EBUSY');
          err.code = 'EBUSY';
          throw err;
        }
        return realRename(from, to);
      }
    });
    assert.equal(transientRes.disposition, 'REPLACED');
    assert.equal(transientCalls, 2);
    assert.equal(await readFile(dstExe, 'utf8'), 'fresh-exe-v2');

    // Case 2: persistent EBUSY renames the locked exe aside and immediately moves the staged binary in.
    await writeFile(srcExe, 'fresh-exe-v3', 'utf8');
    const lockedRes = await replaceWorkspaceBinaryFile(srcExe, dstExe, {
      retryAttempts: 2,
      retryDelayMs: 5,
      now: () => new Date('2026-12-15T08:24:55Z'),
      renameImpl: async (from, to) => {
        if (to === dstExe && from.includes('.sync-')) {
          const current = await readFile(dstExe, 'utf8').catch(() => undefined);
          if (current === 'fresh-exe-v2') {
            const err = new Error('EBUSY');
            err.code = 'EBUSY';
            throw err;
          }
        }
        return realRename(from, to);
      }
    });
    assert.equal(lockedRes.disposition, 'RENAMED_LOCKED_TARGET');
    assert.match(lockedRes.backup, /dda-desktop\.locked-before-20261215082455\.exe$/u);
    assert.equal(await readFile(lockedRes.backup, 'utf8'), 'fresh-exe-v2');
    assert.equal(await readFile(dstExe, 'utf8'), 'fresh-exe-v3');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('parseNsisCompression parses CLI flag and env override and rejects unsupported algorithms', () => {
  assert.equal(parseNsisCompression([], {}), undefined);
  assert.equal(parseNsisCompression(['--compression', 'zlib'], {}), 'zlib');
  assert.equal(parseNsisCompression(['--compression=LZMA'], {}), 'lzma');
  assert.equal(parseNsisCompression([], { DDA_NSIS_COMPRESSION: 'bzip2' }), 'bzip2');
  assert.equal(parseNsisCompression(['--compression=none'], { DDA_NSIS_COMPRESSION: 'lzma' }), 'none');
  assert.throws(() => parseNsisCompression(['--compression=zstd'], {}), /Unsupported NSIS compression/u);
});

test('runFullLocalBuild supports incremental tauri bundle mode and NSIS compression override', () => {
  const desktopRoot = 'C:\\work\\hmCodex\\desktop';
  const spawnCalls = [];
  const spawn = (command, args, options) => {
    spawnCalls.push({ command, args, options });
    return { status: 0 };
  };
  assert.equal(
    runFullLocalBuild({ desktopRoot, environment: {}, spawn, bundleOnly: true, bundles: ['nsis'], compression: 'zlib' }),
    0
  );
  assert.deepEqual(spawnCalls[0].args, [
    join(desktopRoot, 'node_modules/@tauri-apps/cli/tauri.js'),
    'bundle', '--target', 'x86_64-pc-windows-msvc', '--bundles', 'nsis',
    '--config', JSON.stringify({ bundle: { windows: { nsis: { compression: 'zlib' } } } })
  ]);

  assert.equal(
    runFullLocalBuild({ desktopRoot, environment: {}, spawn, bundleOnly: true, bundles: ['msi'], compression: 'zlib' }),
    0
  );
  assert.deepEqual(spawnCalls[1].args, [
    join(desktopRoot, 'node_modules/@tauri-apps/cli/tauri.js'),
    'bundle', '--target', 'x86_64-pc-windows-msvc', '--bundles', 'msi'
  ]);
});

test('syncCargoOutputsToWorkspace skips executable replacement when skipExecutable is true', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-sync-skip-exe-'));
  try {
    const cargoExe = join(root, 'cargo-target', 'x86_64-pc-windows-msvc', 'release', 'dda-desktop.exe');
    const cargoNsisDir = join(root, 'cargo-target', 'x86_64-pc-windows-msvc', 'release', 'bundle', 'nsis');
    const wsExe = join(root, 'workspace', 'desktop', 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release', 'dda-desktop.exe');
    const wsNsisDir = join(root, 'workspace', 'desktop', 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release', 'bundle', 'nsis');
    await mkdir(cargoNsisDir, { recursive: true });
    await mkdir(join(root, 'workspace', 'desktop', 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release'), { recursive: true });
    await writeFile(cargoExe, 'cargo-exe', 'utf8');
    await writeFile(wsExe, 'existing-ws-exe', 'utf8');
    await writeFile(join(cargoNsisDir, 'dda_0.1.11_x64-setup.exe'), 'fresh-installer', 'utf8');

    await syncCargoOutputsToWorkspace({
      cargoSourceExecutable: cargoExe,
      workspaceSourceExecutable: wsExe,
      bundles: ['nsis'],
      compileStartedAtMs: Date.now() - 5000,
      skipExecutable: true
    });

    assert.equal(await readFile(wsExe, 'utf8'), 'existing-ws-exe');
    assert.equal(await readFile(join(wsNsisDir, 'dda_0.1.11_x64-setup.exe'), 'utf8'), 'fresh-installer');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bumpDesktopInstallerVersion with syncCargoToml=false keeps Cargo.toml untouched and preserves binary fingerprint', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-version-nocargo-'));
  try {
    await mkdir(join(root, 'src-tauri', 'src'), { recursive: true });
    await writeFile(join(root, 'src-tauri', 'tauri.conf.json'), '{\n  "productName": "dda",\n  "version": "0.1.12"\n}\n', 'utf8');
    await writeFile(join(root, 'src-tauri', 'Cargo.toml'), '[package]\nname = "dda-desktop"\nversion = "0.1.12"\n', 'utf8');
    await writeFile(join(root, 'src-tauri', 'src', 'lib.rs'), 'pub fn run() {}\n', 'utf8');
    await writeFile(join(root, 'package.json'), '{\n  "name": "dda-desktop",\n  "version": "0.1.12"\n}\n', 'utf8');

    const fpBefore = await computeDesktopBinaryInputFingerprint({ desktopRoot: root, profile: 'release' });
    const bumped = await bumpDesktopInstallerVersion({ desktopRoot: root, syncCargoToml: false });
    assert.equal(bumped.nextVersion, '0.1.13');
    assert.match(await readFile(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'), /"version": "0\.1\.13"/u);
    assert.match(await readFile(join(root, 'src-tauri', 'Cargo.toml'), 'utf8'), /version = "0\.1\.12"/u);

    const fpAfter = await computeDesktopBinaryInputFingerprint({ desktopRoot: root, profile: 'release' });
    assert.equal(fpAfter, fpBefore);

    // Changing actual Rust source must invalidate the fingerprint.
    await writeFile(join(root, 'src-tauri', 'src', 'lib.rs'), 'pub fn run() { /* changed */ }\n', 'utf8');
    const fpChanged = await computeDesktopBinaryInputFingerprint({ desktopRoot: root, profile: 'release' });
    assert.notEqual(fpChanged, fpBefore);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('resolveRustLldLinker locates toolchain rust-lld.exe and honors DDA_USE_MSVC_LINK opt-out', () => {
  const sysroot = 'C:\\Users\\User\\.rustup\\toolchains\\stable-aarch64-pc-windows-msvc';
  const expected = join(sysroot, 'lib', 'rustlib', 'aarch64-pc-windows-msvc', 'bin', 'rust-lld.exe');
  assert.equal(resolveRustLldLinker({
    platform: 'win32',
    arch: 'arm64',
    environment: {},
    spawn: () => ({ status: 0, stdout: `${sysroot}\n` }),
    exists: (p) => p === expected
  }), expected);

  assert.equal(resolveRustLldLinker({
    platform: 'win32',
    arch: 'arm64',
    environment: { DDA_USE_MSVC_LINK: '1' },
    spawn: () => ({ status: 0, stdout: `${sysroot}\n` }),
    exists: () => true
  }), undefined);
});

test('runFullLocalBuild forwards binName, pruned resource overrides, appVersionFile, and CARGO_NET_OFFLINE', () => {
  const desktopRoot = 'C:\\work\\hmCodex\\desktop';
  const spawnCalls = [];
  const spawn = (command, args, options) => {
    spawnCalls.push({ command, args, options });
    return { status: 0 };
  };
  assert.equal(
    runFullLocalBuild({
      desktopRoot,
      environment: {},
      spawn,
      bundles: ['nsis'],
      compression: 'none',
      binName: 'dda-desktop',
      prunedNodeModulesDir: 'C:\\cache\\node_modules',
      appVersionFile: 'C:\\cache\\app-version.txt',
      offline: true
    }),
    0
  );
  assert.deepEqual(spawnCalls[0].args, [
    join(desktopRoot, 'node_modules/@tauri-apps/cli/tauri.js'),
    'build', '--target', 'x86_64-pc-windows-msvc', '--bundles', 'nsis',
    '--config', JSON.stringify({
      bundle: {
        windows: { nsis: { compression: 'none' } },
        resources: {
          '../../runtime/node_modules': null,
          'C:/cache/node_modules': 'runtime/node_modules',
          'C:/cache/app-version.txt': 'app-version.txt'
        }
      }
    }),
    '--', '--bin', 'dda-desktop'
  ]);
  assert.equal(spawnCalls[0].options.env.CARGO_NET_OFFLINE, 'true');
});

test('computeDesktopBinaryInputFingerprint tracks packages/workbench-shared/src while ignoring non-binary workspace files', async () => {
  const wsRoot = await mkdtemp(join(tmpdir(), 'dda-fp-workbench-shared-'));
  try {
    const desktopRoot = join(wsRoot, 'desktop');
    const sharedSrcFile = join(wsRoot, 'packages', 'workbench-shared', 'src', 'main', 'ets', 'model-context-limits.ts');
    const sharedBuildFile = join(wsRoot, 'packages', 'workbench-shared', 'build', 'default', 'module.json');
    const runtimeSrcFile = join(wsRoot, 'runtime', 'src', 'tool-registry.mjs');

    await mkdir(join(desktopRoot, 'src'), { recursive: true });
    await mkdir(join(desktopRoot, 'src-tauri', 'src'), { recursive: true });
    await mkdir(join(wsRoot, 'packages', 'workbench-shared', 'src', 'main', 'ets'), { recursive: true });
    await mkdir(join(wsRoot, 'packages', 'workbench-shared', 'build', 'default'), { recursive: true });
    await mkdir(join(wsRoot, 'runtime', 'src'), { recursive: true });

    await writeFile(join(desktopRoot, 'package.json'), '{\n  "name": "dda-desktop",\n  "version": "0.1.14"\n}\n', 'utf8');
    await writeFile(join(desktopRoot, 'src', 'main.ts'), 'export const ready = true;\n', 'utf8');
    await writeFile(join(desktopRoot, 'src-tauri', 'Cargo.toml'), '[package]\nname = "dda-desktop"\nversion = "0.1.14"\n', 'utf8');
    await writeFile(join(desktopRoot, 'src-tauri', 'tauri.conf.json'), '{\n  "productName": "dda",\n  "version": "0.1.14"\n}\n', 'utf8');
    await writeFile(join(desktopRoot, 'src-tauri', 'src', 'lib.rs'), 'pub fn run() {}\n', 'utf8');
    await writeFile(sharedSrcFile, 'export const DEFAULT_CONTEXT_LIMIT = 128000;\n', 'utf8');
    await writeFile(sharedBuildFile, '{"module":"workbench-shared"}\n', 'utf8');
    await writeFile(runtimeSrcFile, 'export const tools = [];\n', 'utf8');

    const fpDefault = await computeDesktopBinaryInputFingerprint({ desktopRoot, profile: 'release' });
    const fpExplicit = await computeDesktopBinaryInputFingerprint({ desktopRoot, workspaceRoot: wsRoot, profile: 'release' });
    assert.equal(fpDefault, fpExplicit);

    // Non-binary workspace files (HarmonyOS build artifacts and external runtime scripts) must not invalidate the binary fingerprint.
    await writeFile(sharedBuildFile, '{"module":"workbench-shared","updated":true,"extra":"padding"}\n', 'utf8');
    await writeFile(runtimeSrcFile, 'export const tools = ["changed-runtime-entry"];\n', 'utf8');
    const fpAfterIgnoredEdits = await computeDesktopBinaryInputFingerprint({ desktopRoot, profile: 'release' });
    assert.equal(fpAfterIgnoredEdits, fpDefault);

    // Editing shared source imported by desktop/src must invalidate the binary fingerprint.
    await writeFile(sharedSrcFile, 'export const DEFAULT_CONTEXT_LIMIT = 256000; // updated\n', 'utf8');
    const fpAfterSharedEdit = await computeDesktopBinaryInputFingerprint({ desktopRoot, profile: 'release' });
    assert.notEqual(fpAfterSharedEdit, fpDefault);
  } finally {
    await rm(wsRoot, { recursive: true, force: true });
  }
});

test('probeExecutableLock uses native fs open on unlocked files without spawning powershell', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-lock-probe-'));
  try {
    const file = join(root, 'dda-desktop.exe');
    await writeFile(file, 'exe-bytes', 'utf8');
    const result = probeExecutableLock(file, { platform: 'win32' });
    assert.deepEqual(result, { exists: true, locked: false });
    const missing = probeExecutableLock(join(root, 'missing.exe'), { platform: 'win32' });
    assert.deepEqual(missing, { exists: false, locked: false });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('ensureDesktopFrontendBuilt caches dist outside desktop/dist and invalidates on src edits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-fe-cache-'));
  try {
    const desktopRoot = join(root, 'desktop');
    const cacheDir = join(root, 'cargo-target');
    await mkdir(join(desktopRoot, 'src'), { recursive: true });
    await writeFile(join(desktopRoot, 'package.json'), '{"name":"dda-desktop","version":"0.1.14"}\n', 'utf8');
    await writeFile(join(desktopRoot, 'src', 'main.ts'), 'export const v = 1;\n', 'utf8');

    let buildCalls = 0;
    const buildImpl = async ({ desktopRoot: dRoot }) => {
      buildCalls += 1;
      await mkdir(join(dRoot, 'dist', 'assets'), { recursive: true });
      await writeFile(join(dRoot, 'dist', 'index.html'), `<html>v${buildCalls}</html>`, 'utf8');
      await writeFile(join(dRoot, 'dist', 'assets', `index-${buildCalls}.js`), `console.log(${buildCalls});`, 'utf8');
      return { ok: true, exitCode: 0 };
    };

    const first = await ensureDesktopFrontendBuilt({ desktopRoot, workspaceRoot: root, cacheDir, buildImpl });
    assert.equal(first.ok, true);
    assert.equal(first.cacheHit, false);
    assert.equal(buildCalls, 1);

    // Metadata must be written outside desktop/dist so Tauri does not embed it.
    const metaRaw = await readFile(join(cacheDir, '.dda-frontend-fingerprint.json'), 'utf8');
    assert.ok(JSON.parse(metaRaw).inputFingerprint);
    await assert.rejects(readFile(join(desktopRoot, 'dist', '.dda-frontend-fingerprint.json'), 'utf8'), { code: 'ENOENT' });

    const second = await ensureDesktopFrontendBuilt({ desktopRoot, workspaceRoot: root, cacheDir, buildImpl });
    assert.equal(second.ok, true);
    assert.equal(second.cacheHit, true);
    assert.equal(buildCalls, 1);

    // Modifying desktop/src invalidates cache and triggers rebuild.
    await writeFile(join(desktopRoot, 'src', 'main.ts'), 'export const v = 2; // changed\n', 'utf8');
    const fpBefore = first.inputFingerprint;
    const fpAfter = await computeDesktopFrontendInputFingerprint({ desktopRoot, workspaceRoot: root });
    assert.notEqual(fpAfter, fpBefore);
    const third = await ensureDesktopFrontendBuilt({ desktopRoot, workspaceRoot: root, cacheDir, buildImpl });
    assert.equal(third.ok, true);
    assert.equal(third.cacheHit, false);
    assert.equal(buildCalls, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('buildCompileOnlyTauriConfig nulls all bundle.resources keys and runDirectCargoDesktopBuild invokes cargo in src-tauri', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-direct-cargo-'));
  try {
    const desktopRoot = join(root, 'desktop');
    await mkdir(join(desktopRoot, 'src-tauri'), { recursive: true });
    await writeFile(join(desktopRoot, 'src-tauri', 'tauri.conf.json'), JSON.stringify({
      bundle: {
        active: true,
        resources: {
          '../../runtime/src': 'runtime/src',
          '../../runtime/node_modules': 'runtime/node_modules'
        }
      }
    }), 'utf8');

    const tauriConfig = JSON.parse(buildCompileOnlyTauriConfig({ desktopRoot }));
    assert.deepEqual(tauriConfig, {
      build: { beforeBuildCommand: '' },
      bundle: {
        active: false,
        resources: {
          '../../runtime/node_modules': null,
          '../../runtime/src': null
        }
      }
    });

    const spawnCalls = [];
    const spawn = (command, args, options) => {
      spawnCalls.push({ command, args, options });
      return { status: 0 };
    };
    const exitCode = runDirectCargoDesktopBuild({
      desktopRoot,
      workspaceRoot: root,
      environment: {},
      spawn,
      fast: false,
      cargoTargetDir: 'C:\\cache\\cargo-target',
      bins: ['dda-desktop'],
      offline: true
    });
    assert.equal(exitCode, 0);
    assert.equal(spawnCalls[0].command, 'cargo');
    assert.equal(spawnCalls[0].options.cwd, join(desktopRoot, 'src-tauri'));
    assert.deepEqual(spawnCalls[0].args, [
      'build', '--package', 'dda-desktop', '--target', 'x86_64-pc-windows-msvc',
      '--features', 'tauri/custom-protocol', '--release', '--bin', 'dda-desktop'
    ]);
    assert.equal(spawnCalls[0].options.env.CARGO_NET_OFFLINE, 'true');
    assert.equal(spawnCalls[0].options.env.CARGO_TARGET_DIR, 'C:\\cache\\cargo-target');
    assert.equal(spawnCalls[0].options.env.DDA_BUILD_RELEASE_CHANNEL, 'WINDOWS_FULL_LOCAL');
    assert.deepEqual(JSON.parse(spawnCalls[0].options.env.TAURI_CONFIG), tauriConfig);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('syncWorkspaceRuntimeMirror incrementally updates runtime, harness packages, and tauri resources while removing stale files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-runtime-mirror-'));
  try {
    const srcDir = join(root, 'runtime', 'src');
    const profileDir = join(root, 'desktop', 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release');
    const dstExe = join(profileDir, 'dda-desktop.exe');
    const dstRuntimeSrc = join(profileDir, 'runtime', 'src');
    const modelSrcDir = join(root, 'packages', 'harness-model', 'src');
    const coreSrcDir = join(root, 'packages', 'harness-core', 'src');
    const extraSrcDir = join(root, 'packages', 'extra-resource', 'src');
    const tauriDir = join(root, 'desktop', 'src-tauri');

    await mkdir(join(srcDir, 'sub'), { recursive: true });
    await mkdir(modelSrcDir, { recursive: true });
    await mkdir(coreSrcDir, { recursive: true });
    await mkdir(extraSrcDir, { recursive: true });
    await mkdir(tauriDir, { recursive: true });
    await mkdir(join(root, 'runtime', 'node_modules', 'demo'), { recursive: true });
    await writeFile(join(root, 'runtime', 'node_modules', 'demo', 'index.js'), 'export const ok = true;\n', 'utf8');

    await writeFile(join(srcDir, 'a.mjs'), 'export const a = 1;\n', 'utf8');
    await writeFile(join(srcDir, 'sub', 'b.mjs'), 'export const b = 1;\n', 'utf8');
    await writeFile(join(root, 'runtime', 'package.json'), '{"name":"runtime"}\n', 'utf8');
    await writeFile(join(root, 'runtime', 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
    await writeFile(join(root, 'runtime', 'model-config.example.json'), '{"models":[]}\n', 'utf8');
    await writeFile(join(modelSrcDir, 'index.mjs'), 'export const model = 1;\n', 'utf8');
    await writeFile(join(root, 'packages', 'harness-model', 'package.json'), '{"name":"@dda/harness-model"}\n', 'utf8');
    await writeFile(join(coreSrcDir, 'control-kernel.mjs'), 'export const kernel = 1;\n', 'utf8');
    await writeFile(join(root, 'packages', 'harness-core', 'package.json'), '{"name":"@dda/harness-core"}\n', 'utf8');
    await writeFile(join(extraSrcDir, 'extra.mjs'), 'export const extra = 1;\n', 'utf8');
    await writeFile(join(tauriDir, 'tauri.conf.json'), JSON.stringify({
      bundle: {
        resources: {
          '../../packages/harness-model/src': 'packages/harness-model/src',
          '../../packages/harness-model/package.json': 'packages/harness-model/package.json',
          '../../packages/harness-core/src': 'packages/harness-core/src',
          '../../packages/harness-core/package.json': 'packages/harness-core/package.json',
          '../../packages/extra-resource/src': 'packages/extra-resource/src',
          '../../runtime/node_modules': 'runtime/node_modules'
        }
      }
    }), 'utf8');

    assert.equal(await syncWorkspaceRuntimeMirror({ workspaceSourceExecutable: dstExe, workspaceRoot: root }), true);
    assert.equal(await readFile(join(dstRuntimeSrc, 'a.mjs'), 'utf8'), 'export const a = 1;\n');
    assert.equal(await readFile(join(dstRuntimeSrc, 'sub', 'b.mjs'), 'utf8'), 'export const b = 1;\n');
    assert.equal(await readFile(join(profileDir, 'runtime', 'package-lock.json'), 'utf8'), '{"lockfileVersion":3}\n');
    assert.equal(await readFile(join(profileDir, 'runtime', 'model-config.example.json'), 'utf8'), '{"models":[]}\n');
    assert.equal(await readFile(join(profileDir, 'packages', 'harness-model', 'src', 'index.mjs'), 'utf8'), 'export const model = 1;\n');
    assert.equal(await readFile(join(profileDir, 'packages', 'harness-model', 'package.json'), 'utf8'), '{"name":"@dda/harness-model"}\n');
    assert.equal(await readFile(join(profileDir, 'packages', 'harness-core', 'src', 'control-kernel.mjs'), 'utf8'), 'export const kernel = 1;\n');
    assert.equal(await readFile(join(profileDir, 'packages', 'harness-core', 'package.json'), 'utf8'), '{"name":"@dda/harness-core"}\n');
    assert.equal(await readFile(join(profileDir, 'packages', 'extra-resource', 'src', 'extra.mjs'), 'utf8'), 'export const extra = 1;\n');
    assert.equal(await readFile(join(profileDir, 'runtime', 'node_modules', 'demo', 'index.js'), 'utf8'), 'export const ok = true;\n');

    // Add stale files in destination, update sources, and remove deleted files from source.
    await writeFile(join(dstRuntimeSrc, 'stale.mjs'), 'stale', 'utf8');
    await writeFile(join(profileDir, 'packages', 'harness-core', 'src', 'stale-core.mjs'), 'stale', 'utf8');
    await writeFile(join(srcDir, 'a.mjs'), 'export const a = 2; // updated\n', 'utf8');
    await writeFile(join(coreSrcDir, 'control-kernel.mjs'), 'export const kernel = 2; // updated\n', 'utf8');
    await writeFile(join(modelSrcDir, 'index.mjs'), 'export const model = 2; // updated\n', 'utf8');
    await writeFile(join(extraSrcDir, 'extra.mjs'), 'export const extra = 2; // updated\n', 'utf8');
    await rm(join(srcDir, 'sub', 'b.mjs'));

    assert.equal(await syncWorkspaceRuntimeMirror({ workspaceSourceExecutable: dstExe, workspaceRoot: root }), true);
    assert.equal(await readFile(join(dstRuntimeSrc, 'a.mjs'), 'utf8'), 'export const a = 2; // updated\n');
    assert.equal(await readFile(join(profileDir, 'packages', 'harness-core', 'src', 'control-kernel.mjs'), 'utf8'), 'export const kernel = 2; // updated\n');
    assert.equal(await readFile(join(profileDir, 'packages', 'harness-model', 'src', 'index.mjs'), 'utf8'), 'export const model = 2; // updated\n');
    assert.equal(await readFile(join(profileDir, 'packages', 'extra-resource', 'src', 'extra.mjs'), 'utf8'), 'export const extra = 2; // updated\n');
    await assert.rejects(readFile(join(dstRuntimeSrc, 'stale.mjs'), 'utf8'), { code: 'ENOENT' });
    await assert.rejects(readFile(join(profileDir, 'packages', 'harness-core', 'src', 'stale-core.mjs'), 'utf8'), { code: 'ENOENT' });
    await assert.rejects(readFile(join(dstRuntimeSrc, 'sub', 'b.mjs'), 'utf8'), { code: 'ENOENT' });

    const versionFile = join(root, 'app-version.txt');
    await writeFile(versionFile, '0.1.14\n', 'utf8');
    assert.equal(await syncWorkspaceRuntimeMirror({ workspaceSourceExecutable: dstExe, workspaceRoot: root, appVersionFile: versionFile }), true);
    assert.equal(await readFile(join(profileDir, 'app-version.txt'), 'utf8'), '0.1.14\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Cargo.toml disables autobins so openviking-server is never built or bundled by Cargo/Tauri', async () => {
  const manifestPath = fileURLToPath(new URL('../src-tauri/Cargo.toml', import.meta.url));
  const cargoToml = await readFile(manifestPath, 'utf8');
  assert.match(cargoToml, /^\s*autobins\s*=\s*false\s*$/mu);

  // Tauri CLI 2.11.x scans src/bin/*.rs directly even when autobins = false.
  const retiredBinSource = fileURLToPath(new URL('../src-tauri/src/bin/openviking-server.rs', import.meta.url));
  await assert.rejects(readFile(retiredBinSource), { code: 'ENOENT' });

  const meta = spawnSync(
    'cargo',
    ['metadata', '--manifest-path', manifestPath, '--no-deps', '--format-version', '1'],
    { encoding: 'utf8', windowsHide: true }
  );
  if (meta.error) throw meta.error;
  assert.equal(meta.status, 0, meta.stderr);
  const parsed = JSON.parse(meta.stdout);
  const pkg = parsed.packages.find((entry) => entry.name === 'dda-desktop');
  assert.ok(pkg, 'expected dda-desktop package in cargo metadata');
  const binTargets = pkg.targets
    .filter((target) => Array.isArray(target.kind) && target.kind.includes('bin'))
    .map((target) => target.name);
  assert.deepEqual(binTargets, ['dda-desktop']);
});
