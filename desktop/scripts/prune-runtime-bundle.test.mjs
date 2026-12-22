import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  preparePrunedRuntimeNodeModules,
  shouldPruneNodeModulesEntry,
  writeBundledAppVersionFile
} from './prune-runtime-bundle.mjs';

test('shouldPruneNodeModulesEntry excludes non-runtime types, maps, docs, and playwright test runner', () => {
  assert.equal(shouldPruneNodeModulesEntry('@types', true), true);
  assert.equal(shouldPruneNodeModulesEntry('undici-types', true), true);
  assert.equal(shouldPruneNodeModulesEntry('.bin', true), true);
  assert.equal(shouldPruneNodeModulesEntry('playwright/lib', true), true);
  assert.equal(shouldPruneNodeModulesEntry('playwright-core/lib/vite', true), true);
  assert.equal(shouldPruneNodeModulesEntry('zod/src', true), true);
  assert.equal(shouldPruneNodeModulesEntry('foo/tests', true), true);
  assert.equal(shouldPruneNodeModulesEntry('foo/index.d.ts', false), true);
  assert.equal(shouldPruneNodeModulesEntry('foo/index.mjs.map', false), true);
  assert.equal(shouldPruneNodeModulesEntry('foo/README.md', false), true);
  assert.equal(shouldPruneNodeModulesEntry('pptxgenjs/dist/pptxgen.bundle.js', false), true);

  // Keeps real runtime JS/JSON/WASM and package roots.
  assert.equal(shouldPruneNodeModulesEntry('playwright', true), false);
  assert.equal(shouldPruneNodeModulesEntry('playwright/index.mjs', false), false);
  assert.equal(shouldPruneNodeModulesEntry('playwright-core/lib/coreBundle.js', false), false);
  assert.equal(shouldPruneNodeModulesEntry('playwright-core/lib/webp_codec.wasm', false), false);
  assert.equal(shouldPruneNodeModulesEntry('pptxgenjs/dist/pptxgen.es.js', false), false);
  assert.equal(shouldPruneNodeModulesEntry('zod/v4/index.js', false), false);
});

test('preparePrunedRuntimeNodeModules prunes non-runtime files and reuses cache on unchanged inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-prune-test-'));
  try {
    const runtimeRoot = join(root, 'runtime');
    const cacheRoot = join(root, 'cache');
    await mkdir(join(runtimeRoot, 'node_modules', '@types', 'node'), { recursive: true });
    await mkdir(join(runtimeRoot, 'node_modules', 'playwright', 'lib', 'transform'), { recursive: true });
    await mkdir(join(runtimeRoot, 'node_modules', 'foo', 'docs'), { recursive: true });
    await writeFile(join(runtimeRoot, 'package.json'), '{"name":"rt","version":"0.1.0"}\n', 'utf8');
    await writeFile(join(runtimeRoot, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', '@types', 'node', 'index.d.ts'), 'export {};', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'playwright', 'package.json'), '{"name":"playwright"}\n', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'playwright', 'index.mjs'), "export * from 'playwright-core';\n", 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'playwright', 'lib', 'transform', 'babelBundle.js'), 'big', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'foo', 'package.json'), '{"name":"foo"}\n', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'foo', 'index.js'), 'export const x = 1;\n', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'foo', 'index.d.ts'), 'export const x: number;\n', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'foo', 'index.js.map'), '{}', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'foo', 'README.md'), '# foo', 'utf8');
    await writeFile(join(runtimeRoot, 'node_modules', 'foo', 'docs', 'guide.md'), '# guide', 'utf8');

    const first = await preparePrunedRuntimeNodeModules({ runtimeRoot, cacheRoot });
    assert.equal(first.cacheHit, false);
    assert.equal(existsSync(join(first.nodeModulesDir, 'foo', 'index.js')), true);
    assert.equal(existsSync(join(first.nodeModulesDir, 'playwright', 'index.mjs')), true);
    assert.equal(existsSync(join(first.nodeModulesDir, '@types')), false);
    assert.equal(existsSync(join(first.nodeModulesDir, 'playwright', 'lib')), false);
    assert.equal(existsSync(join(first.nodeModulesDir, 'foo', 'index.d.ts')), false);
    assert.equal(existsSync(join(first.nodeModulesDir, 'foo', 'index.js.map')), false);
    assert.equal(existsSync(join(first.nodeModulesDir, 'foo', 'README.md')), false);
    assert.equal(existsSync(join(first.nodeModulesDir, 'foo', 'docs')), false);

    const second = await preparePrunedRuntimeNodeModules({ runtimeRoot, cacheRoot });
    assert.equal(second.cacheHit, true);

    const versionFile = await writeBundledAppVersionFile({ cacheRoot, version: '0.1.99' });
    assert.equal((await readFile(versionFile, 'utf8')).trim(), '0.1.99');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
