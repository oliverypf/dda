# Windows 测试执行约定

> 当前架构口径：测试应覆盖本地 Memory Journal、Jev Decision Plane、Rule Verifier、Runtime Safety、Approval 和 PolicyLease。文中旧的 OpenViking sidecar 或 LLM Verifier 脚本仅用于历史证据回放，不属于当前发布依赖。

## 默认规则

Windows 各阶段的相互独立测试套件必须并行启动，以缩短反馈时间；不要因为等待一个慢套件而串行等待其他套件。每个套件仍须完整收集输出，任一套件失败时总命令返回非零。

统一入口（在 `desktop` 目录执行）：

```powershell
npm run test:all:parallel
```

该入口同时运行（不含需要独占安装进程/本地 store 的 UI 套件）：

- runtime `npm test` / `npm run test:parallel`（Node test concurrency=6）；
- desktop Vitest `npm test`；
- desktop scripts `npm run test:scripts`（Node test runner）；
- Phase 3 源码标记检查 `npm run test:phase3-evidence`，不能替代行为或实机测试；
- TypeScript `tsc --noEmit`；
- Tauri/Rust 本地 runtime 单元测试（直接运行 `cargo test --lib`，已与废弃的 `build-openviking-sidecar.mjs` 解耦；也可通过 `npm run test:rust` 单跑）；
- 跨平台契约包 `packages/harness-model` 与 `packages/harness-core`（`node --test`）；
- HarmonyOS host 回归 `entry/test/host/*.test.mjs`（仅在检测到 DevEco Studio TypeScript 编译器时执行，否则显式标记 `SKIP`）。

补充说明：`linux-cli` 与 `offloop` 包含 POSIX/Linux 宿主断言与路径假设，默认在 Linux CI 中运行（Windows 如需显式附带 `linux-cli` 可传 `--include-linux-cli` 或运行 `npm run test:linux-cli`）。可通过 `--report <path>` 或 `DDA_TEST_SUMMARY_PATH` 输出每个套件的起止时间、耗时与退出码 JSON 摘要。

如果要在本地一次执行当前全部非安装自动化门禁（并行基础套件 + 9 套隔离浏览器模拟 UI + 严格 UI 规格覆盖门禁）：

```powershell
npm run test:ci
```

注：`test:ui:sim` 的 9 个模拟浏览器 UI 套件现已全部转绿，在 CI 与 `npm run test:ci` 中均作为阻断门禁执行。

不要把并行理解为共享状态可以同时写入：每个测试套件必须使用临时/隔离 store。默认 `hmcodex.db`、线程文件和安装目录不能被多个会改变它们的测试同时使用；发现共享状态时，应先为测试提供独立目录或降低该套件内部并发。

## UI 测试

UI 证据分为隔离浏览器模拟 native bridge 与真实 Tauri/安装包两类；不能把模拟 UI 的通过数当作真实安装包端到端通过数。真实 Tauri 配合模拟模型 provider 的测试也应明确标记 provider 为 fixture。

汇总入口（在 `desktop` 目录执行）：

- 隔离浏览器模拟 UI（共 9 套，先构建最新 `dist` 并为每套分配独立产物目录）：`npm run test:ui:sim`
- 真实安装版 WebView2 UI（共 5 套，严格顺序执行，检查 `DDA_UI_EXE` 或默认安装路径）：`npm run test:ui:installed`
- 严格规格/UI 证据审计门禁（带 `--strict`，不满足时返回退出码 2）：`npm run test:ui:spec-gaps`（非阻断审计用 `npm run audit:ui:spec-gaps`）

| 套件 | 当前调用方式（在 desktop 目录） | 证据范围 |
| --- | --- | --- |
| 历史 UI | `npm run test:ui:history` | 隔离浏览器、模拟 native bridge；历史读取/切换/分页/旧响应隔离/草稿与展开保留 |
| 执行 UI | `npm run test:ui:execution` | 隔离浏览器、模拟 native bridge；角色/text delta、审批响应、跨页完成、取消/迟到事件 |
| 工作区 UI | `npm run test:ui:workspace` | 隔离浏览器、模拟 native bridge；项目与会话切换 |
| 记忆 UI | `npm run test:ui:memory` | 隔离浏览器、模拟 native bridge；敏感性/版本/冲突/插件治理操作 |
| 诊断 UI | `npm run test:ui:diagnostics` | 隔离浏览器、模拟 native bridge；恢复详情、Council 裁决展示与导出反馈 |
| 设置 UI | `npm run test:ui:settings` | 隔离浏览器、模拟 native bridge；模型/路由/桌面设置 |
| 项目归档 UI | `npm run test:ui:project-archive` | 隔离浏览器、模拟 native bridge；项目归档与阻断恢复提示 |
| 归档设置 UI | `npm run test:ui:archive-settings` | 隔离浏览器、模拟 native bridge；归档与设置交互 |
| 任务会话 UI | `npm run test:ui:task-sessions` | 隔离浏览器、模拟 native bridge；多会话隔离、审批归属与工具折叠 |
| 安装版功能 UI | `npm run test:ui` 或按场景使用 `npm run test:ui:task` | 真实 Tauri/WebView2；后者包含模型任务，记录真实配置与调用范围 |
| 安装版安全 UI | `npm run test:ui:security` | 真实 Tauri 与本地模拟模型 provider；审批/拒绝/超时/Verifier/恢复 |
| 安装版断线 UI | `npm run test:ui:disconnect` | 真实安装进程、断线与恢复配置后的任务 |
| 安装版流式 UI | `npm run test:ui:streaming` | 真实安装进程；流式期间 shell/行身份与交互稳定性 |
| 安装版无障碍 UI | `npm run test:ui:accessibility` | 真实安装进程；动效减弱与无障碍属性 |

执行约定：

1. 先完成基础并行套件，构建并冻结本次前端 dist，记录源码及 dist 摘要；模拟 UI 依赖构建产物，不允许测试过期 dist 后宣告当前源码通过（`npm run test:ui:sim` 默认先执行 `build.mjs`）。
2. 模拟基线可通过 `npm run test:ui:sim` 一键顺序采集，或按“历史 UI → 执行 UI → 受影响的工作区 UI”单独采集；不得同时覆盖相同的结果目录。单独运行历史/执行结果默认位于 `.codex-tmp/history-ui/` 与 `.codex-tmp/execution-ui/`，`test:ui:sim` 默认写入 `.codex-tmp/ui-sim/<suite>/`，使用时归档到带版本与时间的证据目录。
3. 安装版功能/任务、安全、断线、流式、无障碍套件会启动/终止应用或操作本地 store，必须通过 `npm run test:ui:installed` 或逐套顺序运行；需要不同发布渠道/候选时先核对安装身份。模拟测试允许浏览不等于安全门已允许执行。
4. 明确保留慢 health/recovery 期间历史可见、慢审计不阻塞已提交终态、非流式/跨页完成、草稿/展开/焦点/阅读位置、1024 混合 delta、600 折叠事件及反复历史切换等回归；无 long task 的固定 fixture 结果不能替代最终安装包 SLO。
5. 逐套记录命令、起止时间、退出码、用例数、构建/安装身份与模拟/真实类别。执行套件不以首个失败掩盖其他可执行结果；若共享状态未清理或后续前置不满足，明确记录阻断而非标通过。必需套件失败、漏跑或缺产物均阻止发布验收通过。

说明：`test:all:parallel` 仅覆盖非 UI 基础并行套件，模拟 UI 与安装版 UI 分别由 `test:ui:sim` 与 `test:ui:installed` 独立汇总；`npm run test:ci` 当前汇总已全绿的基础并行与严格规格门禁（`test:ui:sim` 暂在 CI 中以 `continue-on-error: true` 暴露历史 UI 回归，待修复后合入阻断）。详见[阶段四计划](WINDOWS_PHASE4_IMPLEMENTATION_PLAN.md)和[验收矩阵](WINDOWS_PHASE4_ACCEPTANCE_MATRIX.md)。

## 失败与报告

- 并行任务不得在首个失败后提前退出，必须等待其他任务结束并报告各自 exit code；
- 报告记录每个套件的开始/结束时间、耗时和结果；
- 需要确定性诊断时，可单独重跑失败套件，但最终发布验收仍需使用并行入口加对应 UI 回归。
- runtime 若必须定位并发相关问题，才显式使用 `npm run test:serial`；这不是默认验收路径。
