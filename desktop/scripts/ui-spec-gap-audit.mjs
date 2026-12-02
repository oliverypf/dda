import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_FILES = ['ui-diagnostics-test.mjs', 'ui-memory-test.mjs', 'ui-functional-test.mjs'];

const CHECKS = [
  {
    id: 'diff-proposed-executed-verified',
    label: 'Diff 分层 proposed/executed/verified',
    patterns: [/proposed/i, /executed/i, /verified/i],
    ui: /diff|变更|差异/i,
    requiredSurface: /data-diff-state|renderWorkspaceDiff/i,
    evidenceChecks: [
      { label: 'proposed diff state assertion', file: 'ui-functional-test.mjs', pattern: /data-diff-state="proposed"/ },
      { label: 'executed diff state assertion', file: 'ui-functional-test.mjs', pattern: /data-diff-state="executed"/ },
      { label: 'verified diff state assertion', file: 'ui-functional-test.mjs', pattern: /data-diff-state="verified"/ }
    ]
  },
  {
    id: 'memory-sensitivity-version-conflict',
    label: 'Memory 敏感性/版本/冲突操作',
    patterns: [/sensitivity/i, /conflict/i, /supersed/i, /memory.*version/i],
    ui: /memory|记忆/i,
    requiredSurface: /data-action="memory-action"[^>]*(?:sensitivity|supersed|conflict)|memoryAction\([^)]*(?:sensitivity|supersed|conflict)/i,
    evidenceChecks: [
      { label: 'sensitivity selector interaction', file: 'ui-memory-test.mjs', pattern: /select\[name="sensitivity"\]/ },
      { label: 'resolve-conflict operation', file: 'ui-memory-test.mjs', pattern: /resolve-conflict/ },
      { label: 'supersedesMemoryId version assertion', file: 'ui-memory-test.mjs', pattern: /supersedesMemoryId/ }
    ]
  },
  {
    id: 'export-flow',
    label: '导出动作与完成反馈',
    patterns: [/export-data/i, /support.?bundle/i],
    ui: /export|导出|support.?bundle/i,
    evidenceChecks: [
      { label: 'export-data click', file: 'ui-diagnostics-test.mjs', pattern: /data-action="export-data"/ },
      { label: 'export completion feedback assertion', file: 'ui-diagnostics-test.mjs', pattern: /导出完成/ }
    ]
  },
  {
    id: 'recovery-detail-page',
    label: '恢复页远端/workspace/approval/lease 详情',
    patterns: [/remote/i, /workspace.*diff/i, /pending.*approval/i, /revoked.*lease/i],
    ui: /恢复|recovery/i,
    requiredSurface: /逐项恢复事实|recovery-details|data-recovery-remote-state/i,
    evidenceChecks: [
      { label: 'remote recovery status assertion', file: 'ui-diagnostics-test.mjs', pattern: /远端状态/ },
      { label: 'pending approvals assertion', file: 'ui-diagnostics-test.mjs', pattern: /待审批/ },
      { label: 'revoked leases assertion', file: 'ui-diagnostics-test.mjs', pattern: /已撤销授权/ },
      { label: 'workspace status assertion', file: 'ui-diagnostics-test.mjs', pattern: /工作区 就绪/ }
    ]
  }
];

export function auditUiSpecGaps({ source, spec, testSources }) {
  const results = CHECKS.map((check) => {
    const sourceHits = check.patterns.filter((pattern) => pattern.test(source)).length;
    const uiHit = check.ui.test(source);
    const surfaceHit = check.requiredSurface ? check.requiredSurface.test(source) : uiHit;
    const missingEvidence = check.evidenceChecks
      .filter((entry) => !entry.pattern.test(testSources[entry.file] ?? ''))
      .map((entry) => `${entry.file}: ${entry.label}`);
    const evidenceComplete = missingEvidence.length === 0;
    const status = sourceHits === check.patterns.length && uiHit && surfaceHit && evidenceComplete ? 'PASS' : 'PARTIAL';
    const item = {
      id: check.id,
      label: check.label,
      status,
      sourceHits,
      required: check.patterns.length,
      uiSurfacePresent: uiHit,
      requiredSurfacePresent: surfaceHit,
      evidenceComplete
    };
    if (missingEvidence.length > 0 || status === 'PARTIAL') {
      item.missingEvidence = missingEvidence.length > 0 ? missingEvidence : ['源码或 UI 表面标记缺失'];
    }
    return item;
  });

  return {
    heuristic: true,
    note: 'Source + UI-test heuristic; PASS requires source markers, UI surface markers, and matching assertions in UI test scripts.',
    generatedAt: new Date().toISOString(),
    spec: spec.includes('## 11.') && spec.includes('## 18.'),
    results,
    overall: results.every((result) => result.status === 'PASS') ? 'PASS' : 'PARTIAL'
  };
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  const argv = process.argv.slice(2);
  const option = (flag, fallback) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && argv[idx + 1] ? resolve(argv[idx + 1]) : fallback;
  };
  const mainPath = option('--main', fileURLToPath(new URL('../src/main.ts', import.meta.url)));
  const specPath = option('--spec', fileURLToPath(new URL('../../docs/UI_UX_SPEC.md', import.meta.url)));
  const testsDir = option('--tests-dir', fileURLToPath(new URL('.', import.meta.url)));
  const [source, spec, ...testContents] = await Promise.all([
    readFile(mainPath, 'utf8'),
    readFile(specPath, 'utf8'),
    ...TEST_FILES.map((name) => readFile(resolve(testsDir, name), 'utf8').catch(() => ''))
  ]);
  const testSources = Object.fromEntries(TEST_FILES.map((name, index) => [name, testContents[index]]));
  const output = auditUiSpecGaps({ source, spec, testSources });
  console.log(JSON.stringify(output, null, 2));
  if (argv.includes('--strict') && output.overall !== 'PASS') process.exitCode = 2;
}
