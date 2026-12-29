import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const path = resolve(root, pathname === '/' ? 'index.html' : pathname.slice(1));
    assert.ok(path.startsWith(root.endsWith(sep) ? root : root + sep));
    res.setHeader('Content-Type', ({ '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' })[extname(path)] ?? 'application/octet-stream');
    res.end(await readFile(path));
  } catch { res.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ headless: true, channel: process.env.DDA_BROWSER_CHANNEL });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
await page.addInitScript(() => {
  let id = 0;
  const readJsonSession = (key) => {
    try { return JSON.parse(sessionStorage.getItem(key) || '[]'); } catch { return []; }
  };
  const writeJsonSession = (key, value) => {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch {}
  };
  window.__TAURI_INTERNALS__ = {
    transformCallback() { return ++id; },
    async invoke(command, args = {}) {
      if (command.startsWith('plugin:event|')) return ++id;
      if (command === 'runtime_snapshot') return { platform: 'WINDOWS', version: 'fixture', runtimeReady: true, readOnly: true, workspaceRead: true, releaseChannel: 'WINDOWS_PHASE1_5_CONTROLLED' };
      if (command === 'default_workspace') return { rootLabel: 'Fixture', rootPath: 'C:/fixture' };
      if (command === 'set_workspace') {
        window.__SET_WORKSPACE_CALLS__ = [...(window.__SET_WORKSPACE_CALLS__ ?? []), args.path];
        const parts = String(args.path ?? '').split(/[\\/]/).filter(Boolean);
        return { rootLabel: parts[parts.length - 1] || 'Workspace', rootPath: args.path };
      }
      if (command === 'list_workspace') return [];
      if (command === 'context_sidecar_status' || command === 'dream_maintenance_status'
        || command === 'start_dream_maintenance' || command === 'desktop_settings') return undefined;
      if (command === 'provider_model_catalog') return {
        ok: true,
        providerKey: 'fixture-provider',
        provider: 'openai-chat',
        models: [
          { id: 'fixture', displayName: 'Fixture Default' },
          { id: 'diag-reasoner-pro', displayName: 'Diag Reasoner Pro' }
        ]
      };
      if (command === 'configured_model_ids') return ['fixture', 'diag-configured-alt'];
      if (command === 'access_mode') return { mode: 'REQUIRE_APPROVAL', scope: 'USER_FILESYSTEM' };
      if (command === 'reconcile_runtime_state') return {
        ok: true, reconciled: 4,
        execution: { reconciled: 2, records: [] },
        roles: { reconciled: 1, contexts: [] },
        dream: { reconciled: 1, runs: [] },
        remote: { state: 'LOCAL_ONLY', endpoint: null, checkedAtMs: 1, reason: '当前 runtime 未配置远端恢复源' }, pendingApprovals: 2, pendingApprovalRecords: [{ recordId: 'approval-fixture', state: 'PRESENTED', runId: 'run-fixture', operationId: 'op-fixture' }], revokedLeases: 1, revokedLeaseRecords: [{ recordId: 'lease-fixture', state: 'REVOKED', runId: 'run-fixture', operationId: 'op-fixture', reason: 'OWNER_PROCESS_LOST' }],
        workspace: { available: true, status: 'READY', changedFiles: 3, staged: 1, unstaged: 1, untracked: 1, conflicted: 0, observationDigest: 'sha256:fixture' }
      };
      if (command === 'runtime_dashboard') return { ok: true, summaryOnly: !args.details, threads: [{ id: 'thread-fail-1', title: '请使用问题定位子Agent (diagnostics.diagnose_task) 对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏报告', cwd: 'C:/fixture', state: 'FAILED', createdAtMs: 1700000000000, updatedAtMs: 1700000100000, turnCount: 2 }, { id: 'thread-ok-with-err', title: '编译exe（过程中曾报错）', cwd: 'C:/fixture', state: 'COMPLETED', createdAtMs: 1700000000000, updatedAtMs: 1700000080000, turnCount: 2 }, { id: 'thread-ok-2', title: '阅读项目文档', cwd: 'C:/fixture', state: 'COMPLETED', createdAtMs: 1700000000000, updatedAtMs: 1700000050000, turnCount: 1 }, { id: 'thread-other-proj', title: '其他项目构建任务', cwd: 'C:/other-project', state: 'COMPLETED', createdAtMs: 1700000000000, updatedAtMs: 1700000040000, turnCount: 1 }, { id: 'thread-unbound', title: '未绑定项目任务', cwd: '', state: 'COMPLETED', createdAtMs: 1700000000000, updatedAtMs: 1700000030000, turnCount: 1 }], execution: { records: [] }, feedback: [], memories: [], dreams: [], plugins: [], pluginVersions: [], projection: { decisions: [{ decisionId: 'council-fixture', decisionType: 'REVIEW_PLAN', role: 'council', status: 'COMMITTED', optionCount: 2, selectedOptionId: 'council-p1', reasonCodes: ['COUNCIL_ACCEPT_PLAN'], options: [{ optionId: 'council-p1', actionKind: 'COUNCIL_PROPOSAL', rejectionReasonCodes: [] }, { optionId: 'council-abstain', actionKind: 'ABSTAIN', rejectionReasonCodes: ['JUDGE_RETURNED_DECISION'] }] }, { decisionId: 'probe-fixture', decisionType: 'COUNCIL_PROBE', role: 'council', status: 'COMMITTED', optionCount: 1, selectedOptionId: 'probe-1', reasonCodes: ['PROBE_SELECTED'], options: [{ optionId: 'probe-1', actionKind: 'READ_ONLY_PROBE', rejectionReasonCodes: [] }] }] }, pluginVersions: [], evolution: { proposals: [], reports: [], control: { enabled: true } } };
      if (command === 'diagnose_task_error_index') return {
        ok: true,
        scannedAtMs: Date.now(),
        threads: {
          'thread-fail-1': { hasErrors: true, errorCount: 2, hardFailureCount: 1, failedRunCount: 1, leaseFailureCount: 0, subagentFailureCount: 0, verificationFailureCount: 0, latestErrorCode: 'MODEL_HTTP_429', errorCodes: ['EXECUTOR_RESULT_FAILED', 'MODEL_HTTP_429'] },
          'thread-ok-with-err': { hasErrors: true, errorCount: 3, hardFailureCount: 2, failedRunCount: 0, leaseFailureCount: 0, subagentFailureCount: 1, verificationFailureCount: 0, latestErrorCode: 'EXECUTOR_RESULT_FAILED', errorCodes: ['EXECUTOR_RESULT_FAILED', 'SUBAGENT_TIMEOUT'] }
        }
      };
      if (command === 'diagnose_task_preview') {
        if (args.threadId === 'thread-ok-with-err') {
          return {
            ok: true,
            threadId: args.threadId,
            runCount: 1,
            totalActionFailed: 2,
            totalHardFailures: 2,
            warnings: [],
            preliminarySignals: [
              { code: 'TOOL_OR_COMMAND_HARD_FAILURE', severity: 'HIGH', summary: '编译命令退出码 1 (EXECUTOR_RESULT_FAILED)' }
            ],
            rsiSuggestions: [
              {
                id: 'rsi-tool-contract',
                dimension: 'TOOL_CONTRACT',
                dimensionLabel: '工具契约',
                priority: 'HIGH',
                title: '加固 cargo 参数容错与结构化错误反馈',
                suggestion: '补充环境缺失与命令误用区分，帮助模型首轮自纠。',
                verificationProbe: '构造退出码 1 单测验证错误码透出。'
              }
            ],
            runs: [{ runId: 'run-ok-with-err-1', state: 'COMPLETED', isLive: false, eventCount: 10, latestSequence: 10, firstEventAtMs: 1700000000000, lastEventAtMs: 1700000080000, durationMs: 80000, actionFailedCount: 2, hardFailureCount: 2, processLogs: [{ outputDigest: 'sha256:5678', command: 'cargo', exitCode: 1 }] }],
            hostLogs: { logDirAvailable: true, scannedFiles: ['desktop-20261215.log'], matchedCount: 0, truncated: false },
            redactionApplied: true,
            offlineHandoffMarkdown: '# DDA 任务原始脱敏诊断摘要\n- EXECUTOR_RESULT_FAILED'
          };
        }
        return {
          ok: true,
          threadId: args.threadId,
          runCount: 2,
          totalActionFailed: 1,
          totalHardFailures: 1,
          warnings: [],
          preliminarySignals: [
            { code: 'MODEL_OR_TRANSPORT_FAILURE', severity: 'HIGH', summary: 'HTTP 429 限流导致中断: code=TASK_VERIFICATION_FAILED status=FAILED_WITH_SUPER_LONG_UNBROKEN_TOKEN_FOR_WRAP_REGRESSION_CHECK' },
            { code: 'CONTINUATION_FAILURE_SNAPSHOT', severity: 'WARN', summary: '中断续跑快照记录失败: TASK_VERIFICATION_FAILED (phase=verify_after_execution_without_spaces)' }
          ],
          rsiSuggestions: [
            {
              id: 'rsi-transport-resilience',
              dimension: 'HARNESS_GUARD',
              dimensionLabel: 'Harness 护栏/容错',
              priority: 'HIGH',
              title: '强化模型限流/断流退避与断点续跑韧性',
              suggestion: '将 429 限流模式沉淀为跨会话冷却、备选路由提示与轻量断点续跑策略，降低长任务中断成本。',
              shortNote: '传输容错：强化HTTP 429退避冷却、备选路由提示与断点续跑，补模拟断流单测。',
              verificationProbe: '模拟 429 限流验证退避冷却与断点续跑恢复。'
            },
            {
              id: 'rsi-transport-offloop',
              dimension: 'OFFLOOP_CANDIDATE',
              dimensionLabel: 'Offloop 候选方向',
              priority: 'MEDIUM',
              title: '沉淀路由健康度样本供离线评估',
              suggestion: '将模型通道故障签名纳入 offloop EXPERIENCE / 路由候选评估（人工审核后生效）。',
              verificationProbe: '离线回放核对限流通道降权与分类准确。'
            }
          ],
          runs: [{ runId: 'run-fail-1', state: 'FAILED', isLive: false, eventCount: 12, latestSequence: 12, firstEventAtMs: 1700000000000, lastEventAtMs: 1700000100000, durationMs: 100000, actionFailedCount: 1, hardFailureCount: 1, taskFailed: { code: 'MODEL_HTTP_429', httpStatus: 429 }, processLogs: [{ outputDigest: 'sha256:1234', command: 'npm', exitCode: 1 }] }],
          hostLogs: { logDirAvailable: true, scannedFiles: ['desktop-20261215.log'], matchedCount: 2, truncated: false },
          redactionApplied: true,
          offlineHandoffMarkdown: '# DDA 任务原始脱敏诊断摘要\n- MODEL_HTTP_429'
        };
      }
      if (command === 'diagnose_rsi_summary') {
        window.__DIAGNOSE_RSI_SUMMARY_CALLS__ = (window.__DIAGNOSE_RSI_SUMMARY_CALLS__ ?? 0) + 1;
        return {
          ok: true,
          schemaVersion: 'dda.rsi_cohort_summary.v1',
          scannedThreadCount: 5,
          analyzedThreadCount: 2,
          errorThreadCount: 2,
          highTurnThreadCount: 1,
          totalHardFailures: 4,
          topErrorCodes: [{ code: 'PATCH_CONTEXT_MISMATCH', threadCount: 2, occurrenceCount: 3 }],
          rsiBacklog: [
            {
              id: 'rsi-patch-context-grounding',
              signatureKey: 'patch:context-grounding',
              dimension: 'HARNESS_GUARD',
              dimensionLabel: 'Harness 护栏/容错',
              priority: 'HIGH',
              title: '补丁失配返回最近邻行号锚点',
              suggestion: '补丁失配时返回最近邻行号上下文并引导分段精读。',
              shortNote: '补丁护栏：file.patch失配返回邻近行号上下文，补回归单测。',
              targetSurface: 'runtime/src/text-patch.mjs',
              verificationProbe: '构造行偏移失配单测。',
              affectedThreadCount: 2,
              totalEvidenceCount: 3,
              impactScore: 31,
              alreadyCoveredBySkill: { id: 'existing-patch-skill', name: '补丁校验技能', enabled: true, source: 'user' }
            }
          ],
          topRsiShortNote: '补丁护栏：file.patch失配返回邻近行号上下文，补回归单测。',
          summaryMarkdown: '# DDA 跨任务 RSI 递归自我改进聚合报告（已脱敏）\n- PATCH_CONTEXT_MISMATCH'
        };
      }
      if (command === 'list_skills') {
        const userSkills = readJsonSession('__mockSkills');
        return {
          skills: [
            { id: 'builtin-fixture', ref: 'builtin-fixture', name: '内置技能', description: 'fixture', source: 'builtin', enabled: true, matches: [], roles: [] },
            ...userSkills
          ]
        };
      }
      if (command === 'list_memories') {
        return { memories: readJsonSession('__mockMemories') };
      }
      if (command === 'skill_action') {
        window.__SKILL_ACTIONS__ = [...(window.__SKILL_ACTIONS__ ?? []), args];
        const saved = {
          id: args.skillId || 'rsi-skill',
          ref: args.skillId || 'rsi-skill',
          name: args.name || args.skillId || 'rsi-skill',
          description: args.description || '',
          source: 'user',
          enabled: Boolean(args.enabled),
          matches: args.matches || [],
          roles: args.roles || []
        };
        if (args.operation === 'create') {
          const existing = readJsonSession('__mockSkills').filter((item) => item.id !== saved.id);
          writeJsonSession('__mockSkills', [saved, ...existing]);
        }
        return { skill: saved };
      }
      if (command === 'memory_action') {
        window.__MEMORY_ACTIONS__ = [...(window.__MEMORY_ACTIONS__ ?? []), args];
        const delayMs = Number(window.__DELAY_MEMORY_ACTION_MS__ ?? 0);
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        const existingList = readJsonSession('__mockMemories');
        const nextMem = {
          memoryId: `mem-rsi-${existingList.length + 1}`,
          id: `mem-rsi-${existingList.length + 1}`,
          status: 'PROPOSED',
          statement: args.statement,
          scope: args.scope || 'workspace',
          confidence: 0.75,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now()
        };
        if (args.operation === 'propose') {
          writeJsonSession('__mockMemories', [nextMem, ...existingList]);
        }
        return { memory: nextMem };
      }
      if (command === 'run_model_task') {
        window.__DIAGNOSIS_TASKS__ = [...(window.__DIAGNOSIS_TASKS__ ?? []), args];
        window.__LAST_DIAGNOSIS_TASK__ = args;
        const idx = window.__DIAGNOSIS_TASKS__.length;
        const cwd = typeof args.workspacePath === 'string' ? args.workspacePath : '';
        const parts = cwd.split(/[\\/]/).filter(Boolean);
        const rootLabel = parts[parts.length - 1] || '未绑定项目';
        return { ok: true, runId: `run-diag-new-${idx}`, threadId: `thread-diag-new-${idx}`, thread: { id: `thread-diag-new-${idx}`, title: '问题定位', cwd, state: 'COMPLETED', createdAtMs: Date.now(), updatedAtMs: Date.now(), turnCount: 1 }, text: '# DDA 任务问题根因定位报告（已脱敏）\n\n根因：MODEL_HTTP_429\n\n## 最终结论（手打速记版）\n- **问题性质**：不可代码修复（外部限流）\n- **手打定位结论**：模型通道触发 HTTP 429 限流\n- **手打 RSI 改进**：加 429 退避冷却与断点续跑探针', reasoningChars: 0, plugins: [], workspace: { granted: Boolean(cwd), rootLabel, snapshotDigest: 'sha256:fixture', entryCount: 0 } };
      }
      if (command === 'host_now_ms') return Date.now();
      if (command === 'model_config') return { config: { schemaVersion: '1.0', provider: 'openai-chat', protocol: 'chat-completions', model: 'fixture', apiKeyEnv: 'FIXTURE_KEY', baseURL: 'https://example.test/v1' }, exists: true, configPath: 'C:/fixture/model-config.json' };
      if (command === 'export_data') return { ok: true, output: 'C:/fixture/exports/export-all-1.json' };
      throw Error(`Unexpected call ${command}`);
    }
  };
});
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator('.connection-status.status-ready').waitFor();
  if (!(await page.locator('.app-shell').getAttribute('class')).includes('context-open')) {
    await page.locator('.context-toggle').click();
  }
  await page.locator('.context-page-nav [data-action="navigate"][data-page="diagnostics"]').click();
  await page.getByText('最近恢复检查', { exact: true }).waitFor();
  const text = await page.locator('.page-placeholder').innerText();
  assert.match(text, /工作区 就绪/);
  assert.match(text, /差异 3（暂存 1 \/ 未暂存 1 \/ 未跟踪 1 \/ 冲突 0）/);
  assert.match(text, /待审批 2/);
  assert.match(text, /远端状态[：:]\s*仅本地/);
  assert.match(text, /已撤销授权 1/);
  assert.match(text, /approval-fixture/);
  assert.match(text, /待处理审批/);
  assert.match(text, /lease-fixture/);
  assert.match(text, /原执行进程已退出/);
  await page.locator('.context-page-nav [data-action="navigate"][data-page="diagnostics"]').click();
  await page.locator('[data-action="export-data"]').click();
  await page.waitForTimeout(500);
  console.log(await page.locator('.page-placeholder').innerText());
  await page.getByText('导出完成：C:/fixture/exports/export-all-1.json', { exact: true }).waitFor();

  // Verify Task Diagnosis Subagent Picker Modal flow
  await page.locator('.page-placeholder [data-action="open-task-diagnosis"]').click();
  await page.locator('[data-diagnosis-dialog]').waitFor();
  await page.getByText('最近失败码：MODEL_HTTP_429').waitFor();
  await page.locator('[data-region="diagnosis-rsi-suggestions"]').getByText('RSI 改进建议（初筛）').waitFor();
  await page.locator('[data-region="diagnosis-rsi-short"]').getByText('手打 RSI 改进（≤50字）').waitFor();
  await page.locator('[data-region="diagnosis-rsi-short"]').getByText('传输容错：强化HTTP 429退避冷却、备选路由提示与断点续跑，补模拟断流单测。').waitFor();
  await page.locator('[data-region="diagnosis-rsi-suggestions"]').getByText('强化模型限流/断流退避与断点续跑韧性').waitFor();
  // Verify "含错误" tab surfaces completed tasks with internal errors alongside failed tasks
  await page.locator('[data-action="diagnosis-filter"][data-filter="errors"]').getByText('含错误 (2)').waitFor();
  await page.locator('[data-action="diagnosis-filter"][data-filter="errors"]').click();
  const errorListText = await page.locator('[data-region="diagnosis-task-list"]').innerText();
  assert.match(errorListText, /请使用问题定位子Agent/);
  assert.match(errorListText, /编译exe（过程中曾报错）/);
  assert.match(errorListText, /含 3 处错误/);
  assert.doesNotMatch(errorListText, /阅读项目文档/);

  // Verify "按错误码" filter tab lists each error code with task count and filters tasks on click
  await page.locator('[data-action="diagnosis-filter"][data-filter="error_code"]').getByText('按错误码 (3)').waitFor();
  await page.locator('[data-action="diagnosis-filter"][data-filter="error_code"]').click();
  await page.locator('[data-region="diagnosis-error-codes"]').waitFor({ state: 'visible' });
  const pickerOverflow = await page.evaluate(() => {
    const pane = document.querySelector('.diagnosis-picker-pane');
    return { scrollWidth: pane.scrollWidth, clientWidth: pane.clientWidth };
  });
  assert.ok(pickerOverflow.scrollWidth <= pickerOverflow.clientWidth + 1, `diagnosis-picker-pane overflowed horizontally: ${JSON.stringify(pickerOverflow)}`);
  const executorChip = page.locator('[data-action="diagnosis-error-code"][data-error-code="EXECUTOR_RESULT_FAILED"]');
  const http429Chip = page.locator('[data-action="diagnosis-error-code"][data-error-code="MODEL_HTTP_429"]');
  const subagentChip = page.locator('[data-action="diagnosis-error-code"][data-error-code="SUBAGENT_TIMEOUT"]');
  assert.equal((await executorChip.locator('.diagnosis-error-code-count').innerText()).trim(), '2');
  assert.equal((await http429Chip.locator('.diagnosis-error-code-count').innerText()).trim(), '1');
  assert.equal((await subagentChip.locator('.diagnosis-error-code-count').innerText()).trim(), '1');

  // Clicking EXECUTOR_RESULT_FAILED shows both tasks that encountered it
  await executorChip.click();
  assert.equal(await executorChip.getAttribute('aria-pressed'), 'true');
  const execFilteredText = await page.locator('[data-region="diagnosis-task-list"]').innerText();
  assert.match(execFilteredText, /请使用问题定位子Agent/);
  assert.match(execFilteredText, /编译exe（过程中曾报错）/);
  assert.doesNotMatch(execFilteredText, /阅读项目文档/);

  // Clicking SUBAGENT_TIMEOUT narrows to only thread-ok-with-err
  await subagentChip.click();
  const subagentFilteredText = await page.locator('[data-region="diagnosis-task-list"]').innerText();
  assert.match(subagentFilteredText, /编译exe（过程中曾报错）/);
  assert.doesNotMatch(subagentFilteredText, /请使用问题定位子Agent/);

  // Clicking MODEL_HTTP_429 narrows to only thread-fail-1
  await http429Chip.click();
  const http429FilteredText = await page.locator('[data-region="diagnosis-task-list"]').innerText();
  assert.match(http429FilteredText, /请使用问题定位子Agent/);
  assert.doesNotMatch(http429FilteredText, /编译exe（过程中曾报错）/);

  // Clicking "全部错误码" clears the selected error code while keeping coded tasks visible
  await page.locator('[data-action="diagnosis-clear-error-code"]').click();
  const clearedCodeListText = await page.locator('[data-region="diagnosis-task-list"]').innerText();
  assert.match(clearedCodeListText, /请使用问题定位子Agent/);
  assert.match(clearedCodeListText, /编译exe（过程中曾报错）/);
  assert.doesNotMatch(clearedCodeListText, /阅读项目文档/);

  await page.locator('[data-action="diagnosis-select-thread"][data-thread-id="thread-fail-1"]').click();
  const detailLayout = await page.evaluate(() => {
    const pane = document.querySelector('.diagnosis-detail-pane');
    const paneRect = pane.getBoundingClientRect();
    const selectors = [
      '.diagnosis-copy-offline',
      '[data-region="diagnosis-rsi-suggestions"]',
      '[data-region="diagnosis-rsi-short"]',
      '[data-role="diagnosis-symptom"]',
      '[data-action="diagnosis-attach-image"]',
      '[data-action="diagnosis-depth"][data-depth="standard"]',
      '[data-action="diagnosis-depth"][data-depth="deep"]',
      '[data-role="diagnosis-model"]'
    ];
    const controls = selectors.map((selector) => {
      const el = pane.querySelector(selector);
      const rect = el?.getBoundingClientRect();
      return {
        selector,
        found: Boolean(el),
        left: rect?.left ?? -1,
        right: rect?.right ?? -1,
        width: rect?.width ?? 0
      };
    });
    return {
      scrollWidth: pane.scrollWidth,
      clientWidth: pane.clientWidth,
      paneLeft: paneRect.left,
      paneRight: paneRect.right,
      controls
    };
  });
  assert.ok(detailLayout.scrollWidth <= detailLayout.clientWidth + 1, `diagnosis-detail-pane overflowed horizontally: scrollWidth=${detailLayout.scrollWidth}, clientWidth=${detailLayout.clientWidth}`);
  for (const control of detailLayout.controls) {
    assert.ok(control.found, `Missing diagnosis modal control: ${control.selector}`);
    assert.ok(control.width > 0, `Control has zero width: ${control.selector}`);
    assert.ok(
      control.left >= detailLayout.paneLeft - 1 && control.right <= detailLayout.paneRight + 1,
      `Control ${control.selector} clips outside diagnosis-detail-pane: [${control.left}, ${control.right}] vs [${detailLayout.paneLeft}, ${detailLayout.paneRight}]`
    );
  }
  // Verify single-task RSI landing actions submit disabled skill draft & PROPOSED memory
  await page.locator('[data-region="diagnosis-rsi-suggestions"] [data-action="rsi-card-save-skill"]').first().click();
  await page.waitForFunction(() => (window.__SKILL_ACTIONS__?.length ?? 0) >= 1);
  const savedSkill = await page.evaluate(() => window.__SKILL_ACTIONS__[0]);
  assert.equal(savedSkill.operation, 'create');
  assert.equal(savedSkill.enabled, false);
  await page.locator('[data-region="diagnosis-rsi-suggestions"] [data-action="rsi-card-propose-memory"]').first().click();
  await page.waitForFunction(() => (window.__MEMORY_ACTIONS__?.length ?? 0) >= 1);
  const proposedMem = await page.evaluate(() => window.__MEMORY_ACTIONS__[0]);
  assert.equal(proposedMem.operation, 'propose');
  assert.equal(proposedMem.scope, 'workspace');

  // Verify on-demand RSI cohort tab loads cross-task summary without horizontal overflow
  await page.locator('[data-action="diagnosis-filter"][data-filter="rsi_cohort"]').click();
  await page.locator('[data-region="diagnosis-rsi-cohort"]').getByText('高频复发故障与系统性改进榜').waitFor();
  await page.locator('[data-region="diagnosis-rsi-cohort"]').getByText('补丁失配返回最近邻行号锚点').waitFor();
  await page.locator('[data-region="diagnosis-rsi-cohort"]').getByText('已覆盖：补丁校验技能').waitFor();
  const cohortLayout = await page.evaluate(() => {
    const pane = document.querySelector('.diagnosis-detail-pane');
    return { scrollWidth: pane.scrollWidth, clientWidth: pane.clientWidth };
  });
  assert.ok(cohortLayout.scrollWidth <= cohortLayout.clientWidth + 1, `RSI cohort overflowed horizontally: ${JSON.stringify(cohortLayout)}`);
  await page.locator('[data-region="diagnosis-rsi-cohort"] [data-action="rsi-card-start-task"]').first().click();
  await page.waitForSelector('textarea[name="prompt"]');
  const prefilledRsiPrompt = await page.locator('textarea[name="prompt"]').inputValue();
  assert.match(prefilledRsiPrompt, /patch:context-grounding/);

  // Re-open diagnosis modal to finish standard launch assertions and confirm RSI states stayed persisted
  await page.locator('.rail-footer [data-action="open-task-diagnosis"]').click();
  await page.locator('[data-diagnosis-dialog]').waitFor();
  await page.locator('[data-action="diagnosis-select-thread"][data-thread-id="thread-fail-1"]').click();
  await page.locator('[data-region="diagnosis-rsi-suggestions"] [data-action="rsi-card-save-skill"]').first().waitFor();
  const reopenedSkillBtn = page.locator('[data-region="diagnosis-rsi-suggestions"] [data-action="rsi-card-save-skill"]').first();
  const reopenedMemBtn = page.locator('[data-region="diagnosis-rsi-suggestions"] [data-action="rsi-card-propose-memory"]').first();
  assert.equal(await reopenedSkillBtn.getAttribute('data-action-state'), 'done');
  assert.equal(await reopenedSkillBtn.isDisabled(), true);
  assert.match(await reopenedSkillBtn.innerText(), /已存草稿/);
  assert.equal(await reopenedMemBtn.getAttribute('data-action-state'), 'done');
  assert.equal(await reopenedMemBtn.isDisabled(), true);
  assert.match(await reopenedMemBtn.innerText(), /已提议/);

  await page.locator('[data-action="diagnosis-depth"][data-depth="deep"]').click();
  await page.locator('[data-role="diagnosis-model"] option[value="diag-reasoner-pro"]').waitFor({ state: 'attached' });
  await page.locator('[data-role="diagnosis-model"]').selectOption('diag-reasoner-pro');
  await page.locator('[data-role="diagnosis-symptom"]').fill('弹窗提示 429 限流');
  await page.locator('[data-action="start-task-diagnosis"]').click();
  await page.waitForFunction(() => Boolean(window.__LAST_DIAGNOSIS_TASK__));
  const dispatched = await page.evaluate(() => window.__LAST_DIAGNOSIS_TASK__);
  assert.equal(dispatched.model, 'diag-reasoner-pro');
  assert.equal(dispatched.workspacePath, 'C:/fixture');
  assert.match(dispatched.prompt, /diagnostics\.diagnose_task/);
  assert.match(dispatched.prompt, /thread-fail-1/);
  assert.match(dispatched.prompt, /depth: "deep"/);
  assert.match(dispatched.prompt, /modelId: "diag-reasoner-pro"/);
  assert.match(dispatched.prompt, /RSI 改进建议/);
  assert.match(dispatched.prompt, /手打 RSI 改进/);
  assert.match(dispatched.prompt, /弹窗提示 429 限流/);

  // Verify launching diagnosis for a task in ANOTHER project switches to that project's working directory
  await page.locator('.rail-footer [data-action="open-task-diagnosis"]').click();
  await page.locator('[data-diagnosis-dialog]').waitFor();
  await page.locator('[data-action="diagnosis-filter"][data-filter="all"]').click();
  await page.locator('[data-action="diagnosis-select-thread"][data-thread-id="thread-other-proj"]').click();
  await page.locator('[data-action="start-task-diagnosis"]').click();
  await page.waitForFunction(() => (window.__DIAGNOSIS_TASKS__?.length ?? 0) >= 2);
  const crossProjectCheck = await page.evaluate(() => ({
    setWorkspaceCalls: window.__SET_WORKSPACE_CALLS__ ?? [],
    lastTask: window.__LAST_DIAGNOSIS_TASK__
  }));
  assert.ok(crossProjectCheck.setWorkspaceCalls.includes('C:/other-project'), `Expected set_workspace('C:/other-project'), got ${JSON.stringify(crossProjectCheck.setWorkspaceCalls)}`);
  assert.equal(crossProjectCheck.lastTask.workspacePath, 'C:/other-project');
  assert.match(crossProjectCheck.lastTask.prompt, /thread-other-proj/);

  // Verify launching diagnosis for an UNBOUND (projectless) task stays unbound instead of inheriting the previous project
  await page.locator('.rail-footer [data-action="open-task-diagnosis"]').click();
  await page.locator('[data-diagnosis-dialog]').waitFor();
  await page.locator('[data-action="diagnosis-filter"][data-filter="all"]').click();
  await page.locator('[data-action="diagnosis-select-thread"][data-thread-id="thread-unbound"]').click();
  await page.locator('[data-action="start-task-diagnosis"]').click();
  await page.waitForFunction(() => (window.__DIAGNOSIS_TASKS__?.length ?? 0) >= 3);
  const unboundCheck = await page.evaluate(() => window.__LAST_DIAGNOSIS_TASK__);
  assert.equal(unboundCheck.workspacePath, '');
  assert.match(unboundCheck.prompt, /thread-unbound/);

  // Verify inline report "提议记忆" shows immediate pending feedback and completion notice even when right drawer is closed
  if ((await page.locator('.app-shell').getAttribute('class')).includes('context-open')) {
    await page.locator('.context-toggle').click();
  }
  const reportMemoryBtn = page.locator('[data-diagnosis-actions] [data-action="propose-report-rsi-memory"]').last();
  await reportMemoryBtn.waitFor({ state: 'visible' });
  const reportStatus = page.locator('[data-diagnosis-actions]').last().locator('[data-role="diagnosis-action-status"]');
  await page.evaluate(() => { window.__DELAY_MEMORY_ACTION_MS__ = 150; });
  await reportMemoryBtn.click();
  await page.waitForFunction(() => {
    const buttons = document.querySelectorAll('[data-diagnosis-actions] [data-action="propose-report-rsi-memory"]');
    const btn = buttons[buttons.length - 1];
    return btn && btn.dataset.actionState === 'pending' && btn.disabled && btn.textContent?.includes('提议中…');
  });
  assert.equal(await reportStatus.isVisible(), true, 'Inline diagnosis status notice should be visible while pending with right drawer closed');
  await page.waitForFunction(() => {
    const buttons = document.querySelectorAll('[data-diagnosis-actions] [data-action="propose-report-rsi-memory"]');
    const btn = buttons[buttons.length - 1];
    return btn && btn.dataset.actionState === 'done' && btn.disabled && btn.textContent?.includes('已提议');
  });
  assert.match(await reportStatus.innerText(), /已提交 RSI 记忆提案/);
  assert.equal(await reportStatus.locator('[data-action="navigate"][data-page="memory"]').isVisible(), true);

  // Verify inline report "存待审 Skill" also completes and both inline & modal states survive page reload
  const reportSkillBtn = page.locator('[data-diagnosis-actions] [data-action="propose-report-rsi-skill"]').last();
  await reportSkillBtn.click();
  await page.waitForFunction(() => {
    const buttons = document.querySelectorAll('[data-diagnosis-actions] [data-action="propose-report-rsi-skill"]');
    const btn = buttons[buttons.length - 1];
    return btn && btn.dataset.actionState === 'done' && btn.disabled && btn.textContent?.includes('已存草稿');
  });

  await page.reload();
  await page.locator('.connection-status.status-ready').waitFor();
  await page.locator('.rail-footer [data-action="open-task-diagnosis"]').click();
  await page.locator('[data-diagnosis-dialog]').waitFor();
  await page.locator('[data-action="diagnosis-select-thread"][data-thread-id="thread-fail-1"]').click();
  const reloadedSkillBtn = page.locator('[data-region="diagnosis-rsi-suggestions"] [data-action="rsi-card-save-skill"]').first();
  const reloadedMemBtn = page.locator('[data-region="diagnosis-rsi-suggestions"] [data-action="rsi-card-propose-memory"]').first();
  await reloadedSkillBtn.waitFor();
  assert.equal(await reloadedSkillBtn.getAttribute('data-action-state'), 'done');
  assert.equal(await reloadedSkillBtn.isDisabled(), true);
  assert.match(await reloadedSkillBtn.innerText(), /已存草稿/);
  assert.equal(await reloadedMemBtn.getAttribute('data-action-state'), 'done');
  assert.equal(await reloadedMemBtn.isDisabled(), true);
  assert.match(await reloadedMemBtn.innerText(), /已提议/);

  await page.locator('[data-action="start-task-diagnosis"]').click();
  const reloadedReportSkillBtn = page.locator('[data-diagnosis-actions] [data-action="propose-report-rsi-skill"]').last();
  const reloadedReportMemBtn = page.locator('[data-diagnosis-actions] [data-action="propose-report-rsi-memory"]').last();
  await reloadedReportSkillBtn.waitFor({ state: 'visible' });
  assert.equal(await reloadedReportSkillBtn.getAttribute('data-action-state'), 'done');
  assert.equal(await reloadedReportSkillBtn.isDisabled(), true);
  assert.match(await reloadedReportSkillBtn.innerText(), /已存草稿/);
  assert.equal(await reloadedReportMemBtn.getAttribute('data-action-state'), 'done');
  assert.equal(await reloadedReportMemBtn.isDisabled(), true);
  assert.match(await reloadedReportMemBtn.innerText(), /已提议/);

  assert.deepEqual(errors, []);
  console.log('PASS diagnostics recovery detail, export completion, and task-diagnosis picker modal');
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
}
