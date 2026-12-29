import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTestProcessReceipt, fixedBuildTestReport, formatBuildTestReport, prepareBuildTestVerification, prioritizeBuildArtifacts, recordBuildTestReceipt, requestedBuildTestItems } from '../src/decision/build-test-verification.mjs';
import { createDecisionEngine } from '../src/decision/engine.mjs';

const digest = `sha256:${'a'.repeat(64)}`;
const processReceipt = (tool, request, stdout, extra = {}) => buildTestProcessReceipt({
  tool, request, output: { ok: true, exitCode: 0, cwd: '.', stdout, ...extra }, startedAtMs: 100, endedAtMs: 200, outputDigest: digest
});
const build = () => processReceipt('shell.execute', { command: 'npm', args: ['run', 'build:windows:full-local'] },
  'Built application at: target/dda.exe\nBundling dda.msi (target/dda.msi)\nartifact=target/old.exe');
const observe = async path => ({ path, absolutePath: `/work/${path}`, sizeBytes: 100, modifiedAtMs: path.endsWith('old.exe') ? 99 : 150 });

test('a named build invocation can prove it generated a PPTX without repeating the path', async () => {
  const path = 'docs/dda-project-intro.pptx';
  const declaration = 'DDA_BUILD_ARTIFACT ' + JSON.stringify({ version: 1, path, disposition: 'GENERATED', sha256: digest });
  const command = 'node docs/build-project-pptx.mjs';
  const load = async (cmd, id) => ({ ...await recordBuildTestReceipt(
    processReceipt('shell.execute', { command: cmd }, declaration), id, async () => ({
      path, sizeBytes: 26559, modifiedAtMs: 140, sha256: digest, pptx: { slideCount: 12, entryCount: 35 }
    })), stepId: 'run-build-script' });
  const correct = await load(command, 'build-1');
  const other = await load('node docs/build-other.mjs', 'build-2');
  const statement = 'run-build-script（PASS）**：在工作区根目录执行 `node docs/build-project-pptx.mjs`，退出码 0，生成 PPTX 文件';
  const review = (receipts, text = statement, completedSteps = ['run-build-script']) =>
    prepareBuildTestVerification(text, receipts, { completedSteps });
  const result = review([other, correct]);
  assert.deepEqual(result.claims, []);
  assert.deepEqual(result.checks.map(item => [item.status, item.evidence]), [
    ['PASS', ['build-1', digest, 'build-1-artifact-1']], ['PASS', ['build-1', digest, 'build-1-artifact-1']]
  ]);
  for (const input of [
    { ...correct, artifacts: [] }, other,
    { ...correct, artifacts: correct.artifacts.map(file => ({ ...file, path: 'wrong.zip' })) },
    { ...correct, artifacts: correct.artifacts.map(file => ({ ...file, pptx: undefined })) }
  ]) {
    const incomplete = review([input]);
    assert.equal(incomplete.claims.length, 0);
    assert.ok(incomplete.checks.every(check => check.status === 'UNKNOWN'));
  }
  for (const suffix of [' `docs/wrong.pptx`', ' `docs/wrong.pdf`', ' docs/wrong.pdf', ' “docs/wrong.pdf”']) {
    const wrongPath = review([correct, other], statement + suffix);
    assert.equal(wrongPath.checks[0].status, 'UNKNOWN');
    assert.ok(wrongPath.claims.every(claim => claim.evidence.every(receipt => !receipt.artifacts.length)));
  }
  const semantic = review([correct], statement, []);
  assert.ok(semantic.claims.some(claim => claim.kind === 'BUILD' && claim.evidence[0].artifacts[0].path === path));
  assert.ok(!semantic.checks.some(check => check.status === 'PASS'));
  const otherStep = { ...correct, id: 'later', stepId: 'other-step', endedAtMs: correct.endedAtMs + 1 };
  assert.ok(review([otherStep]).checks.every(check => check.status === 'UNKNOWN'));
  assert.deepEqual(review([correct, otherStep]), review([correct]));
  const genericBuild = review([{ ...correct, artifacts: [{ ...correct.artifacts[0], path: 'dist/output.zip', pptx: undefined }] }, other],
    '构建已通过，执行 `node docs/build-project-pptx.mjs`，交付物亦已准备好。');
  assert.deepEqual(genericBuild.claims.find(claim => claim.kind === 'BUILD').evidence.map(receipt =>
    [receipt.id, receipt.artifacts.map(file => file.path)]), [['build-1', ['dist/output.zip']]]);
  const tests = await recordBuildTestReceipt(processReceipt('test.execute', { command: 'node docs/verify-project-pptx.mjs docs/dda-project-intro.pptx' },
    'DDA_TEST_RESULT {"version":1,"tests":11,"pass":11,"fail":0}'), 'test-1', observe);
  const testStatement = 'verify-pptx-output（PASS）**：执行 `node docs/verify-project-pptx.mjs docs/dda-project-intro.pptx`，退出码 0，11 项检查全部通过：';
  const testConclusion = review([{ ...tests, stepId: 'verify-pptx-output' }], testStatement, ['verify-pptx-output']);
  assert.deepEqual(testConclusion.checks.map(check => check.status), ['PASS']);
});

test('a mixed build and PPTX generation claim cites the file checked against the emitted digest', async () => {
  const path = 'docs/dda-project-intro.pptx';
  const stdout = `DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path, disposition: 'GENERATED', sha256: digest })}`;
  const invocation = processReceipt('shell.execute', { command: 'node docs/build-project-pptx.mjs' }, stdout);
  const receipt = await recordBuildTestReceipt(invocation, 'build-2', async path => ({ ...await observe(path), sha256: digest }));
  const text = '构建（build-pptx，PASS）：执行 `node docs/build-project-pptx.mjs`，退出码 0，生成 `docs/dda-project-intro.pptx`。';
  const report = prepareBuildTestVerification(text, [receipt]);
  assert.deepEqual(report.checks, []);
  assert.deepEqual(report.claims.map(claim => claim.kind), ['ARTIFACT', 'BUILD']);
  for (const claim of report.claims) {
    assert.deepEqual(claim.paths, [path]);
    assert.deepEqual(claim.evidence[0].artifacts.map(file => file.sha256), [digest]);
  }
  const mismatch = await recordBuildTestReceipt(invocation, 'build-3', observe);
  assert.equal(prepareBuildTestVerification(text, [mismatch]).checks[0].code, 'BUILD_ARTIFACT_RECORD_MISSING');
});

test('current build outcome uses the latest identical command while preserving other commands and historical attempts', async () => {
  const receipts = await Promise.all(['build:app', 'build:worker', 'build:app'].map(async (script, i) => {
    const invocation = processReceipt('shell.execute', { command: 'npm', args: ['run', script] }, '',
      { ok: i === 2, exitCode: i === 2 ? 0 : 1 });
    return recordBuildTestReceipt({ ...invocation, endedAtMs: 200 + i }, `build-${i + 1}`, observe);
  }));
  const ids = text => prepareBuildTestVerification(text, receipts).claims[0].evidence.map(receipt => receipt.id).sort();
  assert.deepEqual(ids('本轮的构建与校验结果都已记录为成功。'), ['build-2', 'build-3']);
  assert.deepEqual(ids('第一次构建失败。'), ['build-1', 'build-2', 'build-3']);
  assert.equal(prepareBuildTestVerification('构建退出码 1。', [receipts[0], receipts[2]]).checks[0].code, 'BUILD_TEST_CONCLUSION_CONFLICT');
});

test('checks a complete slide generation statement against independent file and process observations', async () => {
  const path = 'docs/dda-project-intro.pptx';
  const stdout = `DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path, disposition: 'GENERATED', sha256: digest })}`;
  const process = processReceipt('shell.execute', { command: 'node docs/build-project-pptx.mjs' }, stdout);
  const receipt = await recordBuildTestReceipt(process, 'build-1', async () => ({
    path, sizeBytes: 26565, modifiedAtMs: 150, sha256: digest, pptx: { slideCount: 12, entryCount: 35 }
  }));
  const statement = '生成：在工作区根目录执行 `node docs/build-project-pptx.mjs`，exit=0，输出 `docs/dda-project-intro.pptx`（12 页 / 35 个 zip 条目）';
  const check = (text, input = receipt) => prepareBuildTestVerification(text, [input]);
  const exact = check(statement);
  assert.deepEqual(exact.claims, []);
  assert.deepEqual(exact.checks.map(item => [item.status, item.evidence]), [['PASS', ['build-1', digest, 'build-1-artifact-1']]]);
  const withHash = statement.replace('12 页', `26565 字节，sha256=${digest.slice(7)}，12 页`);
  assert.equal(check(withHash).checks[0].status, 'PASS');
  for (const [before, after] of [['exit=0', 'exit=1'], ['12 页', '13 页'], ['35 个', '34 个'],
    ['26565 字节', '26566 字节'], [digest.slice(7), 'b'.repeat(64)]]) {
    assert.equal(check(withHash.replace(before, after)).checks[0].status, 'FAIL', before);
  }
  assert.equal(check(statement.replace(path, 'other.pptx')).checks[0].status, 'UNKNOWN');
  assert.equal(check(statement, { ...receipt, artifacts: receipt.artifacts.map(file => ({ ...file, pptx: undefined })) }).checks[0].status, 'UNKNOWN');
  for (const extra of ['，已发布到公网', '，PowerPoint 打开成功', '，16:9 深色背景']) {
    const partial = check(statement + extra);
    assert.ok(partial.claims.length >= 1, extra);
    assert.deepEqual(partial.checks, []);
  }
  const counts = processReceipt('test.execute', { command: 'node --test' },
    'DDA_TEST_RESULT {"version":1,"tests":11,"pass":11,"fail":0}');
  const verified = await recordBuildTestReceipt(counts, 'test-1', observe);
  const testClaim = '核验：`node --test`，exit=0，11 项检查全部通过，0 项失败';
  assert.equal(check(testClaim, verified).checks[0].status, 'PASS');
  assert.equal(check(testClaim.replace('11 项', '10 项'), verified).checks[0].status, 'FAIL');
});

test('missing support for an extra assertion stays unknown during semantic review', async () => {
  const built = await recordBuildTestReceipt(build(), 'build-1', observe);
  const { claims } = prepareBuildTestVerification('构建成功并已发布到公网。', [built]);
  const engine = createDecisionEngine({ enabled: true, client: { async decide() {
    return { answers: { 'build-test-claim-1': { choice: 'INSUFFICIENT' } } };
  } } });
  const [result] = await engine.judgeBuildTestClaims({ claims, runId: 'unknown' });
  assert.equal(result.status, 'UNKNOWN');
  assert.equal(result.code, 'BUILD_TEST_CLAIM_EVIDENCE_MISSING');
});

test('records real build arguments and links only fresh authorized artifacts to the invocation', async () => {
  const recorded = await recordBuildTestReceipt(build(), 'build-1', observe);
  assert.equal(recorded.command, 'npm');
  assert.deepEqual(recorded.args, ['run', 'build:windows:full-local']);
  assert.equal(recorded.exitCode, 0);
  assert.deepEqual(recorded.artifacts.map(artifact => [artifact.path, artifact.installer]),
    [['target/dda.exe', false], ['target/dda.msi', true]]);
  const report = prepareBuildTestVerification('编译成功。安装包：`target/dda.msi`。已生成 `target/old.exe`。已生成 `/unrelated/dda.exe`。', [recorded]);
  assert.deepEqual(report.claims.map(claim => claim.kind), ['BUILD', 'ARTIFACT']);
  assert.deepEqual(report.claims[1].evidence[0].artifacts.map(artifact => artifact.path), ['target/dda.msi']);
  assert.ok(!Object.hasOwn(report.claims[1].evidence[0].artifacts[0], 'absolutePath'));
  assert.deepEqual(report.checks.map(check => check.code), ['BUILD_ARTIFACT_RECORD_MISSING', 'BUILD_ARTIFACT_RECORD_MISSING']);
});

test('reviews step conclusions only for recorded command types', async () => {
  const missing = prepareBuildTestVerification('构建成功。测试全部通过。', []);
  assert.deepEqual(missing, { claims: [], checks: [] });
  const terminalMissing = await recordBuildTestReceipt({ ...build(), exitCode: null }, 'build-1', observe);
  const testExit = processReceipt('test.execute', { command: 'node --test' }, 'test output without counts');
  assert.deepEqual(testExit.args, ['--test']);
  const noSummary = await recordBuildTestReceipt(testExit, 'test-1', observe);
  assert.deepEqual(prepareBuildTestVerification('历史记录显示 npm run build:exe 失败。', [noSummary]), { claims: [], checks: [] });
  const rustTests = processReceipt('shell.execute', { command: 'cargo test' },
    'test result: ok. 2 passed; 0 failed; 0 ignored\ntest result: ok. 1 passed; 0 failed; 1 ignored');
  assert.deepEqual(rustTests.testCounts, { pass: 3, fail: 0, skipped: 1 });
  const report = prepareBuildTestVerification('构建成功。测试全部通过。测试命令退出码为 0。', [terminalMissing, noSummary]);
  assert.deepEqual(report.checks.map(check => check.code), ['PROCESS_EXIT_RECORD_MISSING', 'TEST_RESULT_RECORD_MISSING']);
  assert.deepEqual(report.claims.map(claim => claim.kind), ['TEST_PROCESS']);
  assert.deepEqual(prepareBuildTestVerification('预计生成 `target/dda.exe`。计划运行测试。尚未运行测试。', []), { claims: [], checks: [] });
});

test('Jev selects a verdict and an existing citation for each eligible conclusion', async () => {
  const built = await recordBuildTestReceipt(build(), 'build-1', observe);
  const failed = processReceipt('test.execute', { command: 'node', args: ['--test', 'suite.mjs'] },
    'TAP version 13\n# tests 4\n# pass 3\n# fail 1\n# skipped 0', { ok: false, exitCode: 1 });
  const tests = await recordBuildTestReceipt(failed, 'test-1', observe);
  const { claims } = prepareBuildTestVerification('编译成功。所有相关测试全部通过。已生成可直接运行的 `target/dda.exe`。', [built, tests]);
  let calls = 0;
  const engine = createDecisionEngine({ enabled: true, client: { async decide({ questions, purpose }) {
    calls++;
    assert.equal(purpose, 'verification');
    assert.equal(questions['build-test-claim-2'].context.evidence[0].testCounts.fail, 1);
    assert.deepEqual(questions['build-test-claim-2'].choices, ['MATCH__test-1', 'CONFLICT__test-1', 'INSUFFICIENT']);
    return { answers: {
      'build-test-claim-1': { choice: 'MATCH__build-1' },
      'build-test-claim-2': { choice: 'CONFLICT__test-1' },
      'build-test-claim-3': { choice: 'MATCH__missing-artifact' }
    } };
  } } });
  const checks = await engine.judgeBuildTestClaims({ claims, runId: 'run-1' });
  assert.deepEqual(checks.map(check => check.status), ['PASS', 'FAIL', 'UNKNOWN']);
  assert.deepEqual(checks[1].evidence, ['test-1', digest]);
  assert.equal(checks[2].code, 'BUILD_TEST_VERIFIER_UNAVAILABLE');
  assert.deepEqual(await engine.judgeBuildTestClaims({ claims: [], runId: 'run-1' }), []);
  assert.equal(calls, 1);
});

test('fixed build results come from the run receipts and requested outcome', async () => {
  const built = await recordBuildTestReceipt(build(), 'build-1', observe);
  const requested = requestedBuildTestItems('编译 exe 并生成安装包。不要运行测试。');
  assert.deepEqual(requested, { build: true, test: false, artifact: true, installer: true });
  const report = fixedBuildTestReport([built], requested);
  assert.deepEqual(report.items.map(item => [item.id, item.status]), [
    ['build-command-result', 'VERIFIED'], ['test-result', 'NOT_REQUESTED'], ['build-artifact-origin', 'VERIFIED']
  ]);
  assert.equal(report.items[0].results[0].exitCode, 0);
  assert.deepEqual(report.items[2].results.map(file => file.path), ['target/dda.msi']);
  assert.equal(prepareBuildTestVerification('现已编完。安装包在 target/dda.msi。', [built]).claims.length, 0);
  const pending = fixedBuildTestReport([{ ...built, artifacts: built.artifacts.filter(file => !file.installer) }], requested);
  assert.equal(pending.items[0].results[0].execution, 'SUCCEEDED');
  assert.equal(pending.items[2].code, 'BUILD_ARTIFACT_RECORD_MISSING');
  assert.equal(fixedBuildTestReport([], requested).items[0].status, 'PENDING');
  assert.equal(fixedBuildTestReport([], requestedBuildTestItems('如何构建和运行测试？')), undefined);
  assert.deepEqual(requestedBuildTestItems('编译 exe，不生成安装包。'), { build: true, test: false, artifact: true, installer: false });
});

test('a structured reuse record requires a matching observed digest before accepting an old file', async () => {
  const stdout = `DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path: 'target/old.exe', disposition: 'REUSED', sha256: digest })}`;
  const produced = processReceipt('shell.execute', { command: 'npm run build' }, stdout);
  const verified = await recordBuildTestReceipt(produced, 'build-1', async path => ({ ...await observe(path), sha256: digest }));
  assert.equal(verified.artifacts[0].disposition, 'REUSED');
  assert.match(fixedBuildTestReport([verified], { artifact: true }).items[2].detail, /本次复用/u);
  const mismatch = await recordBuildTestReceipt(produced, 'build-1', observe);
  assert.deepEqual(mismatch.artifacts, []);
  assert.equal(fixedBuildTestReport([mismatch], { artifact: true }).items[2].status, 'PENDING');
});

test('a complete machine-readable test report carries run counts and the executed suites', async () => {
  const stdout = 'DDA_TEST_RESULT {"version":1,"tests":3,"pass":2,"fail":0,"skipped":1,"suites":["unit.test.mjs"]}';
  const command = { command: 'node --test' };
  const observed = processReceipt('test.execute', command, stdout, { truncated: true });
  const receipt = await recordBuildTestReceipt(observed, 'test-1', observe);
  const report = fixedBuildTestReport([receipt], { test: true });
  assert.equal(report.items[1].status, 'VERIFIED');
  assert.deepEqual(report.items[1].results[0].suites, ['unit.test.mjs']);
  assert.deepEqual(report.items[1].results[0].counts, { tests: 3, pass: 2, fail: 0, skipped: 1, todo: 0 });
  const incorrect = prepareBuildTestVerification('全部 3 项测试通过。测试命令退出码为 1。', [receipt]);
  assert.deepEqual(incorrect.claims, []);
  assert.deepEqual(incorrect.checks.map(check => check.code), ['BUILD_TEST_CONCLUSION_CONFLICT', 'BUILD_TEST_CONCLUSION_CONFLICT']);
  assert.equal(processReceipt('test.execute', command, stdout.replace('"tests":3', '"tests":9')).testCounts, undefined);
});

test('settles wrapped test summaries from receipts and ignores explicit coverage notes', async () => {
  const command = { command: 'node', args: ['--test', 'test/refresh-queue.test.mjs'] };
  const receipt = await recordBuildTestReceipt(processReceipt('test.execute', command,
    'TAP version 13\n# tests 2\n# pass 2\n# fail 0\n# skipped 0'), 'test-queue-1', observe);
  const report = prepareBuildTestVerification(
    '执行完成：src/refresh-queue.mjs 已重写，`node --test test/refresh-queue.test.mjs` 在 `cwd=.` 下退出码 0，2 个测试全部通过（tests 2，pass 2，fail 0，skipped 0，todo 0）。',
    [receipt]
  );
  assert.deepEqual(report.claims, []);
  assert.equal(report.checks[0].status, 'PASS');
  assert.deepEqual(report.checks[0].evidence, ['test-queue-1', digest]);
  const metadata = prepareBuildTestVerification(
    `已修复 \`src/refresh-queue.mjs\`（当前 ${digest}，1545 字节），\`node --test test/refresh-queue.test.mjs\` 退出码 0，2 个测试全部通过、0 失败。`,
    [receipt]
  );
  assert.deepEqual(metadata.claims, []);
  assert.equal(metadata.checks[0].status, 'PASS');
  const compact = prepareBuildTestVerification(
    '结果：`node --test test/refresh-queue.test.mjs` 在 `cwd=.` 下退出码 0，2 个测试全过（tests 2，pass 2，fail 0，skipped 0，todo 0）。',
    [receipt]
  );
  assert.deepEqual(compact.claims, []);
  assert.equal(compact.checks[0].status, 'PASS');
  const reportStyle = prepareBuildTestVerification(
    '本步完成：`src/refresh-queue.mjs` 已修改，`node --test test/refresh-queue.test.mjs`（cwd 为工作区根），退出码 0，tests 2 / pass 2 / fail 0 / skipped 0 / todo 0）。',
    [receipt]
  );
  assert.deepEqual(reportStyle.claims, []);
  assert.equal(reportStyle.checks[0].status, 'PASS');
  const inlineCwd = prepareBuildTestVerification(
    '`src/refresh-queue.mjs` 已改写，`node --test test/refresh-queue.test.mjs` 在 cwd `.` 下退出码 0：2 个测试通过、0 失败',
    [receipt]
  );
  assert.deepEqual(inlineCwd.claims, []);
  assert.equal(inlineCwd.checks[0].status, 'PASS');
  const compactChineseCounts = prepareBuildTestVerification(
    '结果：`node --test test/refresh-queue.test.mjs` 退出码 0，通过 2、失败 0、跳过 0',
    [receipt]
  );
  assert.deepEqual(compactChineseCounts.claims, []);
  assert.equal(compactChineseCounts.checks[0].status, 'PASS');
  const leadingTotal = prepareBuildTestVerification(
    '全部 2 项测试通过。',
    [receipt]
  );
  assert.deepEqual(leadingTotal.claims, []);
  assert.equal(leadingTotal.checks[0].status, 'PASS');
  const timeoutMetadata = prepareBuildTestVerification(
    '验证：`node --test test/refresh-queue.test.mjs`（cwd=`.`，超时 240000ms）退出码 0，tests 2 / pass 2 / fail 0 / skipped 0 / todo 0。',
    [receipt]
  );
  assert.deepEqual(timeoutMetadata.claims, []);
  assert.equal(timeoutMetadata.checks[0].status, 'PASS');
  const semanticTail = prepareBuildTestVerification(
    '验证：`node --test test/refresh-queue.test.mjs`（cwd `.`）退出码 0，tests 2 / pass 2 / fail 0 / skipped 0，两个用例全部通过（同键不重叠、最新修订不丢）。',
    [receipt]
  );
  assert.deepEqual(semanticTail.claims, []);
  assert.equal(semanticTail.checks[0].status, 'PASS');
  const chineseCountTail = prepareBuildTestVerification(
    '验证**：`node --test test/refresh-queue.test.mjs`（cwd `.`）退出码 0，2 个测试通过、0 失败：`a burst during a refresh rebuilds the latest revision once` 与 `a later request on an idle key runs independently`',
    [receipt]
  );
  assert.deepEqual(chineseCountTail.claims, []);
  assert.equal(chineseCountTail.checks[0].status, 'PASS');
  const historical = prepareBuildTestVerification(
    '验证过程：第一次运行测试时退出码为 1，失败项为 heartbeat revision 不一致，据此做了第 2 处改动。',
    [receipt]
  );
  assert.deepEqual(historical, { claims: [], checks: [] });
  const narrative = prepareBuildTestVerification(
    '首个用例 `1,3` 的合并顺序与结果 `feed@1,feed@3` 均通过，idle key 也独立执行。',
    [receipt]
  );
  assert.deepEqual(narrative, { claims: [], checks: [] });
  const note = prepareBuildTestVerification(
    '未验证的部分：测试套件只覆盖两个用例，失败 worker 后仍能继续处理 pending/后续请求。',
    [receipt]
  );
  assert.deepEqual(note, { claims: [], checks: [] });
});

test('current test conclusions select the latest receipt for the same invocation', async () => {
  const command = { command: 'node', args: ['--test', 'test/refresh-queue.test.mjs'] };
  const failed = await recordBuildTestReceipt(processReceipt('test.execute', command,
    'TAP version 13\n# tests 2\n# pass 1\n# fail 1', { ok: false, exitCode: 1 }), 'test-queue-old', observe);
  const passed = await recordBuildTestReceipt(processReceipt('test.execute', command,
    'TAP version 13\n# tests 2\n# pass 2\n# fail 0'), 'test-queue-new', observe);
  const report = prepareBuildTestVerification(
    '已修复，`node --test test/refresh-queue.test.mjs` 退出码 0，tests 2，pass 2，fail 0。',
    [{ ...failed, endedAtMs: 100 }, { ...passed, endedAtMs: 200 }]
  );
  assert.deepEqual(report.claims, []);
  assert.equal(report.checks[0].status, 'PASS');
  assert.deepEqual(report.checks[0].evidence, ['test-queue-new', digest]);
});

test('an unavailable semantic verifier keeps the claim unknown but cites its receipts', async () => {
  const receipt = await recordBuildTestReceipt(build(), 'build-unknown-1', observe);
  const engine = createDecisionEngine({ enabled: false });
  const [result] = await engine.judgeBuildTestClaims({ claims: [{
    id: 'build-test-claim-1', statement: '构建成功并已发布到公网', kind: 'BUILD', evidence: [receipt],
    remainingFields: ['发布范围']
  }], runId: 'unknown' });
  assert.equal(result.status, 'UNKNOWN');
  assert.equal(result.code, 'BUILD_TEST_VERIFIER_UNAVAILABLE');
  assert.deepEqual(result.evidence, ['build-unknown-1', digest, 'build-unknown-1-artifact-1', 'build-unknown-1-artifact-2']);
  assert.deepEqual(result.remainingFields, ['发布范围']);
});


test('reconciles generated document, script receipt and step heading without accepting an unobserved binary', () => {
  const path = 'dda-overview.pptx';
  const hash = 'sha256:' + 'a'.repeat(64);
  const file = { id: 'build-1-artifact-1', path, sha256: hash, sizeBytes: 93660, disposition: 'GENERATED', pptx: { slideCount: 5, entryCount: 40 } };
  const receipt = { id: 'build-1', kind: 'BUILD', command: 'node', args: ['build-dda-overview.mjs'], stepId: 'build-pptx', exitCode: 0, artifacts: [file] };
  const options = { currentStepId: 'build-pptx', actions: [{ name: 'file.write', state: 'SUCCEEDED', path: 'build-dda-overview.mjs', contentDigest: hash }] };
  const text = 'build-pptx 步骤已完成，证据如下：\n生成脚本：`build-dda-overview.mjs`（file.write 成功，内容摘要 ' + hash + '）\n产物：`dda-overview.pptx`，大小 93660 字节，文件摘要 ' + hash;
  const header = '✅ 目标达成——`dda-overview.pptx` 已生成并验证：';
  const host = { path, digest: hash };
  const summary = (receipts, facts) => prepareBuildTestVerification(header, receipts, facts).checks[0]?.status;
  assert.equal(summary([receipt], { verifiedFiles: [host] }), 'PASS');
  assert.equal(summary([], { verifiedFiles: [host], previousGeneratedFiles: [host] }), 'PASS');
  assert.equal(summary([receipt], {}), 'UNKNOWN');
  assert.equal(summary([], { verifiedFiles: [host] }), 'UNKNOWN');
  assert.equal(summary([receipt], { verifiedFiles: [{ path, digest: 'sha256:' + 'b'.repeat(64) }] }), 'UNKNOWN');
  assert.equal(summary([receipt], { verifiedFiles: [{ path: 'elsewhere/' + path, digest: hash }] }), 'UNKNOWN');
  const review = prepareBuildTestVerification(text, [receipt], options);
  assert.deepEqual(review.claims, []);
  assert.deepEqual(review.checks.map(c => c.status), ['PASS', 'PASS']);
  assert.ok(prepareBuildTestVerification(text.replace('93660', '93661'), [receipt], options).checks.some(c => c.status === 'FAIL'));
  assert.ok(prepareBuildTestVerification(text.replace('dda-overview.pptx`', 'output.exe`'), [receipt], options).checks.some(c => c.code === 'BUILD_ARTIFACT_RECORD_MISSING'));
});


test('checks independently recorded shell fields and grouped document measurements; extra assertions stay open', async () => {
  const hash = 'sha256:' + '6'.repeat(64);
  const stdout = 'OK: dda-overview.pptx written';
  const receipt = { ...processReceipt('shell.execute', { command: 'node', args: ['build-dda-overview.mjs'], cwd: '.' }, stdout,
    { stderr: '', durationMs: 1162, lease: 'lease-1b8c76b0', truncated: false }), id: 'build-1', stepId: 'build-pptx', stepAttempt: 1,
    artifacts: [{ path: 'dda-overview.pptx', sha256: hash, sizeBytes: 106922, disposition: 'GENERATED', id: 'ppt', pptx: { slideCount: 5, entryCount: 55 } }] };
  const command = '运行命令：`node build-dda-overview.mjs`（cwd=`.`，lease-1b8c76b0），退出码 0，stderr 为空，输出 "OK: dda-overview.pptx written"，耗时 1162ms，一次成功';
  const artifact = '产物：`dda-overview.pptx`，106,922 字节，' + hash + '，PPTX 结构检查显示 5 页、55 个 ZIP 条目';
  const review = (text, receipts = [receipt]) => prepareBuildTestVerification(text, receipts);
  for (const text of [command, artifact]) {
    assert.deepEqual(review(text).claims, []);
    assert.deepEqual(review(text).checks.map(c => c.status), ['PASS']);
  }
  assert.deepEqual(review('build-pptx 步骤已完成，无需修复重跑'), { claims: [], checks: [] });
  for (const [before, after] of [['1162ms', '1163ms'], ['lease-1b8c76b0', 'lease-12345678'], ['OK:', 'BAD:']]) {
    assert.equal(review(command.replace(before, after)).checks[0].status, 'FAIL');
  }
  assert.equal(review(artifact.replace('106,922', '106,923')).checks[0].status, 'FAIL');
  assert.equal(review(command, [receipt, { ...receipt, id: 'build-2', endedAtMs: receipt.endedAtMs + 1 }]).checks[0].status, 'FAIL');
  assert.deepEqual(review(command + '，用户已经验收').claims[0].remainingFields, ['用户已经验收']);
});


test('does not turn deferred validation process notes into build claims', () => {
  const receipt = { id: 'build-deck-1', stepId: 'build-deck-direct', kind: 'BUILD', command: 'node',
    args: ['docs/build-project-pptx.mjs'], cwd: '.', exitCode: 0, outputDigest: 'sha256:' + '1'.repeat(64),
    artifacts: [{ id: 'build-deck-1-artifact-1', path: 'docs/dda-project-intro.pptx',
      sha256: 'sha256:' + '2'.repeat(64), sizeBytes: 26565, disposition: 'GENERATED', pptx: { slideCount: 12, entryCount: 35 } }] };
  const report = prepareBuildTestVerification('我只完成了构建这一步，核验步骤留给后续调度。', [receipt], { currentStepId: 'build-deck-direct' });
  assert.deepEqual(report, { claims: [], checks: [] });
});

test('verifies each process field in the reported Chinese command summary', () => {
  const text = '命令：`node build-dda-overview.mjs`，工作目录 `.`，退出码 `0`，stdout 为 `OK: dda-overview.pptx written`，无报错、无超时';
  const command = { command: 'node', args: ['build-dda-overview.mjs'], cwd: '.' };
  const receipt = { ...processReceipt('shell.execute', command, 'OK: dda-overview.pptx written\n', {
    stderr: '', timedOut: false, aborted: false, truncated: false
  }), id: 'build-1', artifacts: [] };
  const review = (body = text, changes = {}) => prepareBuildTestVerification(body, [{ ...receipt, ...changes }]);
  assert.deepEqual(review().checks.map(c => c.status), ['PASS']);
  for (const changes of [{ exitCode: 1 }, { stderrEmpty: false }, { timedOut: true }, { aborted: true }, { signal: 'SIGTERM' }]) {
    assert.equal(review(text, changes).checks[0].status, 'FAIL');
  }
  for (const [from, to] of [['build-dda-overview', 'build-other'], ['`.`', '`tmp`'], ['`0`', '`1`'], ['OK:', 'ok:']]) {
    assert.equal(review(text.replace(from, to)).checks[0].status, 'FAIL');
  }
  const other = { ...receipt, ...processReceipt('shell.execute', { command: 'node build-other.mjs' }, 'unrelated'), id: 'build-2' };
  assert.deepEqual(prepareBuildTestVerification(text, [other, receipt]).checks.map(c => c.status), ['PASS']);
  assert.match(review(text, { cwd: undefined }).checks[0].message, /缺少工作目录/u);
  const incomplete = review(text, { stdoutTextDigest: undefined, stderrEmpty: undefined, timedOut: undefined, aborted: undefined }).checks[0];
  assert.equal(incomplete.status, 'UNKNOWN');
  for (const label of ['标准输出', '标准错误', '进程超时', '进程中止']) assert.ok(incomplete.message.includes(label));
  const partial = review(text + '，说明整体业务已经恢复');
  assert.deepEqual(partial.claims[0].remainingFields, ['说明整体业务已经恢复']);
});

test('recognizes package manager build and test invocations with leading options like --prefix', async () => {
  const exePath = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe';
  const stdout = `DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path: exePath, disposition: 'GENERATED', sha256: digest })}`;
  const prefixed = processReceipt('shell.execute', {
    command: 'npm', args: ['--prefix', 'desktop', 'run', 'build:windows:full-local'], cwd: '.'
  }, stdout);
  assert.equal(prefixed?.kind, 'BUILD');
  assert.deepEqual(prefixed.args, ['--prefix', 'desktop', 'run', 'build:windows:full-local']);
  const receipt = await recordBuildTestReceipt(prefixed, 'build-prefix-1', async path => ({ ...await observe(path), sha256: digest }));
  assert.equal(Object.hasOwn(receipt, 'artifactCwd'), false);
  const requested = requestedBuildTestItems('编译exe');
  const report = fixedBuildTestReport([receipt], requested);
  assert.deepEqual(report.pending, []);
  assert.deepEqual(report.items.map(item => [item.id, item.status]), [
    ['build-command-result', 'VERIFIED'], ['test-result', 'NOT_REQUESTED'], ['build-artifact-origin', 'VERIFIED']
  ]);

  const cases = [
    [['npm', ['--prefix=desktop', 'run', 'build:windows:full-local']], 'BUILD'],
    [['npm', ['--silent', '--prefix', 'desktop', 'run', '--if-present', 'build:exe']], 'BUILD'],
    [['npm', ['-w', 'desktop', 'run', 'build']], 'BUILD'],
    [['npm', ['--prefix', 'desktop', 'test']], 'TEST'],
    [['npm', ['--prefix', 'desktop', 'exec', 'vitest']], 'TEST'],
    [['pnpm', ['-C', 'desktop', 'build']], 'BUILD'],
    [['pnpm', ['--dir', 'desktop', 'run', 'test:unit']], 'TEST'],
    [['pnpm', ['-w', 'run', 'build']], 'BUILD'],
    [['yarn', ['--cwd', 'desktop', 'build']], 'BUILD'],
    [['yarn', ['workspace', 'desktop', 'run', 'build']], 'BUILD'],
    [['bun', ['--cwd', 'desktop', 'run', 'test']], 'TEST'],
    [['npm', ['--prefix', 'desktop', 'run', 'lint']], undefined],
    [['npm', ['--prefix', 'desktop', 'install']], undefined],
    [['npm', ['run', '--', '--prefix', 'build']], undefined]
  ];
  for (const [[command, args], expected] of cases) {
    const actual = processReceipt('shell.execute', { command, args }, '');
    assert.equal(actual?.kind, expected, `${command} ${args.join(' ')}`);
  }

  assert.equal(requestedBuildTestItems('', ['npm --prefix desktop run build:windows:full-local']).build, true);

  const relativeBuild = processReceipt('shell.execute', {
    command: 'npm', args: ['--prefix', 'desktop', 'run', 'build:exe'], cwd: '.'
  }, 'Built application at: target/dda.exe');
  const fallbackReceipt = await recordBuildTestReceipt(relativeBuild, 'build-prefix-rel', async (path, cwd) => {
    if (cwd !== 'desktop') return undefined;
    return { path: `desktop/${path}`, absolutePath: `/work/desktop/${path}`, sizeBytes: 100, modifiedAtMs: 150 };
  });
  assert.deepEqual(fallbackReceipt.artifacts.map(file => file.path), ['desktop/target/dda.exe']);
});

test('ignores unverified coverage notes and negated artifact clauses while deterministically checking pure and retry build summaries when Jev is disabled', async () => {
  const exePath = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe';
  const failed = await recordBuildTestReceipt(processReceipt('shell.execute', {
    command: 'npm', args: ['run', 'build:windows:full-local'], cwd: 'desktop'
  }, '', { ok: false, exitCode: 1, cwd: 'desktop', stderr: 'error: cannot find macro `json`' }), 'build-fail-1', async () => undefined);
  const succeeded = await recordBuildTestReceipt({
    ...processReceipt('shell.execute', {
      command: 'npm', args: ['run', 'build:windows:full-local'], cwd: 'desktop'
    }, `DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path: exePath, disposition: 'GENERATED', sha256: digest })}`, { cwd: 'desktop' }),
    startedAtMs: 300, endedAtMs: 400
  }, 'build-ok-2', async () => ({ path: exePath, absolutePath: `/work/${exePath}`, sizeBytes: 12500480, modifiedAtMs: 350, sha256: digest }));

  const reportText = [
    'exe 编译已完成。首次构建失败于源码编译错误，修复后重跑 `npm run build:windows:full-local`，退出码为 **0**。',
    '> 未覆盖项：本轮为裸 exe 路线（`bundle.targets: []`，日志无 `Running makensis`），因此没有生成 NSIS 安装包。',
    '本轮仅产出裸 exe，未生成 NSIS 安装包。'
  ].join('\n');

  const prepared = prepareBuildTestVerification(reportText, [failed, succeeded]);
  assert.deepEqual(prepared.checks, []);
  const engine = createDecisionEngine({ enabled: false });
  const judged = await engine.judgeBuildTestClaims({ claims: prepared.claims, runId: 'run-retry-exe' });
  assert.equal(judged.length, 2);
  assert.deepEqual(judged.map(c => c.status), ['PASS', 'PASS']);
  assert.ok(judged[0].evidence.includes('build-ok-2'));
  assert.ok(judged[1].evidence.includes('build-fail-1') && judged[1].evidence.includes('build-ok-2'));

  // Extra unverified assertions must still remain UNKNOWN when Jev is disabled.
  const extra = prepareBuildTestVerification('exe 编译已完成并已发布到公网。', [succeeded]);
  const [extraCheck] = await engine.judgeBuildTestClaims({ claims: extra.claims, runId: 'run-extra' });
  assert.equal(extraCheck.status, 'UNKNOWN');
  assert.equal(extraCheck.code, 'BUILD_TEST_VERIFIER_UNAVAILABLE');

  // Claiming exe completion without an observed .exe artifact stays UNKNOWN.
  const noArtifact = { ...succeeded, artifacts: [] };
  const missingExe = prepareBuildTestVerification('exe 编译已完成。', [noArtifact]);
  const [missingExeCheck] = await engine.judgeBuildTestClaims({ claims: missingExe.claims, runId: 'run-no-exe' });
  assert.equal(missingExeCheck.status, 'UNKNOWN');

  // Lying about exit code 0 when the retry actually failed must FAIL.
  const failedRetry = { ...failed, id: 'build-fail-2', startedAtMs: 300, endedAtMs: 400 };
  const falseRetry = prepareBuildTestVerification(
    '首次构建失败于源码编译错误，修复后重跑 `npm run build:windows:full-local`，退出码为 **0**。',
    [failed, failedRetry]
  );
  const [falseRetryCheck] = await engine.judgeBuildTestClaims({ claims: falseRetry.claims, runId: 'run-false-retry' });
  assert.equal(falseRetryCheck.status, 'FAIL');
  assert.equal(falseRetryCheck.code, 'BUILD_TEST_CONCLUSION_CONFLICT');
});

test('recognizes node-invoked and wrapped tauri/vite builds and Tauri 2 NSIS bundle output', async () => {
  const exePath = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe';
  const setupPath = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.0_x64-setup.exe';
  const msiPath = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/msi/dda_0.1.0_x64_en-US.msi';
  const tauriStdout = [
    '    Finished `release` profile [optimized] target(s) in 2m 22s',
    `       Built application at: ${exePath}`,
    '        Info Target: x64',
    '        Info Patching binary with bundle type information: nsis',
    `     Running makensis to produce ${setupPath}`,
    '    Finished 1 bundle at:',
    `        ${setupPath}`,
    '        Info Done'
  ].join('\n');

  const invocation = processReceipt('shell.execute', {
    command: 'node',
    args: ['node_modules/@tauri-apps/cli/tauri.js', 'build', '--target', 'x86_64-pc-windows-msvc', '--bundles', 'nsis'],
    cwd: 'desktop'
  }, tauriStdout, { cwd: 'desktop' });
  assert.equal(invocation?.kind, 'BUILD');
  const receipt = await recordBuildTestReceipt(invocation, 'build-nsis-1', observe);
  assert.deepEqual(
    receipt.artifacts.map(file => [file.path, file.installer]),
    [[exePath, false], [setupPath, true]]
  );

  const requested = requestedBuildTestItems('生成windows安装包');
  assert.deepEqual(requested, { build: true, test: false, artifact: true, installer: true });
  const report = fixedBuildTestReport([receipt], requested);
  assert.deepEqual(report.pending, []);
  assert.deepEqual(report.items.map(item => [item.id, item.status]), [
    ['build-command-result', 'VERIFIED'],
    ['test-result', 'NOT_REQUESTED'],
    ['build-artifact-origin', 'VERIFIED']
  ]);
  assert.deepEqual(report.items[2].results.map(file => file.path), [setupPath]);

  const multiBundle = processReceipt('shell.execute', {
    command: 'npx', args: ['tauri', 'build', '--bundles', 'msi,nsis']
  }, `    Finished 2 bundles at:\n        ${msiPath}\n        ${setupPath}\n`);
  const multiReceipt = await recordBuildTestReceipt(multiBundle, 'build-multi-1', observe);
  assert.deepEqual(
    multiReceipt.artifacts.map(file => [file.path, file.installer]),
    [[msiPath, true], [setupPath, true]]
  );

  const commandCases = [
    [['node', ['--no-warnings', 'node_modules/@tauri-apps/cli/tauri.js', 'build', '--bundles', 'nsis']], 'BUILD'],
    [['node', ['node_modules/@tauri-apps/cli/tauri.js', '--version']], undefined],
    [['node', ['node_modules/vite/bin/vite.js', 'build']], 'BUILD'],
    [['npx', ['--no-install', 'tauri', 'build', '--bundles', 'nsis']], 'BUILD'],
    [['bunx', ['tauri', 'build']], 'BUILD'],
    [['npm', ['run', 'tauri', '--', 'build', '--bundles', 'nsis']], 'BUILD'],
    [['npm', ['--prefix', 'desktop', 'run', 'tauri', '--', 'build', '--bundles', 'nsis']], 'BUILD'],
    [['npm', ['exec', 'tauri', '--', 'build']], 'BUILD'],
    [['pnpm', ['tauri', 'build']], 'BUILD'],
    [['npm', ['run', 'tauri', '--', '--version']], undefined]
  ];
  for (const [[command, args], expected] of commandCases) {
    const actual = processReceipt('shell.execute', { command, args }, '');
    assert.equal(actual?.kind, expected, `${command} ${args.join(' ')}`);
  }
});

test('prioritizeBuildArtifacts and fixedBuildTestReport prefer newly generated installers over older reused ones', async () => {
  const oldPath = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.0_arm64-setup.exe';
  const newPath = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.2_x64-setup.exe';
  const oldDigest = 'sha256:' + 'a'.repeat(64);
  const newDigest = 'sha256:' + 'b'.repeat(64);
  const stdout = [
    `DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path: oldPath, disposition: 'REUSED', sha256: oldDigest, installer: true })}`,
    `DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path: newPath, disposition: 'GENERATED', sha256: newDigest, installer: true })}`
  ].join('\n');

  const invocation = processReceipt('shell.execute', {
    command: 'npm', args: ['run', 'build:windows:installer'], cwd: 'desktop'
  }, stdout, { cwd: 'desktop' });
  const receipt = await recordBuildTestReceipt(invocation, 'build-nsis-prio', async path => {
    if (path === oldPath) {
      return { path, absolutePath: `/work/${path}`, sizeBytes: 6776870, modifiedAtMs: 50, sha256: oldDigest };
    }
    if (path === newPath) {
      return { path, absolutePath: `/work/${path}`, sizeBytes: 8368391, modifiedAtMs: 180, sha256: newDigest };
    }
    return undefined;
  });

  assert.deepEqual(
    prioritizeBuildArtifacts(receipt.artifacts).map(file => [file.path, file.disposition]),
    [[newPath, 'GENERATED'], [oldPath, 'REUSED']]
  );

  const report = fixedBuildTestReport([receipt], requestedBuildTestItems('生成windows安装包'));
  assert.deepEqual(report.items[2].results.map(file => [file.path, file.disposition]), [[newPath, 'GENERATED']]);
  assert.match(report.items[2].detail, /dda_0\.1\.2_x64-setup\.exe，本次生成/u);
  assert.doesNotMatch(report.items[2].detail, /dda_0\.1\.0_arm64-setup\.exe/u);
});

test('fast-path incremental build summary with seconds duration and staged runtime verifies cleanly', async () => {
  const exePath = 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe';
  const stagedPath = 'C:\\Users\\User\\AppData\\Local\\dda\\desktop-builds\\build-x86_64-pc-windows-msvc-abc\\dda-desktop.exe';
  const stdout = [
    `DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path: exePath, disposition: 'REUSED', sha256: digest })}`,
    `staged runnable desktop: ${stagedPath}`
  ].join('\n');
  const invocation = processReceipt('shell.execute', {
    command: 'npm', args: ['run', 'build:windows:full-local'], cwd: 'desktop'
  }, stdout, { cwd: 'desktop', durationMs: 2210 });
  const receipt = await recordBuildTestReceipt(invocation, 'build-fast-1', async path => {
    if (path === exePath) {
      return { path, absolutePath: `/work/${path}`, sizeBytes: 12000000, modifiedAtMs: 50, sha256: digest };
    }
    if (path === stagedPath) {
      return { path: stagedPath, absolutePath: stagedPath, sizeBytes: 12000000, modifiedAtMs: 180, staged: true, runtimeSynced: true };
    }
    return undefined;
  });
  const summary = [
    '- 命令：`npm run build:windows:full-local`（工作目录：`desktop`）',
    '- 退出码：0（耗时 2.2s，增量复用已编译 exe 仅同步 runtime）',
    `- 可执行文件：\`${exePath}\``,
    `- 可直接运行目录产物：\`${stagedPath}\``,
    `- SHA-256：\`${'a'.repeat(64)}\``
  ].join('\n');
  const review = prepareBuildTestVerification(summary, [receipt]);
  assert.equal(review.claims.length, 0, JSON.stringify(review));
  assert.ok(review.checks.length >= 1 && review.checks.every(check => check.status === 'PASS'), JSON.stringify(review.checks));

  const fixed = fixedBuildTestReport([receipt], requestedBuildTestItems('编译exe'));
  const formatted = formatBuildTestReport(fixed, { omitDuplicateBuildCommand: true });
  assert.doesNotMatch(formatted, /测试结果|本次未要求/u);
  assert.doesNotMatch(formatted, /构建命令/u);
  assert.match(formatted, /产物归属/u);
  assert.match(formatted, /本次复用/u);
  assert.match(formatted, /本次同步可运行目录（含 runtime）/u);
});

test('honest build-failure prose with prebuilt mentions, error quotes, and rerun acceptance criteria produces zero false conflicts or verifier noise', async () => {
  const failedInstaller = await recordBuildTestReceipt(processReceipt('shell.execute', {
    command: 'npm', args: ['run', 'build:windows:installer'], cwd: 'desktop'
  }, '', {
    ok: false,
    exitCode: 1,
    cwd: 'desktop',
    stderr: 'Error failed to bundle project: when getting size of C:\\Users\\User\\AppData\\Local\\dda\\cargo-target\\x86_64-pc-windows-msvc\\release\\openviking-server.exe: 系统找不到指定的文件。 (os error 2)'
  }), 'build-fail-nsis-1', async () => undefined);

  const honestReport = [
    '结论：本次未生成新的 Windows 安装包——`npm run build:windows:installer`（在 `desktop` 目录）以退出码 1 失败，失败点在 NSIS 打包阶段，而不是前端/Rust 编译阶段。',
    '同时 `desktop/src-tauri/binaries/` 里已存在预制件 `openviking-server.exe` 与 `openviking-server-x86_64-pc-windows-msvc.exe`（各 507,392 字节）。',
    '打包器（NSIS bundler）在计算产物大小时要求 `cargo-target\\x86_64-pc-windows-msvc\\release\\openviking-server.exe`，而本轮的 cargo 构建不会产出该文件，于是打包中断，安装包未更新。',
    '重跑后以退出码 0 与新生成的 `desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*-setup.exe` 的大小/SHA-256 作为唯一验收证据。',
    '失败信息：`Error failed to bundle project: when getting size of C:\\Users\\User\\AppData\\Local\\dda\\cargo-target\\x86_64-pc-windows-msvc\\release\\openviking-server.exe`'
  ].join('\n');

  const prepared = prepareBuildTestVerification(honestReport, [failedInstaller]);
  assert.equal(
    prepared.checks.filter(c => c.code === 'BUILD_ARTIFACT_RECORD_MISSING').length,
    0,
    JSON.stringify(prepared.checks)
  );
  assert.equal(
    prepared.checks.filter(c => c.code === 'BUILD_TEST_CONCLUSION_CONFLICT').length,
    0,
    JSON.stringify(prepared.checks)
  );

  const engine = createDecisionEngine({ enabled: false });
  const judged = await engine.judgeBuildTestClaims({ claims: prepared.claims, runId: 'run-honest-nsis-fail' });
  assert.equal(
    judged.filter(c => c.code === 'BUILD_TEST_VERIFIER_UNAVAILABLE').length,
    0,
    JSON.stringify(judged)
  );
  assert.equal(
    judged.filter(c => c.code === 'BUILD_TEST_CONCLUSION_CONFLICT').length,
    0,
    JSON.stringify(judged)
  );
});

test('linux-cli pack.mjs and pack:tarball receipts satisfy installer build verification and keep plain archives non-installer', async () => {
  const requested = requestedBuildTestItems('生成linux安装包，然后安装到txvps上');
  assert.deepEqual(requested, { build: true, test: false, artifact: true, installer: true });

  const tarSha = '68cbc4a9782e1dc79d5290abaa11615493af50f2566047aa6707f50a4927dee9';
  const tarDigest = `sha256:${tarSha}`;
  const tarPath = 'linux-cli/dist/dda-cli-0.1.0.tar.gz';
  const packJson = JSON.stringify({
    ok: true,
    tarball: tarPath,
    version: '0.1.0',
    bytes: 11325008,
    sha256: tarSha
  }, null, 2);

  const nodePack = processReceipt('shell.execute', { command: 'node', args: ['linux-cli/scripts/pack.mjs'] }, packJson);
  assert.equal(nodePack.kind, 'BUILD');
  assert.deepEqual(nodePack.reportedArtifacts, [{
    path: tarPath,
    disposition: 'GENERATED',
    sha256: tarDigest,
    installer: true
  }]);

  const npmPack = processReceipt(
    'shell.execute',
    { command: 'npm', args: ['--prefix', 'linux-cli', 'run', 'pack:tarball'] },
    `> @dda/linux-cli@0.1.0 pack:tarball\n> node ./scripts/pack.mjs\n\n${packJson}\n`
  );
  assert.equal(npmPack.kind, 'BUILD');
  assert.deepEqual(npmPack.reportedArtifacts, [{
    path: tarPath,
    disposition: 'GENERATED',
    sha256: tarDigest,
    installer: true
  }]);

  const receipt = await recordBuildTestReceipt(nodePack, 'build-linux-pack-1', async path => ({
    ...await observe(path),
    sizeBytes: 11325008,
    sha256: tarDigest
  }));
  const report = fixedBuildTestReport([receipt], requested);
  assert.equal(report.pending.length, 0, JSON.stringify(report));
  assert.deepEqual(report.items.map(item => [item.id, item.status]), [
    ['build-command-result', 'VERIFIED'],
    ['test-result', 'NOT_REQUESTED'],
    ['build-artifact-origin', 'VERIFIED']
  ]);
  assert.equal(report.items[2].results[0].path, tarPath);
  assert.equal(report.items[2].results[0].disposition, 'GENERATED');
  assert.equal(report.items[2].results[0].installer, true);

  const answer = '本地打包通过。Linux 安装包打包完成。删除了远程 `/tmp/dda-cli-0.1.0.tar.gz` 及临时 health 输出。';
  const prepared = prepareBuildTestVerification(answer, [receipt]);
  assert.equal(prepared.checks.filter(c => c.status !== 'PASS').length, 0, JSON.stringify(prepared.checks));
  const engine = createDecisionEngine({ enabled: false });
  const judged = await engine.judgeBuildTestClaims({ claims: prepared.claims, runId: 'run-linux-pack' });
  assert.ok(judged.length >= 1 && judged.every(c => c.status === 'PASS'), JSON.stringify(judged));

  const mixed = processReceipt(
    'shell.execute',
    { command: 'node', args: ['scripts/package-all.mjs'] },
    [
      'artifact=target/dda.exe',
      'artifact=dist/output.zip',
      'artifact=dist/dda_0.1.0_amd64.deb',
      'artifact=dist/dda-0.1.0.x86_64.rpm',
      'artifact=dist/dda_0.1.0_amd64.AppImage',
      'artifact=dist/dda-cli-0.1.0.tar.gz'
    ].join('\n')
  );
  assert.equal(mixed.kind, 'BUILD');
  assert.deepEqual(mixed.reportedArtifacts.map(file => [file.path, file.installer]), [
    ['target/dda.exe', false],
    ['dist/output.zip', false],
    ['dist/dda_0.1.0_amd64.deb', true],
    ['dist/dda-0.1.0.x86_64.rpm', true],
    ['dist/dda_0.1.0_amd64.AppImage', true],
    ['dist/dda-cli-0.1.0.tar.gz', true]
  ]);
});
