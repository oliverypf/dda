import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const argv = process.argv.slice(2);
const option = (flag, fallback) => {
  const idx = argv.indexOf(flag);
  return idx >= 0 && argv[idx + 1] ? resolve(argv[idx + 1]) : fallback;
};
const noWrite = argv.includes('--no-write');
const s = readFileSync(option('--main', resolve(root, 'src/main.ts')), 'utf8');
const c = readFileSync(option('--styles', resolve(root, 'src/styles.css')), 'utf8');

const checks = {
  'S3-01-six-pages': ['workbench', 'runs', 'workspace', 'memory', 'safety', 'diagnostics'].every(
    (p) => s.includes(`data-page="${p}"`) || (s.includes('data-page="${page}"') && s.includes(`['${p}',`))
  ),
  'S3-01-nav-state': s.includes("hmcodex.activePage") && s.includes("hmcodex.nav"),
  'S3-01-status-shell': s.includes('renderPageStatus') && c.includes('page-status-stale'),
  'S3-02-receipt': s.includes('lastSubmitReceipt') && s.includes('pending') && s.includes('accepted') && s.includes('rejected'),
  'S3-02-next-step': s.includes('runStateNextStep') && s.includes("QUARANTINED: '已隔离，需查看原因并处理治理状态后再发起新任务。'"),
  'S3-04-quarantine-terminal': s.includes("['SUCCEEDED', 'FAILED', 'CANCELLED', 'QUARANTINED']"),
  'S3-03-route-settings': s.includes('renderRoutingSettingsPanel') && s.includes('renderRouteFailureNotice') && !s.includes('data-live-region="route"'),
  'S3-04-approval-workbench': s.includes('renderApprovalCard') && s.includes('workbench-approvals'),
  // Timeline 「技术详情」 UI removed; eventId/sequence/digest stay on timeline items for export/audit.
  'S3-05-timeline-evidence': s.includes('evidenceKind') && s.includes('eventId: event.eventId') && s.includes('eventSequence: event.sequence') && /digest:\s*typeof payload\.digest/.test(s),
  // Top-of-workbench 「命令证据」 panel removed; terminal commands stay on timeline tool steps with terminal evidenceKind.
  'S3-05-terminal-panel': s.includes("evidenceKind: 'terminal'") && s.includes('timeline-tool-step') && !s.includes('data-live-region="evidence"') && !s.includes('evidence-panel'),
  // The 完成报告/质量检查 panels (data-verification-unknown) were removed from the UI; UNKNOWN/ABSTAIN
  // verdicts still map to PENDING (never COMPLETE), and failures surface as a timeline reason line.
  'S3-05-verifier-unknown-not-success': s.includes("payload.status === 'FAIL' ? 'ERROR' : payload.status === 'PASS' ? 'COMPLETE' : 'PENDING'") && s.includes('evidenceKind: VERIFICATION_FAILURE_REASON'),
  'S3-06-runs-page': s.includes('renderRunsPage') && s.includes('runsPage') && s.includes('focus-run'),
  'S3-06-run-focus-persist': s.includes('hmcodex.focusedRunId') && s.includes("localStorage.getItem('hmcodex.focusedRunId')"),
  'S3-06-decision-dag-workbench': s.includes('renderDecisionTrace'),
  'S3-07-workspace-page': s.includes('renderWorkspacePage'),
  'S3-07-memory-page': s.includes('renderMemoryPage') && s.includes('run-dream') && s.includes('start-dream-maintenance'),
  'S3-07-safety-page': s.includes('renderSafetyPage') && s.includes('executionTypeLabel'),
  'S3-07-diagnostics-page': s.includes('renderDiagnosticsPage') && s.includes('run-recovery-check'),
  'S3-09-a11y': c.includes('prefers-reduced-motion') && c.includes('pointer: coarse') && c.includes('prefers-contrast')
};

const missing = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
const payload = { checkedAtMs: Date.now(), total: Object.keys(checks).length, missing, checks };

const artifactDir = resolve(root, '..', 'docs', 'artifacts');
const artifactPath = option('--artifact', resolve(artifactDir, 'WINDOWS_PHASE3_EVIDENCE.json'));
if (!noWrite) {
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(artifactPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
if (!noWrite) process.stdout.write('artifact=' + artifactPath + '\n');
process.exitCode = missing.length ? 1 : 0;

