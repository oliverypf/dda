import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectPaths } from './windows-path.mjs';

const collectMjsFiles = async (dir, out = []) => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) await collectMjsFiles(fullPath, out);
    else if (entry.name.endsWith('.mjs')) out.push(fullPath);
  }
  return out;
};

const extractRelativeSpecifiers = (acorn, source) => {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const specifiers = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if ((node.type === 'ImportDeclaration'
      || node.type === 'ExportNamedDeclaration'
      || node.type === 'ExportAllDeclaration'
      || node.type === 'ImportExpression')
      && node.source?.type === 'Literal'
      && typeof node.source.value === 'string') {
      specifiers.push(node.source.value);
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value);
    }
  };
  visit(ast);
  return specifiers.filter((spec) => spec.startsWith('./') || spec.startsWith('../'));
};

test('bundled runtime starts from resources without the source checkout', async (t) => {
  const { desktopRoot } = projectPaths(import.meta.url);
  const tauriRoot = join(desktopRoot, 'src-tauri');
  const config = JSON.parse(await readFile(join(tauriRoot, 'tauri.conf.json'), 'utf8'));
  const tempRoot = await realpath(tmpdir());
  const root = await mkdtemp(join(tempRoot, 'dda-bundle-runtime-'));
  t.after(async () => {
    // Only remove the specific temporary directory created by this test.
    assert.equal(dirname(await realpath(root)), tempRoot);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const bundleRoot = join(root, 'bundle');
  await mkdir(bundleRoot);
  // Copy real files according to the installer manifest. Symlinks or imports
  // from the checkout would conceal missing shared packages in the bundle.
  for (const [source, destination] of Object.entries(config.bundle.resources)) {
    const target = resolve(bundleRoot, destination);
    const relativeTarget = relative(bundleRoot, target);
    assert.ok(relativeTarget && !relativeTarget.startsWith('..') && !isAbsolute(relativeTarget));
    await cp(resolve(tauriRoot, source), target, { recursive: true, dereference: true });
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|windir|temp|tmp)$/i.test(key)));
  env.LOCALAPPDATA = join(root, 'user-data');
  env.DDA_PLATFORM = 'windows-desktop';
  const runtimeRoot = join(bundleRoot, 'runtime');

  const acorn = await import(pathToFileURL(join(runtimeRoot, 'node_modules', 'acorn', 'dist', 'acorn.mjs')).href);
  const mjsFiles = await collectMjsFiles(bundleRoot);
  assert.ok(mjsFiles.length > 0, 'expected bundled .mjs files');
  const brokenImports = [];
  for (const file of mjsFiles) {
    const source = await readFile(file, 'utf8');
    for (const spec of extractRelativeSpecifiers(acorn, source)) {
      const target = resolve(dirname(file), spec.split('?')[0]);
      const relToBundle = relative(bundleRoot, target);
      if (!relToBundle || relToBundle.startsWith('..') || isAbsolute(relToBundle) || !existsSync(target)) {
        brokenImports.push(`${relative(bundleRoot, file)} -> ${spec} (resolved: ${relToBundle})`);
      }
    }
  }
  assert.deepEqual(brokenImports, [], `Broken or escaping relative imports in bundle:\n${brokenImports.join('\n')}`);

  const result = spawnSync(process.execPath, [
    join(runtimeRoot, 'src', 'index.mjs'), 'health',
    '--config', join(runtimeRoot, 'model-config.example.json')
  ], {
    cwd: runtimeRoot,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const health = JSON.parse(result.stdout.trim());
  assert.equal(health.ok, true, result.stdout);
  assert.equal(health.config.loaded, true);
  assert.ok(health.plugins.length > 0);

  const lazyImportResult = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    'await import("./src/host/task-orchestrator.mjs"); await import("./src/interrupted-continuation.mjs");'
  ], {
    cwd: runtimeRoot,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 1024 * 1024
  });
  assert.ifError(lazyImportResult.error);
  assert.equal(lazyImportResult.status, 0, lazyImportResult.stderr || lazyImportResult.stdout);
});
