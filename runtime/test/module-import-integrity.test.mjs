import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const collectMjsFiles = (dir) => {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.mjs')) files.push(full);
    }
  };
  walk(dir);
  return files;
};

const extractRelativeSpecifiers = (source, filePath) => {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const specifiers = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration')
      && node.source?.type === 'Literal'
      && typeof node.source.value === 'string') {
      specifiers.push(node.source.value);
    } else if (node.type === 'ImportExpression'
      && node.source?.type === 'Literal'
      && typeof node.source.value === 'string') {
      specifiers.push(node.source.value);
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value);
    }
  };
  visit(ast);
  return specifiers
    .filter((spec) => spec.startsWith('./') || spec.startsWith('../'))
    .map((spec) => ({ file: relative(runtimeRoot, filePath), spec, target: resolve(dirname(filePath), spec.split('?')[0]) }));
};

test('every relative ESM import in runtime/src and runtime/test resolves to an existing file', () => {
  const files = [
    ...collectMjsFiles(join(runtimeRoot, 'src')),
    ...collectMjsFiles(join(runtimeRoot, 'test'))
  ];
  assert.ok(files.length > 0, 'expected runtime source and test files');
  const missing = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const ref of extractRelativeSpecifiers(source, file)) {
      if (!existsSync(ref.target)) {
        missing.push(`${ref.file} -> ${ref.spec}`);
      }
    }
  }
  assert.deepEqual(missing, [], `Broken relative imports found:\n${missing.join('\n')}`);
});

test('every explicit file path referenced in runtime/package.json scripts exists', () => {
  const pkg = JSON.parse(readFileSync(join(runtimeRoot, 'package.json'), 'utf8'));
  const missing = [];
  for (const [scriptName, command] of Object.entries(pkg.scripts ?? {})) {
    if (typeof command !== 'string') continue;
    for (const token of command.split(/\s+/u)) {
      const cleaned = token.replace(/^['"]|['"]$/gu, '');
      if (!/^(?:src|test|scripts)\//u.test(cleaned)) continue;
      if (/[*?[\]{}]/u.test(cleaned)) continue;
      if (!existsSync(join(runtimeRoot, cleaned))) {
        missing.push(`${scriptName}: ${cleaned}`);
      }
    }
  }
  assert.deepEqual(missing, [], `Stale runtime/package.json script targets:\n${missing.join('\n')}`);
});
