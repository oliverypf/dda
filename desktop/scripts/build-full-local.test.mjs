import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  bumpDesktopInstallerVersion,
  incrementPatchVersion,
  shouldAutoBumpVersion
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
