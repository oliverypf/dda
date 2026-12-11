#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const OFFLOOP_ROOT = path.resolve(SCRIPT_DIR, '..');
const TEST_DIR = path.join(OFFLOOP_ROOT, 'test');

const CLASSIC_TEST_RE =
  /^(closed-miss-dayloop-soft-bounded-r1|compose-soft-evidence|compose-soft-footer-contract-r1|compose|dayloop-cli-l1-flags-r1|dayloop-from-miss|dgr-agent-miss-notes-r1|dgr-mid-reject-experience-structure-r1|e2e-soft-dayloop|experience-dedupe-retrieve-r1|experience-isolation|experience-slug-filter-before-dedupe-r1|experience-soft-priors|harness2-experience-inrepo-layout-r1|harness2-meta-vs-agent-harness-adr-r1|harness2-mvploop-smoke-docs-r1|harness2-product-cli-entry-r1|host-note-candidate-promote-r1|host-note-soft-align-pr82-r1|merged-directions-host-note-r1|merged-directions-steal-post-amt-r1|path-anomaly-experience-complete-r1|path-anomaly-experience-consume-r1|poison-loop|probe-l1|propose-diversity-dedupe-r1|propose|soft-contrast-pair|soft-worktree|steal-path-anomaly-candidate-r1|tip-baseline|true-candidate-r1)\.test\.mjs$/;

const testFiles = fs
  .readdirSync(TEST_DIR, { withFileTypes: true })
  .filter((entry) => entry.isFile() && !entry.name.includes('live') && CLASSIC_TEST_RE.test(entry.name))
  .map((entry) => path.join('test', entry.name))
  .sort();

if (testFiles.length === 0) {
  console.error('No matching offloop test files found.');
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...testFiles], {
  cwd: OFFLOOP_ROOT,
  stdio: 'inherit',
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
