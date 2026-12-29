import { randomUUID } from 'node:crypto';
import { cordisPlugin } from './plugins/cordis-plugin.mjs';
import {
  aggregateCrossTaskRsi,
  collectTaskDiagnosticBundle,
  listDiagnosableTasks,
  readTaskDiagnosticEventDetail,
  readTaskDiagnosticHostLogs,
  readTaskDiagnosticProcessLog,
  redactDiagnosticText,
  renderOfflineHandoffReport,
  sanitizeDiagnosticJson,
  scoreDiagnosisReportRubric,
  validateAndNormalizeDiagnosisReport,
  verifyDiagnosisReportGrounding
} from './task-diagnostics.mjs';

const DEFAULT_DIAGNOSIS_TIMEOUT_MS = 180_000;
const MAX_DIAGNOSIS_TIMEOUT_MS = 300_000;
const BUNDLE_PROMPT_MAX_CHARS = 28_000;
const STANDARD_DIAGNOSIS_MAX_TOOL_ROUNDS = 3;
const STANDARD_DIAGNOSIS_SLICED_MAX_TOOL_ROUNDS = 3;
const DEEP_DIAGNOSIS_MAX_TOOL_ROUNDS = 6;
const DEEP_DIAGNOSIS_SLICED_MAX_TOOL_ROUNDS = 4;
const TARGET_FAILURE_CIRCUIT_THRESHOLD = 2;

const toJsonSafeDiagnosticOutput = (payload) => sanitizeDiagnosticJson(payload) ?? {
  ok: false,
  errorCode: 'DIAGNOSIS_EMPTY_OUTPUT',
  message: '诊断输出为空。'
};

export const DIAGNOSTICS_TOOL_NAMES = Object.freeze([
  'diagnostics.list_tasks',
  'diagnostics.inspect_task',
  'diagnostics.get_event_detail',
  'diagnostics.read_process_log',
  'diagnostics.read_host_logs',
  'diagnostics.aggregate_rsi',
  'diagnostics.diagnose_task'
]);

export const DIAGNOSTICS_READONLY_SUBAGENT_TOOLS = Object.freeze([
  'diagnostics.list_tasks',
  'diagnostics.inspect_task',
  'diagnostics.get_event_detail',
  'diagnostics.read_process_log',
  'diagnostics.read_host_logs',
  'diagnostics.aggregate_rsi'
]);

const prioritizeBundleKeys = (bundle) => {
  const {
    offlineHandoffMarkdown: _offline,
    snapshotAtMs: _volatileSnapshotAtMs,
    environment,
    evidenceAssessment,
    firstFailureAnchor,
    failureStats,
    failureEvents,
    omittedFailureCount,
    toolSourceIndex,
    toolSourceHints,
    toolSourceSnippets,
    toolSourceOutlines,
    preliminarySignals,
    rsiSuggestions,
    rsiShortNote,
    ...rest
  } = bundle ?? {};
  return {
    ...(environment ? { environment } : {}),
    ...(evidenceAssessment ? { evidenceAssessment } : {}),
    ...(firstFailureAnchor ? { firstFailureAnchor } : {}),
    ...(failureStats ? { failureStats } : {}),
    ...(Array.isArray(failureEvents) && failureEvents.length > 0 ? { failureEvents } : {}),
    ...(omittedFailureCount ? { omittedFailureCount } : {}),
    ...(toolSourceIndex ? { toolSourceIndex } : {}),
    ...(toolSourceHints ? { toolSourceHints } : {}),
    ...(toolSourceSnippets ? { toolSourceSnippets } : {}),
    ...(toolSourceOutlines ? { toolSourceOutlines } : {}),
    ...(Array.isArray(preliminarySignals) ? { preliminarySignals } : {}),
    ...(Array.isArray(rsiSuggestions) ? { rsiSuggestions } : {}),
    ...(rsiShortNote ? { rsiShortNote } : {}),
    ...rest
  };
};

const compactBundleForPrompt = (bundle) => {
  const prioritized = prioritizeBundleKeys(bundle);
  const serialized = JSON.stringify(prioritized, null, 2);
  if (serialized.length <= BUNDLE_PROMPT_MAX_CHARS) return serialized;

  const trimPass = (highlightCap, responseCap, hostCap, dropHighlights = false, dropSnippets = false) => {
    const { toolSourceSnippets, toolSourceOutlines, ...withoutSnippets } = prioritized;
    return {
      ...withoutSnippets,
      ...(!dropSnippets && toolSourceSnippets ? { toolSourceSnippets } : {}),
      ...(!dropSnippets && toolSourceOutlines ? { toolSourceOutlines } : {}),
      runs: (prioritized.runs ?? []).map((run) => {
        const {
          timelineHighlights,
          responsePreview,
          thinkingTailPreview,
          processLogs,
          actionFailures: _dupActionFailures,
          otherToolFailures: _dupOtherFailures,
          ...runRest
        } = run;
        const headCap = Math.min(6, Math.floor(highlightCap / 3));
        const tailCap = Math.max(1, highlightCap - headCap);
        const boundedHighlights = Array.isArray(timelineHighlights)
          ? (timelineHighlights.length <= highlightCap
              ? timelineHighlights
              : [...timelineHighlights.slice(0, headCap), ...timelineHighlights.slice(-tailCap)])
          : undefined;
        return {
          ...runRest,
          ...(!dropHighlights && boundedHighlights ? { timelineHighlights: boundedHighlights } : {}),
          ...(typeof responsePreview === 'string' && responseCap > 0
            ? { responsePreview: responsePreview.slice(-responseCap) }
            : {}),
          ...(typeof thinkingTailPreview === 'string' && responseCap > 0
            ? { thinkingTailPreview: thinkingTailPreview.slice(-Math.min(300, responseCap)) }
            : {}),
          ...(Array.isArray(processLogs)
            ? {
                processLogs: processLogs.slice(0, 4).map((p) => ({
                  ...p,
                  stderrTail: typeof p.stderrTail === 'string' ? p.stderrTail.slice(-900) : undefined,
                  stdoutTail: typeof p.stdoutTail === 'string' ? p.stdoutTail.slice(-400) : undefined
                }))
              }
            : {})
        };
      }),
      hostLogs: prioritized.hostLogs
        ? { ...prioritized.hostLogs, entries: (prioritized.hostLogs.entries ?? []).slice(-hostCap) }
        : undefined
    };
  };

  const pass1 = JSON.stringify(trimPass(30, 600, 30, false, false), null, 2);
  if (pass1.length <= BUNDLE_PROMPT_MAX_CHARS) return pass1;

  const pass2 = JSON.stringify(trimPass(0, 200, 15, true, false), null, 2);
  if (pass2.length <= BUNDLE_PROMPT_MAX_CHARS) return pass2;

  const pass3 = JSON.stringify(trimPass(0, 200, 15, true, true), null, 2);
  if (pass3.length <= BUNDLE_PROMPT_MAX_CHARS) return pass3;

  return `${pass3.slice(0, BUNDLE_PROMPT_MAX_CHARS)}\n... [truncated; failureEvents/evidenceAssessment/toolSourceIndex preserved at top; use diagnostics.get_event_detail / diagnostics.read_process_log / diagnostics.read_host_logs for deeper inspection]`;
};

const buildTaxonomyPlaybook = (bundle = {}) => {
  const byTax = bundle?.failureStats?.byTaxonomy ?? {};
  const signalCodes = new Set((bundle?.preliminarySignals ?? []).map((s) => s.code));
  const rules = [];
  if (byTax.WEB_NETWORK_FAILURE || signalCodes.has('WEB_NETWORK_FAILURE') || signalCodes.has('WEB_MULTI_HOST_FAILURE_PATTERN')) {
    rules.push('- **[WEB_NETWORK_FAILURE 专项]**：必须核查 `evidenceAssessment.webNetworkDiagnostics`：(i) `missingUnderlyingCauseCount > 0` 时标注可观测性缺口，禁断言“100% 属远端站点”；(ii) `distinctHostCount >= 2` 时在替代假设中评估代理/DNS/TLS/默认超时(12s)；(iii) `repeatedTargets` 非空时评估熔断与报错指引，为空且 `degradedToSearchAndSucceeded === true` 时禁称“无熔断降级”；核对 `httpDurationMs`/`redirectHops` 与 `controlled-tools.mjs` 既有 `cacheableLookupResult`/`perUrlFailureThreshold=2`，对于 `WEB_SOURCE_CHALLENGE` 勿重复提议单 URL 负缓存（可聚焦同域名跨 URL 共享冷却）；区分 `RestrictedNetworkAdapter` 的 `EXECUTOR_NETWORK_TIMEOUT` 与 `web-lookup.mjs` 映射后的 `WEB_REQUEST_TIMEOUT`，无 `timedOut: true` 的摘要事件禁臆断为超时。');
  }
  if (byTax.SHELL_COMMAND_FAILURE || signalCodes.has('SHELL_COMMAND_FAILURE') || signalCodes.has('VERIFICATION_FAILED')) {
    rules.push('- **[SHELL / BUILD / VERIFICATION 专项]**：排查构建/打包失败时在 1 轮内并行直读被引用的清单与脚本（如 `package.json`、`Cargo.toml`、`tauri.conf.json`、构建脚本）以闭环 `externalBin` vs Cargo `[[bin]]`/`autobins` 等配置假设；排查子进程环境变量或控制台编码（如 GBK `UnicodeEncodeError`）时必须先核对 `environment.platform` / `environment.releaseChannel`：`win32` / `WINDOWS_FULL_LOCAL` 下 `createPlatformExecutor`（`runtime/src/platform/executor.mjs:270-272`）路由至 **`RestrictedWindowsExecutor`（`runtime/src/restricted-windows-executor.mjs` 的 `safeEnvironment`）**，**严禁**将 Linux-only 的 `platform/executor.mjs` `executionEnv` 误判为 Windows 子进程环境构造点！若 `taskFailed.checks` 含 `BUILD_TEST_CONCLUSION_CONFLICT` 或 `BUILD_ARTIFACT_RECORD_MISSING`，逐字核对 `claim.statement` 与回复上下文，区分模型编造成功与门禁正则误提取验收建议/预制件说明。');
  }
  if (byTax.LEASE_OR_SANDBOX_BLOCKED || byTax.POLICY_OR_APPROVAL_DENIED || signalCodes.has('SCOPE_VIOLATION') || signalCodes.has('LEASE_REVOKED')) {
    rules.push('- **[LEASE / SCOPE / POLICY 专项]**：严格区分人工审批拒放/策略拦截（`POLICY_OR_APPROVAL_DENIED`，不可代码修复）与路径归一化/后台 git 刷新导致的误报越界（核查 `execution-scope-snapshot.mjs`、`git-observer.mjs` 与 `runtime-safety-monitor.mjs`）。');
  }
  if (byTax.TOOL_SCHEMA_OR_ARG_ERROR || signalCodes.has('PATCH_MISMATCH_LOOP')) {
    rules.push('- **[PATCH / SCHEMA 专项]**：严格区分 `file.patch` 文本上下文失配（`text-patch.mjs` / `nearestMatches`）与 `TOOL_INVALID_INPUT` schema 校验拒绝。对于 `TOOL_INVALID_INPUT`，必须核查 `evidenceAssessment.schemaContractDiagnostics` 与 **`runtime/src/plugins/task-runner.mjs`**：(i) `:396` `parameters: tool.promptSchema ?? tool.inputSchema`（精简 `promptSchema` 可能向模型隐藏严格 `inputSchema` 的嵌套约束，或跨工具暴露了不同名字段）；(ii) `:1994-2013` `buildToolInputSchemaGuidance` 与 `:4581-4605` catch 包装已把 `allowed=[...]`、`targetPath` 与 `minimalExample` **直接追加进回传模型的 `output.message`**（SQLite `ToolInvocationCompleted` 仅记录 `ToolRegistry` 的短 `inputError`，**严禁**据此声称模型未看到 `allowed` 字段或重复提议在 `validateValue` 内联 `allowed:`）；(iii) 核对对应 `<ns>-tools.mjs` 与 `<ns>-builder.mjs` 是否存在 schema-vs-builder 别名漂移（如 `title/name/label`、`nodes/items`），以及 `presentation.patch` 是否实际通过 `...slideSchema.properties` 与 `build` 共享同一 slide schema（核实后再下结论，禁止臆断 `build` 与 `patch` 定义不同）。');
  }
  if (byTax.TOOL_OUTPUT_CONTRACT_ERROR || signalCodes.has('TOOL_OUTPUT_CONTRACT_ERROR')) {
    rules.push('- **[TOOL_OUTPUT_CONTRACT 专项]**：`TOOL_OUTPUT_AFTER_EFFECT` 表示有副作用的命令**已实际执行**（`effectApplied: true`），只是序列化输出超过工具上限；严禁把它误归为输入 JSON/schema 校验失败或构建主因，并核查 `fitProcessOutputToRegistryBudget` 与 `task-runner.mjs` 的查询收敛提示是否已覆盖。');
  }
  if (signalCodes.has('MODEL_OR_TRANSPORT_FAILURE') || signalCodes.has('CONTEXT_OR_VISION_CAPABILITY_MISMATCH')) {
    rules.push('- **[MODEL / TRANSPORT / CONTEXT 专项]**：区分上游 HTTP 429/5xx/配额/连接断开（外部不可修复）与本机上下文超限压缩/视觉模型路由失配（`context-compaction.mjs`、`vision-model.mjs`，DDA 侧可改善）。');
  }
  if (signalCodes.has('GIT_PUSH_UNVERIFIED') || signalCodes.has('GIT_PUSH_AUTH_REQUIRED') || signalCodes.has('GIT_PUSH_FAILED') || signalCodes.has('GIT_COMMIT_FAILED')) {
    rules.push('- **[GIT DELIVERY 专项]**：核对真实 `git commit/push` 或 `sync_repo(mode="push")` 回执与凭据状态，区分未配置 PAT/远端权限（外部配置）与作用域/交付门禁判定缺陷。');
  }
  return rules.length > 0 ? ['专项检查表（按本次命中的 Taxonomy/信号动态注入）：', ...rules].join('\n') : '';
};

const buildForensicsSubagentGoal = ({ bundle, symptom, deep = false }) => {
  const symptomBlock = symptom
    ? `用户补充的现场现象 / 截图描述：\n${symptom}`
    : '用户未补充额外现象描述（请以本地轨迹、进程日志和宿主日志为准）。';
  const playbook = buildTaxonomyPlaybook(bundle);
  const taskContext = [
    '你是一个严格只读的「DDA 任务问题定位子Agent」。你的任务是在本机对指定历史/异常任务做根因取证，并输出一份【可直接复制发给外部开发/AI 修复】的脱敏根因定位报告。',
    '核心原则：',
    '1. 事实第一、首因锚定与证据门禁：优先依据证据包顶部的 `evidenceAssessment`、`firstFailureAnchor`（Patient Zero 首因锚点）、`failureStats` 与 `failureEvents`（保留每次硬失败的 taxonomy、脱敏参数、错误码、HTTP 状态、报错原文及邻接事件）追查完整因果链，严禁只停留在最后抛错点或编造日志行/文件路径/错误码/“同址/连续失败”时序。仅对缺失关键报错原文且 `digestOnlyUnrecoverable !== true` 且 `noExtraDetailInStore !== true` 的失败事件调用 `diagnostics.get_event_detail` 下钻（已具备 `errorCode`/`httpStatus`/`message`、或标记 `digestOnlyUnrecoverable: true` / `noExtraDetailInStore: true` 的事件严禁重复拉取或建议用户补采）；仅当存在 `shell.execute`/`test.execute` 失败或 `processLogs` 非空时才调用 `diagnostics.read_process_log`，纯 `WEB_NETWORK_FAILURE`/`MODEL_TRANSPORT`/`POLICY_OR_APPROVAL_DENIED` 任务严禁空查进程日志浪费轮次；若出现无配对外层失败的孤立 `ActionFailed(network.request)` 或 `failureStats.degradedFallbackCount > 0`，直接引用 `failureStats.degradedFallbacks`。若补查后 `evidenceAssessment.level` 仍为 `INSUFFICIENT`，**严禁**判定为「可代码修复」，必须判为「证据不足（待补采）」并列出缺失证据清单。',
    '2. 精准归因、口径对齐与可修复性判定：明确区分 (A) DDA Runtime 逻辑/状态机/工具/安全门禁缺陷、(B) DDA Desktop 前端/Tauri 宿主缺陷、(C) 模型服务/网络/代理/限流传输故障、(D) 审批/权限策略拦截（`POLICY_OR_APPROVAL_DENIED`），还是 (E) 目标项目自身代码/环境/依赖问题。必须在报告中对齐 `failureStats`（如 `hardFailureCount`、`actionFailedCount`、`unmatchedToolFailureCount`、`policyBlockCount`）口径。若存在 `evidenceAssessment.historicalLegacyOutcomeNote` 或 `environment.sourceDriftDetected === true`，须明确区分「旧运行版本历史落盘缺口/已修复历史问题」与「当前源码待修缺陷」。明确给出【可修复性判定】：有实证支撑属 DDA 侧可改代码解决的判为「可代码修复」；纯外部网络/代理/上游 429/5xx/配额/人工审批拒放/外部反爬或目标项目环境问题判为「不可代码修复（外部/环境问题）」；缺关键报错原文判为「证据不足（待补采）」。',
    '3. 源码取证闭环、符号导航与版本漂移核验：先查看证据包顶部的 `toolSourceSnippets`（宿主已按 `toolSourceIndex` 与堆栈/符号动态预切片并带行号）与 `toolSourceOutlines`（函数/类行号大纲）及 `toolSourceHints`；已覆盖行段直接引用（0 轮读取），**严禁对已覆盖的相同 `startLine..endLine` 行段重复调用 `workspace.read`**；需追查上游调用方或未覆盖分支时按 `toolSourceOutlines` 与 `toolSourceIndex` 并行定向补读（每次 ≤ 160 行）。注意 `workspace.grep` 默认 `isRegex=false`（字面量匹配），含 `|` 正则交替符时必须显式传 `isRegex: true`；若返回 `truncated: true` 或 `matchCount: 0`，**严禁据此断言“当前工作区不含相关源码”**，必须改用 `workspace.read` 按路径直读核实。凡要断言“某工具未区分或未向模型返回某错误”，必须核对完整 4 节点错误传播链：(i) 入参 schema（含 `promptSchema` 精简暴露）、(ii) 策略/租约校验点、(iii) 底层执行返回字段（Windows 下须核查 `restricted-windows-executor.mjs` 而非 Linux-only 的 `platform/executor.mjs`）、(iv) 工具封装层与 `task-runner.mjs` 返回给模型的 catch/序列化代码行（含 `runtime/src/tool-registry.mjs`、`runtime/src/plugins/task-runner.mjs` 与 `runtime/src/host/task-workspace-wiring.mjs`），严禁把当前源码已实现的修复当成缺失功能重复提议！熔断建议必须限定在「同规范化目标 + 任务总失败预算」，禁止建议按工具名全局 2 次一刀切熔断或向模型开放自由 `retry` 参数。',
    '4. 严守脱敏与外部交付洁净：禁止输出任何密钥、Token、Cookie、密码、Authorization 头或无关业务源码全文；保留错误码、事件序号、时间戳、命令/脱敏 URL、退出码/HTTP 状态与脱敏最小复现样本。禁止在最终报告中夹带内部子Agent调试注脚或手算字数自检行。',
    deep
      ? '5. 深度取证职责：你负责从 `firstFailureAnchor` 出发深挖 `failureEvents`、轨迹时间线、终态报错、续跑快照、进程输出日志、租约/审批记录与宿主日志（desktop/runtime），梳理完整因果链，核对上游配置/调用方，并列出需反方子Agent证伪的假设。'
      : '5. 如当前打开的工作区包含相关代码（如目标项目或 DDA 源码），优先按 `toolSourceIndex` 与 `toolSourceOutlines` 用只读 `workspace.read(startLine, endLine)` / `workspace.focus` / `workspace.grep` 核对具体文件与错误传播链；如工作区不相关则不要强行扫无关文件。',
    '6. RSI（递归自我改进）系统性演进建议：不能只停留在「这次单点 Bug 怎么修」，还必须区分【单次问题修复】与【防同类问题复发的系统性 RSI 改进】。结合证据包中的 `rsiSuggestions`（已按 `taxonomy` 精确路由），从 6 个维度中精选最相关的 2~4 条可执行建议（写明维度、目标改造面、具体改法与最小验证探针）：(1) Harness 护栏/容错；(2) Prompt / Workflow 策略；(3) 工具契约与可观测性；(4) 验证门禁与回归用例；(5) Skill / Memory 经验沉淀（人工审核启用）；(6) Offloop / 进化候选方向（只读建议，人工 PR 闸）。',
    '7. 手打友好短结论与严格连续编号：必须严格按 `## 1.` ~ `## 6.` 连续编号（不得跳号），末尾输出独立的 `## 最终结论（手打速记版）`（**必须与第 3 节可修复性判定严格一致**）：先明确标注「可代码修复」「不可代码修复（外部/环境问题）」或「证据不足（待补采）」；然后给出两段极简电报体速记：①【手打定位结论】（总字符数含英文/数字/空格严格 < 50 字，单句电报体，不含路径/长 ID/时间戳；若 `failureStats.byTaxonomy` 含 ≥2 类失败，必须按占比优先写「主因×N+次因×M」，严禁丢弃占比最高的主因而只写末尾 1 次次因）；②【手打 RSI 改进】（总字符数含英文/数字/空格严格 ≤ 50 字，单句电报体，不含路径/长 ID/时间戳）。',
    '8. 出厂前 95 分自检（Pre-Output Check，严禁把自检过程输出到报告）：(a) 是否从 `firstFailureAnchor` 追到真正根因而非仅报最后异常点？(b) 每个反引号文件路径、行号范围与函数名是否均来自实际读取或 `toolSourceSnippets`/`toolSourceOutlines`？(c) 第 3 节「可修复性判定」与末尾「问题性质/手打定位结论/手打 RSI 改进」是否口径完全一致？(d) 若存在 `sourceDriftDetected` 是否区分历史旧版与当前源码、且未重复提议已存在能力？(e) 是否包含「已排除的替代假设」、脱敏最小复现样本与带 `最小验证探针` 的 RSI 条目？',
    ...(playbook ? ['', playbook] : []),
    '',
    symptomBlock,
    '',
    '请严格按以下 6 节连续编号 Markdown 模板（加末尾手打速记版，严禁跳号）输出最终报告（中文，简洁、信息密度高，可直接复制发给开发者修复与规划自改进）：',
    '```markdown',
    '# DDA 任务问题根因定位报告（已脱敏）',
    '',
    '## 1. 任务与环境信息',
    '- 任务标题 / Thread ID / Run ID 链 / 最终状态',
    '- DDA 通道与版本 / 平台 / 模型与协议 / 耗时 / 失败口径统计（`failureStats`）与证据充分度（`evidenceAssessment.level`）',
    '',
    '## 2. 问题现象与直接报错',
    '- 用户现场现象（如有）与直接触发点',
    '- 失败阶段 / Taxonomy 分类 / 错误码 / HTTP状态或退出码 / 关键报错摘要',
    '',
    '## 3. 根因定位结论',
    '- **问题归属**：<DDA Runtime / DDA Desktop / 模型与网络传输 / 权限与审批 / 目标项目代码或环境>',
    '- **可修复性判定**：<可代码修复（DDA 缺陷） / 可代码修复（外部触发，DDA 侧可改进） / 不可代码修复（外部/网络/限流/环境问题） / 证据不足（待补采）>',
    '- **置信度**：<HIGH / MEDIUM / LOW>',
    '- **核心根因链**：逐跳说明触发原因 -> 中间状态 -> 最终失败（引用具体 runId、seq、事件类型、模块/文件/函数及完整错误传播链）',
    '- **已排除的干扰/替代假设**：说明为什么不是其他原因（如存在未完成 run、策略拦截或 EXPECTED_MISS 需明确标注）',
    '',
    '## 4. 关键证据链（已脱敏）',
    '- 关键失败事件明细与时间线（seq / taxonomy / tool / 脱敏参数 / 错误码 / HTTP或退出码 / 邻接事件）',
    '- 失败工具/命令与脱敏进程日志关键行',
    '- 关联 desktop/runtime 宿主日志摘录（如无命中写“未命中”）',
    '',
    '## 5. 最小复现线索与修复建议',
    '- 脱敏最小复现样本（失败入参 + 脱敏返回 + 期望返回）与触发路径',
    '- 建议外部开发者重点排查的模块/文件/函数（来自源码实证）',
    '- 具体修复方向建议（或用户本机可立即执行的临时规避）',
    '',
    '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
    '- **单点修复 vs. RSI 演进边界**：一句话区分本次单点修复与可沉淀的系统性自我改进',
    '- **高优先级演进建议（2~4 条，严禁使用 ≥4 列宽 Markdown 表格，统一使用紧凑分项列表避免窄屏横向滚动）**：每条按 `- **[优先级][维度] 标题**：具体改法｜目标改造面｜最小验证探针` 输出（维度涵盖 Harness 护栏/容错、Prompt/Workflow、工具契约、验证门禁/回归用例、Skill/Memory 沉淀、Offloop 候选方向）',
    '- **经验与候选沉淀建议（人工审阅闸）**：是否建议沉淀为项目 Skill / 记忆条目，或归档为 `offloop` EXPERIENCE / CANDIDATE 候选供人工 PR 评审（只读建议，不自动修改线上策略）',
    '',
    '## 最终结论（手打速记版）',
    '- **问题性质**：<可代码修复（说明属 DDA Runtime/Desktop 缺陷，或外部触发+DDA侧可修） / 不可代码修复（说明属网络/代理/上游429限流/配额/环境等外部问题） / 证据不足（待补采原始失败事件）>',
    '- **手打定位结论**（总字符数含英文/数字/空格严格 < 50 字，单句电报体，不含路径/threadId/runId/UUID 与时间戳，只留模块或短文件名+错误码+根因）：<极简手打定位句；若不可代码修复则写“无需改代码：<极简外部原因与重试/切换建议>”>',
    '- **手打 RSI 改进**（总字符数含英文/数字/空格严格 ≤ 50 字，单句电报体，不含路径/threadId/runId/UUID 与时间戳，只留目标模块/层面+系统性改法+验证点）：<极简手打 RSI 改进指令，方便直接输入给开发/AI 落地改进；若确实无系统性改进入口则写“无需 RSI 改造：<简短原因>”>',
    '```',
    '',
    '以下是由宿主预先采集并已脱敏的本地任务诊断证据包（JSON，核心 `evidenceAssessment` / `failureStats` / `failureEvents` / `toolSourceIndex` 已置顶保真）：',
    '```json',
    compactBundleForPrompt(bundle),
    '```'
  ].join('\n');
  return taskContext;
};

const buildCorrelatorSubagentGoal = ({ bundle, symptom }) => {
  const focusedEvidence = sanitizeDiagnosticJson({
    ...(bundle.environment ? { environment: bundle.environment } : {}),
    ...(bundle.evidenceAssessment ? { evidenceAssessment: bundle.evidenceAssessment } : {}),
    ...(bundle.firstFailureAnchor ? { firstFailureAnchor: bundle.firstFailureAnchor } : {}),
    ...(bundle.failureStats ? { failureStats: bundle.failureStats } : {}),
    ...(Array.isArray(bundle.failureEvents) && bundle.failureEvents.length > 0
      ? { failureEvents: bundle.failureEvents.slice(0, 12) }
      : {}),
    ...(bundle.toolSourceIndex ? { toolSourceIndex: bundle.toolSourceIndex } : {}),
    ...(bundle.toolSourceHints ? { toolSourceHints: bundle.toolSourceHints } : {}),
    ...(bundle.toolSourceSnippets ? { toolSourceSnippets: bundle.toolSourceSnippets } : {}),
    ...(bundle.toolSourceOutlines ? { toolSourceOutlines: bundle.toolSourceOutlines } : {}),
    ...(typeof bundle.rsiShortNote === 'string' && bundle.rsiShortNote ? { rsiShortNote: bundle.rsiShortNote } : {})
  });
  const playbook = buildTaxonomyPlaybook(bundle);
  return [
    '你是「DDA 代码与替代假设排查子Agent」（严格只读）。',
    '你的职责是从反方视角与代码视角交叉核验目标任务的失败原因：',
    '1. 优先依据下方的结构化证据摘要（`environment` / `evidenceAssessment` / `firstFailureAnchor` / `failureStats` / `failureEvents` / `toolSourceIndex` / `toolSourceHints` / `toolSourceSnippets` / `toolSourceOutlines`）：若 `toolSourceSnippets` 已包含目标传播链行段，直接引用行号核验（0 轮读取），**严禁重复调用 `workspace.read` 读取已预切片行段**；仅对未覆盖分支按 `toolSourceHints` 与 `toolSourceOutlines` 并行补读（每文件 1 次、每次 ≤ 160 行）；使用 `|` 正则交替符调用 `workspace.grep` 时显式传 `isRegex: true`；仅对缺失错误详情且 `digestOnlyUnrecoverable !== true` 且 `noExtraDetailInStore !== true` 的失败事件调用 `diagnostics.get_event_detail` 下钻，无 shell/test 失败时不要空查 `diagnostics.read_process_log`；若 `workspace.grep` 返回 `truncated: true` 或 0 命中（注意默认 `isRegex=false`），**严禁据此断言“工作区不含源码”**，必须改用 `workspace.read` 直读路径确认。',
    '2. 源码取证必须核对完整 4 节点错误传播链（schema / `promptSchema` 暴露 -> 策略/租约校验 -> 底层执行输出[Windows 下为 `restricted-windows-executor.mjs`，非 Linux-only `platform/executor.mjs`] -> 工具层及 `task-runner.mjs` 回传模型前的 catch/序列化，务必核对 `runtime/src/tool-registry.mjs`、`runtime/src/plugins/task-runner.mjs` 与 `runtime/src/host/task-workspace-wiring.mjs`），不得仅凭旧版历史轨迹缺字段或 SQLite 原始短报错就断言当前源码未修复或未向模型返回 `allowedKeys`；若 `environment.sourceDriftDetected === true`，务必逐项核实哪些故障是“旧版已修复历史问题”、哪些是“当前源码仍残留的未覆盖漏口”。',
    '3. 主动提出并核查 1-2 个最容易被忽略的替代假设（例如：并发会话状态串扰、Windows 路径/编码/权限差异、多站点共性失败背后的本机代理未透传/DNS/TLS/默认超时偏短、部分失败缺底层 causeCode 是否属历史旧构建轨迹、同 URL 重复失败暴露的熔断或反馈误导、模型流式超时/429 限流、工作区缓存/锁冲突、受控策略拦截 `POLICY_OR_APPROVAL_DENIED` 与真实故障混淆、前端与 runtime 协议失配、或历史 checkpoint 脏状态）。',
    '4. 证据门禁与建议护栏：若 `evidenceAssessment.level === "INSUFFICIENT"` 且下钻后仍缺原始报错文本，必须明确标注「证据不足（待补采）」不得断言「可代码修复」；给出熔断建议时必须限定为同规范化目标 + 任务失败预算，避免按工具名一刀切熔断或暴露自由 `retry` 参数。',
    '5. 输出精炼的增量交叉核验结论（300~650 字，直接以紧凑分项列表开头，**严禁再写 `## 交叉核验` 二级标题**、严禁宽表格、严禁重复整篇报告或再输出独立的 `## 最终结论` 章节或重复的手打短句行）：确认或修正主因、明确核验该问题属于「可代码修复」「历史旧版缺陷（当前源码已修复）」「不可代码修复（外部/网络/限流/环境问题）」还是「证据不足（待补采）」，给出精确的文件/符号定位、最小复现步骤与修复建议；并从架构与防复发视角补充 1-2 条高杠杆 RSI（递归自我改进）演进建议（区分单点修复与系统性自改进）。仅当源码核验发现离线初筛或主结论存在错误、遗漏或极性冲突时，才按需输出以下结构化校准行（供宿主合流阶段统一回填第 3 节与末尾手打速记；手打定位总字符数含英文/数字/空格必须 < 50 且句意完整，严禁超长截断）：\n- **建议可修复性校准**：<可代码修复（...） / 不可代码修复（...） / 证据不足（...）>\n- **建议手打定位校准**：<总字符数 < 50 字完整单句电报体定位结论>\n- **建议手打 RSI 校准**：<总字符数 ≤ 50 字完整单句电报体改进建议>',
    ...(playbook ? ['', playbook] : []),
    ...(symptom ? ['', `用户补充现场现象：${symptom}`] : []),
    '',
    '结构化失败证据与源码索引（JSON）：',
    '```json',
    JSON.stringify(focusedEvidence, null, 2),
    '```',
    '',
    '宿主离线初筛摘要（非主报告终稿，供反方交叉核验）：',
    bundle.offlineHandoffMarkdown || renderOfflineHandoffReport(bundle)
  ].join('\n');
};

const isSubagentResultOk = (item) => Boolean(item)
  && (item.status === 'SUCCEEDED' || item.ok === true);

const resolveSubagentResultState = (item) => {
  if (typeof item?.status === 'string' && item.status) return item.status;
  if (typeof item?.state === 'string' && item.state) return item.state;
  return isSubagentResultOk(item) ? 'SUCCEEDED' : 'FAILED';
};

const extractFullSubagentSummary = async (subagentCoordinator, item) => {
  if (!item || !isSubagentResultOk(item)) return '';
  if (item.spill && typeof subagentCoordinator?.integrate === 'function' && item.id) {
    try {
      const readRes = await subagentCoordinator.integrate({
        action: 'read_report',
        subagentId: item.id,
        offsetChars: 0,
        maxChars: 24_000
      });
      if (readRes?.ok === true && typeof readRes.content === 'string' && readRes.content.trim()) {
        const raw = readRes.content.trim();
        const stripped = raw.replace(/^# Subagent Report:[^\r\n]*[\s\S]*?\r?\n---\r?\n+/u, '').trim();
        if (stripped) return stripped;
      }
    } catch {
      // Fall back to inline summary when spill read fails.
    }
  }
  return typeof item.summary === 'string' ? item.summary.trim() : '';
};

const compactCalibrationNote = (raw, maxChars = 50) => {
  const clean = String(raw ?? '')
    .trim()
    .replace(/^`+(.+?)`+$/u, '$1')
    .replace(/\b(?:thread|run|sess|diag|subagent)-[a-z0-9-]{8,}\b/giu, '')
    .replace(/\s+/gu, ' ')
    .replace(/\s*([，。；：、（）])\s*/gu, '$1')
    .trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const withoutTrailingParen = clean.replace(/\s*[（(][^）)]*[）)]\s*$/u, '').trim();
  if (withoutTrailingParen && withoutTrailingParen.length <= maxChars) return withoutTrailingParen;
  const prefix = clean.slice(0, maxChars);
  const clauseIdx = Math.max(
    prefix.lastIndexOf('；'),
    prefix.lastIndexOf(';'),
    prefix.lastIndexOf('，'),
    prefix.lastIndexOf(','),
    prefix.lastIndexOf('。')
  );
  if (clauseIdx >= Math.floor(maxChars * 0.55)) {
    const clause = clean.slice(0, clauseIdx).trim();
    if (clause) return clause;
  }
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
};

const extractCorrelatorCalibrations = (rawSummary) => {
  const empty = { fixability: '', rootCause: '', rsi: '' };
  if (typeof rawSummary !== 'string' || !rawSummary.trim()) return empty;
  const fixMatch = /^[ \t]*(?:[-*•]\s*)?\*{0,2}建议可修复性校准\*{0,2}[：:]\s*([^\r\n]+)$/mu.exec(rawSummary);
  const rootMatch = /^[ \t]*(?:[-*•]\s*)?\*{0,2}建议手打定位校准\*{0,2}[：:]\s*([^\r\n]+)$/mu.exec(rawSummary);
  const rsiMatch = /^[ \t]*(?:[-*•]\s*)?\*{0,2}建议手打\s*RSI\s*校准\*{0,2}[：:]\s*([^\r\n]+)$/mu.exec(rawSummary);
  let rsi = rsiMatch?.[1] ? compactCalibrationNote(rsiMatch[1], 50) : '';
  if (!rsi && /手打\s*RSI[^\r\n]*(?:矛盾|已实现|已具备)/u.test(rawSummary)) {
    const rewriteMatch = /建议改写为[「“"]([^」”"\r\n]+)[」”"]/u.exec(rawSummary);
    if (rewriteMatch?.[1]) rsi = compactCalibrationNote(rewriteMatch[1], 50);
  }
  return {
    fixability: fixMatch?.[1] ? compactCalibrationNote(fixMatch[1], 80) : '',
    rootCause: rootMatch?.[1] ? compactCalibrationNote(rootMatch[1], 49) : '',
    rsi
  };
};

const extractCorrelatorCalibration = (rawSummary) => extractCorrelatorCalibrations(rawSummary).rsi;

const cleanCorrelatorSection = (rawSummary) => {
  if (typeof rawSummary !== 'string' || !rawSummary.trim()) return '';
  return rawSummary
    .trim()
    .replace(/(?:\r?\n|^)##\s*最终结论[^\r\n]*[\s\S]*$/u, '')
    .replace(/^(?:#{1,4}\s*(?:\d+\.\s*)?(?:交叉核验|增量交叉核验|反方视角|代码与替代假设排查)[^\r\n]*\r?\n+)+/iu, '')
    .replace(/^\s*(?:[-*•]|\d+\.)?\s*\*{0,2}(?:建议可修复性校准|建议手打定位校准|建议手打\s*RSI\s*校准|手打\s*(?:定位|RSI)[^：\r\n]*)\*{0,2}\s*[：:][^\r\n]*$/gimu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
};

const detectDeepVerdictConflict = (forensicsSummary, correlatorSummary) => {
  if (!forensicsSummary || !correlatorSummary) return false;
  const cal = extractCorrelatorCalibrations(correlatorSummary);
  if (cal.fixability) return false;
  const polarity = (text) => {
    if (/证据不足|待补采/u.test(text)) return 'INSUFFICIENT';
    if (/不可代码修复|无需改代码|当前源码已修复|历史旧版缺陷/u.test(text)) return 'NON_FIXABLE';
    if (/可代码修复/u.test(text)) return 'FIXABLE';
    return 'UNKNOWN';
  };
  const fLine = /^-\s*\*\*(?:可修复性判定|问题性质)\*\*[：:]\s*([^\r\n]+)/mu.exec(forensicsSummary)?.[1] ?? '';
  const fPol = polarity(fLine);
  const cPol = polarity(correlatorSummary);
  return fPol !== 'UNKNOWN' && cPol !== 'UNKNOWN' && fPol !== cPol;
};

const buildFollowupRepairPrompt = ({ grounding, correlatorSummary }) => {
  const lines = [
    '宿主确定性代码核验与交叉核对发现以下问题，请定向核实源码（最多 2 轮只读工具调用）后直接输出修正后的完整脱敏 Markdown 报告（保持 `## 1.`~`## 6.` 与末尾 `## 最终结论（手打速记版）`）：'
  ];
  if (Array.isArray(grounding?.issues) && grounding.issues.length > 0) {
    lines.push('', '待修正核验项：');
    for (const issue of grounding.issues.slice(0, 8)) {
      lines.push(`- ${issue}`);
    }
  }
  if (correlatorSummary?.trim()) {
    lines.push('', '反方代码核验意见（若成立请直接统一修正第 3 节与最终结论；若反驳请给出源码行号实证）：');
    lines.push(correlatorSummary.trim().slice(0, 1400));
  }
  lines.push('', '严禁输出调试注脚或字数核对行，确保手打定位结论 < 50 字、手打 RSI 改进 ≤ 50 字。');
  return lines.join('\n');
};

const synthesizeDeepHandoffReport = ({ bundle, forensicsSummary, correlatorSummary, symptom }) => {
  let baseReport = forensicsSummary?.trim()
    ? forensicsSummary.trim()
    : (bundle.offlineHandoffMarkdown || renderOfflineHandoffReport(bundle));
  const calibrations = extractCorrelatorCalibrations(correlatorSummary);
  const calibratedRsi = calibrations.rsi;
  let cleanCorrelator = cleanCorrelatorSection(correlatorSummary);
  const parts = [];
  const finalConclusionRe = /(\r?\n|^)(##\s*最终结论[^\r\n]*[\s\S]*)$/u;
  const finalMatch = cleanCorrelator ? finalConclusionRe.exec(baseReport) : null;

  if (finalMatch && typeof finalMatch.index === 'number') {
    let beforeFinal = baseReport.slice(0, finalMatch.index).trimEnd();
    let finalBlock = finalMatch[2].trim();
    if (calibrations.fixability) {
      beforeFinal = beforeFinal.replace(/^(- \*\*可修复性判定\*\*[：:]\s*)(.+)$/mu, `$1${calibrations.fixability}`);
      finalBlock = finalBlock.replace(/^(- \*\*问题性质\*\*[：:]\s*)(.+)$/mu, `$1${calibrations.fixability}`);
    }
    if (calibrations.rootCause) {
      const rootLineRe = /^(- \*\*手打定位结论\*\*(?:（[^）]*）)?[：:]\s*)(.+)$/mu;
      const existingRoot = rootLineRe.exec(finalBlock)?.[2]?.trim() ?? '';
      const existingIsComplete = Boolean(existingRoot) && existingRoot.length < 50 && !existingRoot.endsWith('…');
      const skipTruncatedOverwrite = !calibrations.fixability && existingIsComplete && calibrations.rootCause.endsWith('…');
      if (!skipTruncatedOverwrite) {
        finalBlock = finalBlock.replace(rootLineRe, `$1${calibrations.rootCause}`);
      }
    }
    if (calibratedRsi) {
      const rsiLineRe = /^(- \*\*手打\s*RSI\s*改进\*\*(?:（[^）]*）)?[：:]\s*)(.+)$/mu;
      if (rsiLineRe.test(finalBlock)) {
        finalBlock = finalBlock.replace(rsiLineRe, `$1${calibratedRsi}`);
        cleanCorrelator = cleanCorrelator.replace(
          /有矛盾[^。\r\n]*建议改写为[「“"][^」”"\r\n]+[」”"]/u,
          `已按源码契约校准末尾手打 RSI 改进为「${calibratedRsi}」`
        );
      }
    }
    if (beforeFinal) parts.push(beforeFinal);
    parts.push('');
    parts.push('---');
    parts.push('');
    parts.push('## 7. 交叉核验与替代假设补充（代码/机制子Agent）');
    parts.push(cleanCorrelator);
    parts.push('');
    parts.push('---');
    parts.push('');
    parts.push(finalBlock);
  } else {
    parts.push(baseReport);
    if (cleanCorrelator) {
      parts.push('');
      parts.push('---');
      parts.push('');
      parts.push('## 7. 交叉核验与替代假设补充（代码/机制子Agent）');
      parts.push(cleanCorrelator);
    }
  }
  if (symptom && !baseReport.includes(symptom.slice(0, 24))) {
    parts.push('');
    parts.push(`> 附：用户补充现场现象 — ${symptom}`);
  }
  return redactDiagnosticText(parts.join('\n'));
};

export function createDiagnosisSubagentCoordinator({
  runId = `run-${randomUUID().slice(0, 8)}`,
  subagentCoordinator,
  stores = {},
  ensureReadonlyWorkspace,
  emitEvent = () => {},
  trajectory,
  logger = console
} = {}) {
  let diagnosisSeq = 0;
  const targetFailureCounts = new Map();

  const buildTargetCircuitKey = (toolName, input = {}, resolvedDepth = '') => [
    toolName,
    typeof input.threadId === 'string' ? input.threadId.trim() : '',
    typeof input.runId === 'string' ? input.runId.trim() : '',
    typeof input.titleQuery === 'string' ? input.titleQuery.trim().toLowerCase() : '',
    resolvedDepth
  ].join('::');

  const withTargetCircuitBreaker = async (toolName, targetKey, fn) => {
    const priorFailures = targetFailureCounts.get(targetKey) ?? 0;
    if (priorFailures >= TARGET_FAILURE_CIRCUIT_THRESHOLD) {
      return toJsonSafeDiagnosticOutput({
        ok: false,
        errorCode: 'DIAGNOSIS_TARGET_CIRCUIT_OPEN',
        circuitBroken: true,
        consecutiveFailures: priorFailures,
        message: `同一诊断目标连续失败已达 ${priorFailures} 次，已触发局部熔断；请改用只读日志/工作区工具或检查目标参数，勿重复调用相同目标。`
      });
    }
    try {
      const clean = toJsonSafeDiagnosticOutput(await fn());
      if (clean.ok === false && clean.errorCode !== 'DIAGNOSIS_TARGET_REQUIRED') {
        targetFailureCounts.set(targetKey, priorFailures + 1);
      } else if (clean.ok === true) {
        targetFailureCounts.delete(targetKey);
      }
      return clean;
    } catch (error) {
      targetFailureCounts.set(targetKey, priorFailures + 1);
      throw error;
    }
  };

  const emitDiagnosisEvent = (kind, payload) => {
    try {
      emitEvent(kind, payload);
    } catch {
      // Telemetry emission must never break diagnosis.
    }
    if (trajectory && typeof trajectory.append === 'function' && kind === 'diagnosis.completed') {
      void trajectory.append({
        runId,
        aggregateType: 'TaskRun',
        aggregateId: runId,
        kind: 'TaskDiagnosisCompleted',
        payload,
        sensitivity: 'INTERNAL'
      }).catch(() => {});
    }
  };

  const listTasks = async (input = {}) => toJsonSafeDiagnosticOutput(await listDiagnosableTasks({
    ...stores,
    limit: input.limit,
    query: input.query,
    stateFilter: input.stateFilter
  }));

  const inspectTask = async (input = {}) => {
    if (!input.threadId && !input.runId && !input.titleQuery) {
      const listed = await listTasks({ limit: 10 });
      return toJsonSafeDiagnosticOutput({
        ok: false,
        errorCode: 'DIAGNOSIS_TARGET_REQUIRED',
        message: '请提供 threadId、runId 或 titleQuery 指定要定位的任务。',
        recentTasks: listed.tasks
      });
    }
    const circuitKey = buildTargetCircuitKey('diagnostics.inspect_task', input);
    return withTargetCircuitBreaker('diagnostics.inspect_task', circuitKey, () => collectTaskDiagnosticBundle({
      ...stores,
      threadId: input.threadId,
      runId: input.runId,
      titleQuery: input.titleQuery,
      maxEventsPerRun: input.maxEventsPerRun,
      maxLogLines: input.maxLogLines,
      includeOfflineReport: true
    }));
  };

  const getEventDetail = async (input = {}) => toJsonSafeDiagnosticOutput(await readTaskDiagnosticEventDetail({
    ...stores,
    runId: input.runId,
    eventId: input.eventId,
    sequence: input.sequence,
    toolCallId: input.toolCallId,
    maxChars: input.maxChars
  }));

  const readProcessLog = async (input = {}) => toJsonSafeDiagnosticOutput(await readTaskDiagnosticProcessLog({
    ...stores,
    runId: input.runId,
    outputDigest: input.outputDigest,
    stream: input.stream,
    offsetChars: input.offsetChars,
    maxChars: input.maxChars
  }));

  const readHostLogs = async (input = {}) => toJsonSafeDiagnosticOutput(await readTaskDiagnosticHostLogs({
    logDir: stores.logDir,
    runIds: input.runId ? [input.runId] : input.runIds,
    threadId: input.threadId,
    startMs: input.startMs,
    endMs: input.endMs,
    query: input.query,
    level: input.level,
    maxLines: input.maxLines
  }));

  const aggregateRsi = async (input = {}) => {
    const workspaceOnly = input.workspaceOnly === true;
    const sinceDays = Number.isInteger(input.sinceDays) ? Math.min(Math.max(1, input.sinceDays), 365) : undefined;
    const limit = Number.isInteger(input.limit) ? Math.min(Math.max(1, input.limit), 100) : undefined;
    const circuitKey = buildTargetCircuitKey('diagnostics.aggregate_rsi', {
      workspaceOnly,
      limit: limit ?? 30,
      sinceDays: sinceDays ?? 0
    });
    return withTargetCircuitBreaker('diagnostics.aggregate_rsi', circuitKey, async () =>
      toJsonSafeDiagnosticOutput(await aggregateCrossTaskRsi({
        ...stores,
        workspaceRoot: workspaceOnly ? stores.workspaceRoot : undefined,
        ...(limit !== undefined ? { limit } : {}),
        ...(sinceDays !== undefined ? { sinceMs: Date.now() - sinceDays * 86_400_000 } : {})
      })));
  };

  const resolveAutoDepth = (bundle) => {
    if (bundle?.evidenceAssessment?.level !== 'CONFIRMED') return 'deep';
    const signals = Array.isArray(bundle?.preliminarySignals) ? bundle.preliminarySignals : [];
    if (signals.some((s) => s.code === 'RUN_STILL_LIVE_OR_CRASHED' || s.code === 'SUBAGENT_FAILURE')) return 'deep';
    const taxonomyCount = Object.keys(bundle?.failureStats?.byTaxonomy ?? {}).length;
    if (taxonomyCount >= 2) return 'deep';
    return 'standard';
  };

  const resolveAdaptiveDiagnosisRounds = (bundle) => {
    const hasPreSlicedSnippets = Boolean(bundle?.toolSourceSnippets && Object.keys(bundle.toolSourceSnippets).length > 0);
    const needsTargetProjectReads = Boolean(bundle?.failureStats?.byTaxonomy?.SHELL_COMMAND_FAILURE)
      || (bundle?.preliminarySignals ?? []).some((s) => s.code === 'VERIFICATION_FAILED' || s.code === 'SHELL_COMMAND_FAILURE');
    const hasDiscoveredStackTargets = Boolean(bundle?.toolSourceIndex?.['discovered.stack_or_target']?.length);
    const slicedFiles = new Set(Object.keys(bundle?.toolSourceSnippets ?? {}));
    const indexedFiles = new Set(Object.values(bundle?.toolSourceIndex ?? {}).flat().filter((item) => typeof item === 'string'));
    let uncoveredIndexedFiles = 0;
    for (const f of indexedFiles) {
      if (!slicedFiles.has(f)) uncoveredIndexedFiles += 1;
    }
    const multiTaxonomy = Object.keys(bundle?.failureStats?.byTaxonomy ?? {}).length >= 2;
    const multiRunLineage = (bundle?.runCount ?? 0) >= 2;
    const complexity = (needsTargetProjectReads ? 2 : 0)
      + (hasDiscoveredStackTargets ? 2 : 0)
      + (uncoveredIndexedFiles > 0 ? 1 : 0)
      + (multiTaxonomy ? 1 : 0)
      + (multiRunLineage ? 1 : 0);

    if (!hasPreSlicedSnippets) {
      if (complexity >= 3) {
        return { standardMaxRounds: 5, deepMaxRounds: 8 };
      }
      return {
        standardMaxRounds: STANDARD_DIAGNOSIS_MAX_TOOL_ROUNDS,
        deepMaxRounds: DEEP_DIAGNOSIS_MAX_TOOL_ROUNDS
      };
    }
    if (complexity === 0) return { standardMaxRounds: STANDARD_DIAGNOSIS_SLICED_MAX_TOOL_ROUNDS, deepMaxRounds: DEEP_DIAGNOSIS_SLICED_MAX_TOOL_ROUNDS };
    if (complexity === 1) return { standardMaxRounds: 4, deepMaxRounds: 6 };
    return { standardMaxRounds: 5, deepMaxRounds: 8 };
  };

  const diagnoseTask = async (input = {}, context = {}) => {
    const threadId = typeof input.threadId === 'string' && input.threadId.trim() ? input.threadId.trim() : undefined;
    const targetRunId = typeof input.runId === 'string' && input.runId.trim() ? input.runId.trim() : undefined;
    const titleQuery = typeof input.titleQuery === 'string' && input.titleQuery.trim() ? input.titleQuery.trim() : undefined;
    if (!threadId && !targetRunId && !titleQuery) {
      const listed = await listTasks({ limit: 10 });
      return toJsonSafeDiagnosticOutput({
        ok: false,
        errorCode: 'DIAGNOSIS_TARGET_REQUIRED',
        message: '未指定要定位的目标任务。请通过 threadId、runId 或 titleQuery 指定，或先用 user.clarify 让用户从 recentTasks 中选择。',
        recentTasks: listed.tasks
      });
    }

    const requestedDepth = input.depth === 'deep' ? 'deep' : input.depth === 'auto' ? 'auto' : 'standard';
    const circuitKey = buildTargetCircuitKey('diagnostics.diagnose_task', { threadId, runId: targetRunId, titleQuery }, requestedDepth);
    return withTargetCircuitBreaker('diagnostics.diagnose_task', circuitKey, async () => {
      diagnosisSeq += 1;
      const diagnosisId = `diag-${diagnosisSeq}-${randomUUID().slice(0, 6)}`;
      const symptom = typeof input.symptom === 'string' && input.symptom.trim()
        ? redactDiagnosticText(input.symptom.trim().slice(0, 2000))
        : '';
      const modelTier = ['fast', 'default', 'reasoning'].includes(input.modelTier) ? input.modelTier : 'reasoning';
      const modelId = typeof input.modelId === 'string' && input.modelId.trim() ? input.modelId.trim() : undefined;
      const timeoutMs = Number.isInteger(input.timeoutMs)
        ? Math.min(Math.max(15_000, input.timeoutMs), MAX_DIAGNOSIS_TIMEOUT_MS)
        : DEFAULT_DIAGNOSIS_TIMEOUT_MS;

      const bundle = await collectTaskDiagnosticBundle({
        ...stores,
        threadId,
        runId: targetRunId,
        titleQuery,
        includeOfflineReport: true
      });
      const depth = requestedDepth === 'auto' ? resolveAutoDepth(bundle) : requestedDepth;
      const { standardMaxRounds, deepMaxRounds } = resolveAdaptiveDiagnosisRounds(bundle);

      emitDiagnosisEvent('diagnosis.started', {
        diagnosisId,
        targetThreadId: bundle.threadId,
        targetTitle: bundle.thread?.title,
        targetRunCount: bundle.runCount,
        depth,
        ...(requestedDepth === 'auto' ? { requestedDepth: 'auto' } : {}),
        ...(modelId ? { requestedModelId: modelId } : {}),
        preliminarySignalCodes: (bundle.preliminarySignals ?? []).map((s) => s.code)
      });

      const targetMeta = sanitizeDiagnosticJson({
        ...(bundle.threadId ? { threadId: bundle.threadId } : {}),
        ...(bundle.thread?.title !== undefined ? { title: bundle.thread.title } : {}),
        ...(bundle.thread?.state !== undefined ? { state: bundle.thread.state } : {}),
        ...(bundle.thread?.workspaceLabel !== undefined ? { workspaceLabel: bundle.thread.workspaceLabel } : {}),
        runCount: bundle.runCount,
        runIds: (bundle.runs ?? []).map((r) => r.runId),
        totalHardFailures: bundle.totalHardFailures,
        warnings: Array.isArray(bundle.warnings) ? bundle.warnings : [],
        preliminarySignals: Array.isArray(bundle.preliminarySignals) ? bundle.preliminarySignals : []
      });
      const topRsiSuggestions = sanitizeDiagnosticJson(Array.isArray(bundle.rsiSuggestions) ? bundle.rsiSuggestions : []);
      const topRsiShortNote = typeof bundle.rsiShortNote === 'string' && bundle.rsiShortNote ? bundle.rsiShortNote : undefined;

      if (!subagentCoordinator || typeof subagentCoordinator.runParallel !== 'function') {
        const fallbackMarkdown = redactDiagnosticText(bundle.offlineHandoffMarkdown || renderOfflineHandoffReport(bundle));
        emitDiagnosisEvent('diagnosis.completed', {
          diagnosisId,
          targetThreadId: bundle.threadId,
          depth,
          fallbackUsed: true,
          reason: 'SUBAGENT_COORDINATOR_UNAVAILABLE'
        });
        return toJsonSafeDiagnosticOutput({
          ok: true,
          diagnosisId,
          depth,
          target: targetMeta,
          ...(bundle.evidenceAssessment ? { evidenceAssessment: bundle.evidenceAssessment } : {}),
          ...(bundle.failureStats ? { failureStats: bundle.failureStats } : {}),
          ...(Array.isArray(bundle.failureEvents) && bundle.failureEvents.length > 0 ? { failureEvents: bundle.failureEvents } : {}),
          rsiSuggestions: topRsiSuggestions,
          ...(topRsiShortNote ? { rsiShortNote: topRsiShortNote } : {}),
          fallbackUsed: true,
          redactionApplied: true,
          handoffMarkdown: fallbackMarkdown,
          offlineSummaryMarkdown: fallbackMarkdown
        });
      }

      if (typeof ensureReadonlyWorkspace === 'function') {
        try {
          await ensureReadonlyWorkspace();
        } catch (error) {
          logger?.warn?.(`diagnosis readonly workspace prep failed | diagnosisId=${diagnosisId} | error=${error?.message ?? error}`);
        }
      }

      const tasks = [
        {
          id: `diag_rc_${diagnosisSeq}`,
          name: depth === 'deep' ? '日志与轨迹取证子Agent' : '问题定位子Agent',
          mode: 'readonly',
          skipWorkspaceClaim: true,
          goal: buildForensicsSubagentGoal({ bundle, symptom, deep: depth === 'deep' }),
          contextMode: 'fresh',
          modelTier,
          ...(modelId ? { modelId } : {}),
          maxToolRounds: depth === 'deep' ? deepMaxRounds : standardMaxRounds,
          timeoutMs
        }
      ];
      if (depth === 'deep') {
        tasks.push({
          id: `diag_corr_${diagnosisSeq}`,
          name: '代码与替代假设排查子Agent',
          mode: 'readonly',
          skipWorkspaceClaim: true,
          goal: buildCorrelatorSubagentGoal({ bundle, symptom }),
          contextMode: 'fresh',
          modelTier,
          ...(modelId ? { modelId } : {}),
          maxToolRounds: deepMaxRounds,
          timeoutMs
        });
      }

      let parallelResult;
      try {
        parallelResult = await subagentCoordinator.runParallel(
          {
            tasks,
            maxConcurrency: depth === 'deep' ? 2 : 1,
            waitMode: 'all'
          },
          context
        );
      } catch (error) {
        logger?.warn?.(`diagnosis subagent fallback | diagnosisId=${diagnosisId} | error=${error?.message ?? error}`);
        const fallbackMarkdown = redactDiagnosticText(bundle.offlineHandoffMarkdown || renderOfflineHandoffReport(bundle));
        emitDiagnosisEvent('diagnosis.completed', {
          diagnosisId,
          targetThreadId: bundle.threadId,
          depth,
          fallbackUsed: true,
          error: error instanceof Error ? error.message : String(error)
        });
        return toJsonSafeDiagnosticOutput({
          ok: true,
          diagnosisId,
          depth,
          target: targetMeta,
          ...(bundle.evidenceAssessment ? { evidenceAssessment: bundle.evidenceAssessment } : {}),
          ...(bundle.failureStats ? { failureStats: bundle.failureStats } : {}),
          ...(Array.isArray(bundle.failureEvents) && bundle.failureEvents.length > 0 ? { failureEvents: bundle.failureEvents } : {}),
          rsiSuggestions: topRsiSuggestions,
          ...(topRsiShortNote ? { rsiShortNote: topRsiShortNote } : {}),
          fallbackUsed: true,
          fallbackReason: error instanceof Error ? error.message : String(error),
          redactionApplied: true,
          handoffMarkdown: fallbackMarkdown,
          offlineSummaryMarkdown: fallbackMarkdown
        });
      }

      const subResults = Array.isArray(parallelResult?.results) ? parallelResult.results : [];
      const forensicsRes = subResults.find((item) => item.id === `diag_rc_${diagnosisSeq}`) ?? subResults[0];
      const correlatorRes = depth === 'deep'
        ? subResults.find((item) => item.id === `diag_corr_${diagnosisSeq}`)
        : undefined;

      const [forensicsSummary, correlatorSummary] = await Promise.all([
        extractFullSubagentSummary(subagentCoordinator, forensicsRes),
        extractFullSubagentSummary(subagentCoordinator, correlatorRes)
      ]);
      const forensicsOk = forensicsSummary.length > 0;
      const correlatorOk = correlatorSummary.length > 0;
      const fallbackUsed = !forensicsOk && !correlatorOk;

      let rawHandoffMarkdown = fallbackUsed
        ? redactDiagnosticText(bundle.offlineHandoffMarkdown || renderOfflineHandoffReport(bundle))
        : depth === 'deep'
          ? synthesizeDeepHandoffReport({
              bundle,
              forensicsSummary,
              correlatorSummary,
              symptom
            })
          : redactDiagnosticText(forensicsSummary);

      const effectiveWorkspaceCwd = stores.workspaceRoot || bundle.thread?.cwd || '';
      let grounding = verifyDiagnosisReportGrounding(rawHandoffMarkdown, {
        workspaceCwd: effectiveWorkspaceCwd,
        bundle
      });
      const hasDeepConflict = depth === 'deep' && forensicsOk && correlatorOk
        && detectDeepVerdictConflict(forensicsSummary, correlatorSummary);
      let repairFollowupUsed = false;

      if (!fallbackUsed && typeof subagentCoordinator?.followup === 'function'
        && forensicsOk && forensicsRes?.id && (grounding.needsRepair || hasDeepConflict)) {
        try {
          const followupRes = await subagentCoordinator.followup(
            {
              subagentId: forensicsRes.id,
              maxToolRounds: 2,
              timeoutMs: Math.min(90_000, timeoutMs),
              modelTier,
              ...(modelId ? { modelId } : {}),
              message: buildFollowupRepairPrompt({
                grounding,
                correlatorSummary: depth === 'deep' ? correlatorSummary : ''
              })
            },
            context
          );
          const repairedText = await extractFullSubagentSummary(subagentCoordinator, followupRes);
          if (repairedText && repairedText.includes('# DDA 任务')) {
            repairFollowupUsed = true;
            rawHandoffMarkdown = depth === 'deep'
              ? synthesizeDeepHandoffReport({
                  bundle,
                  forensicsSummary: repairedText,
                  correlatorSummary,
                  symptom
                })
              : redactDiagnosticText(repairedText);
            grounding = verifyDiagnosisReportGrounding(rawHandoffMarkdown, {
              workspaceCwd: effectiveWorkspaceCwd,
              bundle
            });
          }
        } catch (error) {
          logger?.warn?.(`diagnosis followup repair skipped | diagnosisId=${diagnosisId} | error=${error?.message ?? error}`);
        }
      }

      const validated = validateAndNormalizeDiagnosisReport(rawHandoffMarkdown, bundle, { grounding });
      const handoffMarkdown = validated.markdown;
      const postGrounding = verifyDiagnosisReportGrounding(handoffMarkdown, {
        workspaceCwd: effectiveWorkspaceCwd,
        bundle
      });
      const rubric = scoreDiagnosisReportRubric(handoffMarkdown, bundle, postGrounding);
      const diagnosisQuality = sanitizeDiagnosticJson({
        score: rubric.score,
        grade: rubric.grade,
        groundingChecked: postGrounding.checked,
        groundingOk: !postGrounding.needsRepair,
        repairFollowupUsed,
        deductions: rubric.deductions
      });

      const subagentSummaries = subResults.map((item) => ({
        id: String(item.id ?? ''),
        name: String(item.name ?? item.id ?? ''),
        ok: isSubagentResultOk(item),
        state: resolveSubagentResultState(item),
        ...(item.model ? { model: item.model } : {}),
        ...(item.errorCode ? { errorCode: item.errorCode } : {}),
        ...(Number.isFinite(item.durationMs) ? { durationMs: item.durationMs } : {})
      }));

      emitDiagnosisEvent('diagnosis.completed', {
        diagnosisId,
        targetThreadId: bundle.threadId,
        depth,
        ...(modelId ? { requestedModelId: modelId } : {}),
        fallbackUsed,
        ...(bundle.evidenceAssessment?.level ? { evidenceLevel: bundle.evidenceAssessment.level } : {}),
        ...(validated.gateApplied ? { evidenceGateApplied: true } : {}),
        ...(validated.warnings.length > 0 ? { reportValidationWarnings: validated.warnings } : {}),
        ...(diagnosisQuality ? { diagnosisQuality } : {}),
        subagents: subagentSummaries
      });

      return toJsonSafeDiagnosticOutput({
        ok: true,
        diagnosisId,
        depth,
        target: targetMeta,
        ...(bundle.evidenceAssessment ? { evidenceAssessment: bundle.evidenceAssessment } : {}),
        ...(bundle.firstFailureAnchor ? { firstFailureAnchor: bundle.firstFailureAnchor } : {}),
        ...(bundle.failureStats ? { failureStats: bundle.failureStats } : {}),
        ...(Array.isArray(bundle.failureEvents) && bundle.failureEvents.length > 0
          ? { failureEvents: fallbackUsed ? bundle.failureEvents : bundle.failureEvents.slice(0, 8) }
          : {}),
        ...(validated.warnings.length > 0 ? { reportValidationWarnings: validated.warnings } : {}),
        ...(validated.gateApplied ? { evidenceGateApplied: true } : {}),
        ...(diagnosisQuality ? { diagnosisQuality } : {}),
        rsiSuggestions: topRsiSuggestions,
        ...(topRsiShortNote ? { rsiShortNote: topRsiShortNote } : {}),
        fallbackUsed,
        redactionApplied: true,
        subagents: subagentSummaries,
        handoffMarkdown,
        ...(fallbackUsed ? { offlineSummaryMarkdown: redactDiagnosticText(bundle.offlineHandoffMarkdown || '') } : {})
      });
    });
  };

  return {
    listTasks,
    inspectTask,
    getEventDetail,
    readProcessLog,
    readHostLogs,
    aggregateRsi,
    diagnoseTask
  };
}

export const diagnosisPlugin = (coordinator) => cordisPlugin((ctx) => {
  ctx.provide('diagnosis', coordinator);
}, 'task-diagnosis');

export const DIAGNOSTICS_LIST_TASKS_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    query: { type: 'string', maxLength: 160 },
    stateFilter: { type: 'string', enum: ['ALL', 'HAS_ERRORS', 'ATTENTION', 'FAILED', 'PAUSED', 'RUNNING', 'COMPLETED', 'IDLE'] },
    limit: { type: 'integer', minimum: 1, maximum: 50 }
  }
});

export const DIAGNOSTICS_INSPECT_TASK_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    threadId: { type: 'string', minLength: 1, maxLength: 240 },
    runId: { type: 'string', minLength: 1, maxLength: 240 },
    titleQuery: { type: 'string', minLength: 1, maxLength: 240 },
    maxEventsPerRun: { type: 'integer', minimum: 20, maximum: 300 },
    maxLogLines: { type: 'integer', minimum: 10, maximum: 200 }
  }
});

export const DIAGNOSTICS_GET_EVENT_DETAIL_SCHEMA = Object.freeze({
  type: 'object',
  required: ['runId'],
  additionalProperties: false,
  properties: {
    runId: { type: 'string', minLength: 1, maxLength: 240 },
    eventId: { type: 'string', minLength: 1, maxLength: 240 },
    sequence: { type: 'integer', minimum: 0 },
    toolCallId: { type: 'string', minLength: 1, maxLength: 240 },
    maxChars: { type: 'integer', minimum: 512, maximum: 16000 }
  }
});

export const DIAGNOSTICS_READ_PROCESS_LOG_SCHEMA = Object.freeze({
  type: 'object',
  required: ['runId'],
  additionalProperties: false,
  properties: {
    runId: { type: 'string', minLength: 1, maxLength: 240 },
    outputDigest: { type: 'string', minLength: 1, maxLength: 240 },
    stream: { type: 'string', enum: ['both', 'stderr', 'stdout'] },
    offsetChars: { type: 'integer', minimum: 0 },
    maxChars: { type: 'integer', minimum: 256, maximum: 24000 }
  }
});

export const DIAGNOSTICS_READ_HOST_LOGS_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    runId: { type: 'string', minLength: 1, maxLength: 240 },
    threadId: { type: 'string', minLength: 1, maxLength: 240 },
    query: { type: 'string', minLength: 1, maxLength: 160 },
    level: { type: 'string', enum: ['ALL', 'WARN_OR_ERROR', 'ERROR', 'WARN', 'INFO', 'FATAL'] },
    startMs: { type: 'integer', minimum: 0 },
    endMs: { type: 'integer', minimum: 0 },
    maxLines: { type: 'integer', minimum: 1, maximum: 200 }
  }
});

export const DIAGNOSTICS_AGGREGATE_RSI_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    workspaceOnly: { type: 'boolean' },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
    sinceDays: { type: 'integer', minimum: 1, maximum: 365 }
  }
});

export const DIAGNOSTICS_DIAGNOSE_TASK_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    threadId: { type: 'string', minLength: 1, maxLength: 240 },
    runId: { type: 'string', minLength: 1, maxLength: 240 },
    titleQuery: { type: 'string', minLength: 1, maxLength: 240 },
    symptom: { type: 'string', maxLength: 2000 },
    depth: { type: 'string', enum: ['auto', 'standard', 'deep'] },
    modelTier: { type: 'string', enum: ['fast', 'default', 'reasoning'] },
    modelId: { type: 'string', maxLength: 200 },
    timeoutMs: { type: 'integer', minimum: 15000, maximum: MAX_DIAGNOSIS_TIMEOUT_MS }
  }
});

/**
 * Register governed, strictly read-only task-diagnosis tools on the parent
 * ToolRegistry. Safe to expose in read-only steps and never relaxes host
 * protected path guards.
 */
export function registerDiagnosisTools(toolRegistry, coordinator) {
  if (!toolRegistry || !coordinator) return;

  toolRegistry.register({
    name: 'diagnostics.list_tasks',
    description: 'List local DDA tasks/threads (title, state, project, updatedAt, internal error counts, recovery/failure status) so the user or agent can filter tasks that contain errors (stateFilter="HAS_ERRORS" or "ATTENTION") and choose which task to diagnose.',
    inputSchema: DIAGNOSTICS_LIST_TASKS_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: (input) => coordinator.listTasks(input)
  });

  toolRegistry.register({
    name: 'diagnostics.inspect_task',
    description: 'Collect a governed, secret-redacted local forensic evidence bundle for a DDA task (threadId, runId, or titleQuery): full sourceRunId run lineage, TaskRunFailed details, continuation snapshots, failed tool/command/lease/approval/verification events, saved process log tails, correlated desktop/runtime host logs, and rule-based RSI (Recursive Self-Improvement) suggestions.',
    inputSchema: DIAGNOSTICS_INSPECT_TASK_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: (input) => coordinator.inspectTask(input)
  });

  toolRegistry.register({
    name: 'diagnostics.get_event_detail',
    description: 'Read a single secret-redacted trajectory event payload (plus immediate prev/next neighbor events) by runId + eventId/sequence/toolCallId to drill down into exact tool failure parameters, error codes, HTTP status, and error messages.',
    inputSchema: DIAGNOSTICS_GET_EVENT_DETAIL_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: (input) => coordinator.getEventDetail(input)
  });

  toolRegistry.register({
    name: 'diagnostics.read_process_log',
    description: 'Read a paginated, secret-redacted excerpt of a saved process stdout/stderr log captured during a previous DDA run.',
    inputSchema: DIAGNOSTICS_READ_PROCESS_LOG_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: (input) => coordinator.readProcessLog(input)
  });

  toolRegistry.register({
    name: 'diagnostics.read_host_logs',
    description: 'Search and filter secret-redacted local DDA host logs (desktop-*.log and runtime-*.log) by runId, threadId, time window, level, or keyword.',
    inputSchema: DIAGNOSTICS_READ_HOST_LOGS_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: (input) => coordinator.readHostLogs(input)
  });

  toolRegistry.register({
    name: 'diagnostics.aggregate_rsi',
    description: 'Aggregate recurring error codes, failure tools, high-turn path anomalies, and ranked systemic RSI (Recursive Self-Improvement) backlog items across multiple local DDA tasks. Strictly read-only and redacted; never enables skills or modifies runtime policy automatically.',
    inputSchema: DIAGNOSTICS_AGGREGATE_RSI_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: (input) => coordinator.aggregateRsi(input)
  });

  toolRegistry.register({
    name: 'diagnostics.diagnose_task',
    description: 'Launch an isolated read-only Issue-Diagnosis Subagent (问题定位子Agent) for a selected DDA task (threadId, runId, or titleQuery). Automatically collects secret-redacted local trajectory, process logs, continuation snapshots, execution state, and desktop/runtime host logs, performs root-cause analysis (standard=1 forensics subagent, deep=2 parallel forensics+code correlator subagents), and returns a copy-ready redacted Root-Cause Handoff Report with systemic RSI (Recursive Self-Improvement) suggestions.',
    inputSchema: DIAGNOSTICS_DIAGNOSE_TASK_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: (input, context) => coordinator.diagnoseTask(input, context)
  });
}
