import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditUiSpecGaps } from './ui-spec-gap-audit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, 'ui-spec-gap-audit.mjs');

test('ui-spec-gap-audit --strict passes on current workspace and returns PASS for all 5 checks', () => {
  const result = spawnSync(process.execPath, [script, '--strict'], { cwd: resolve(here, '..'), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr ?? result.stdout);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.overall, 'PASS');
  assert.equal(parsed.results.length, 5);
  assert.ok(parsed.results.every((item) => item.status === 'PASS' && item.evidenceComplete === true));
});

test('auditUiSpecGaps reports PARTIAL and missingEvidence when UI test evidence or surface markers are absent', () => {
  const minimalSource = `
    proposed executed verified diff data-diff-state
    Proposal Critique Judge Probe council data-council-kind
    sensitivity conflict supersed memoryVersion memory data-action="memory-action" sensitivity
    export-data supportBundle 导出
    remote workspace diff pending approval revoked lease 恢复 逐项恢复事实
  `;
  const missingTests = auditUiSpecGaps({
    source: minimalSource,
    spec: '## 11. x\n## 18. y',
    testSources: {
      'ui-diagnostics-test.mjs': '',
      'ui-memory-test.mjs': '',
      'ui-functional-test.mjs': ''
    }
  });
  assert.equal(missingTests.overall, 'PARTIAL');
  assert.ok(missingTests.results.every((item) => item.status === 'PARTIAL'));
  assert.ok(missingTests.results.every((item) => Array.isArray(item.missingEvidence) && item.missingEvidence.length > 0));

  const missingSurface = auditUiSpecGaps({
    source: '',
    spec: '## 11. x\n## 18. y',
    testSources: {
      'ui-diagnostics-test.mjs': 'data-council-kind="Judge" data-council-kind="Proposal" data-council-kind="Probe" data-action="export-data" 导出完成 远端状态 待审批 已撤销授权 工作区 就绪',
      'ui-memory-test.mjs': 'select[name="sensitivity"] resolve-conflict supersedesMemoryId',
      'ui-functional-test.mjs': 'data-diff-state="proposed" data-diff-state="executed" data-diff-state="verified"'
    }
  });
  assert.equal(missingSurface.overall, 'PARTIAL');
  assert.ok(missingSurface.results.every((item) => item.status === 'PARTIAL' && item.evidenceComplete === true));
});

test('ui-spec-gap-audit --strict exits 2 when pointed at a directory missing UI test evidence', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-spec-gap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dummyMain = join(dir, 'main.ts');
  await writeFile(dummyMain, '// empty', 'utf8');
  const result = spawnSync(
    process.execPath,
    [script, '--strict', '--main', dummyMain, '--tests-dir', dir],
    { cwd: resolve(here, '..'), encoding: 'utf8' }
  );
  assert.equal(result.status, 2, result.stdout + result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.overall, 'PARTIAL');
});
