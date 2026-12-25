# ADR-0027: 引入分层 Epoch 作废语义与同步控制核以保障异步安全（Async Safety）

- Status: Accepted
- Date: 2026-12-25
- Deciders: 用户于 2026-12-25 明确授权实现 ADR-0027（D0–D6 全量落地）
- Supersedes: none（增强并收紧 ADR-0002、ADR-0003、ADR-0024、ADR-0026 的异步边界，不削弱既有约束）
- Related: [ADR-0002](0002-event-driven-run-state.md), [ADR-0003](0003-policy-lease-for-side-effects.md), [ADR-0005](0005-structured-agent-decision-trace.md), [ADR-0024](0024-harness-facade-and-package-split.md), [ADR-0026](0026-remove-read-only-execution-mode.md), [LONG_TERM_DESIGN_INDEX](../LONG_TERM_DESIGN_INDEX.md), [SECURITY_MODEL](../SECURITY_MODEL.md), [STATE_MACHINE](../STATE_MACHINE.md), [PROTOCOL_SPEC](../PROTOCOL_SPEC.md), [PLUGIN_SPEC](../PLUGIN_SPEC.md)

> 本决策已获用户授权并在工作区完成 D0–D6 落地；运行时回滚开关为 `DDA_DISABLE_EPOCH_KERNEL=1`（关闭后退回既有 ADR-0002 / ADR-0003 / ADR-0026 fail-closed 基线）。

## Context

`vHarness / veriDSH` 研究表明，AI Agent Harness 的控制平面在异步 I/O、取消、分支/重试与插件热重载交错时极易产生有状态缺陷（异步安全问题）。`vHarness` 采用微内核架构，将核心控制逻辑收敛于四大 OS 抽象——`AgentTask`、`ContextSpace`、`ActionCap` 与 `ExtensionDomain`——在 `veriPi` 与 `veriDSH` 上的评估阻止了 **440 / 846（52.0%）** 的历史有状态缺陷，通过了全部 17,719 项上游测试并拦截了全部 63 个评估故障场景。

`dda` 与 DeepSeek Harness（DSH）直接同源：运行时构建在 `@deepseek-ai/cordis` 与 `@deepseek-ai/dsh-llm` 之上（见 `runtime/package.json`），子代理协作面沿用了 `ctx.subagents` seam（见 `runtime/src/subagent-runtime.mjs`）。因此 `veriDSH` 暴露出的异步控制面问题与 `dda` 高度相关。

按工作区 live 代码核查（而非仅依据旧文档假设），`dda` 的真实基线与精确差距如下：

1. **租约与 Digest 绑定分裂（对照 `ActionCap`）**
   - **已有能力**：持久层 `ExecutionStateStore`（`runtime/src/execution-state-store.mjs`）早已实现按键排序的 canonical JSON `executionDigest`（SHA-256），并在 `createIntent → createApproval → createLease → claimLease` 全链路校验 `requestDigest`、`displayedDigest`、`snapshotDigest`、`scopeDigest` 与 `operationId`。
   - **真实缺口**：真正传给执行器核销的**内存态** `PolicyLease`（`runtime/src/runtime-safety-monitor.mjs`）只绑定粗粒度的 `capabilities`、`commands`、`networkTargets`、`expiresAt` 与 `monitorId`，**未绑定** `{ runId, epoch, operationId, requestDigest }`。更关键的是，在 `executeWithLease`（`runtime/src/controlled-tools.mjs`）中，`await onLeaseStarted`（持久层 `claimLease`）与 `operation(lease)`（执行器调用 `RuntimeSafetyMonitor.authorize` → `lease[LEASE_CLAIM]`）之间跨越了异步 `await` 边界，缺乏紧邻底层 OS 副作用之前的同步活跃世代门控。

2. **协作式 `AbortController` 与世代作废语义的差距（对照 `AgentTask`）**
   - **已有能力**：`runtime/src` 下共有 36 处 `AbortController` 引用，且**已存在** run 级别的 `taskAbortController`（`runtime/src/host/task-orchestrator.mjs`），绑定了任务超时与 `cancelRegistry` 轮询，并级联传递给 `taskRunner.run`、Jev 决策调用以及子代理 `createLinkedSignal`（`runtime/src/subagent-runtime.mjs`）。
   - **真实缺口**：
     - 取消信号依赖 `cancelRegistry` 的 500ms 轮询（可配），存在竞态窗口；
     - 一次性 run 级 `AbortSignal` 无法表达**单次 run 内部的代际切换**，例如 Verifier 失败后进入下一轮 `attempt`、单个子代理超时/重派、`user_steering` 插话打断当前轮次，或动态插件/连接器重载；
     - 异步结算协程（例如 `runtime/src/kernel/approval-session.mjs` 中 `settleWinner` 的 `void (async () => ...)`，以及为了防交错而在每个 `await` 后手写 `if (await checkpoint('...')) return false;` 的脆弱防御）和事件落盘入口（`TaskRunCoordinator`、`HarnessEventStore`）缺乏描述符 `epoch` 校验，迟到回调仍可能推进状态机或写入过时事件。

3. **事后修补 Transcript 与并行工具半中断丢失（对照 `ContextSpace`）**
   - `runtime/src/context-compaction.mjs` 直接在可变 `messages` 数组上原地改写历史；
   - `runtime/src/interrupted-continuation.mjs` 中的 `balanceToolCallTranscript` 只要检测到一轮并行 tool-call 中存在**哪怕 1 个**未完成调用（`matchedIds.size !== expectedIds.size`），就会丢弃**整条** assistant `tool-call` 消息以及本轮**已经成功完成**的兄弟 `tool-result`，随后仅通过提示词注入 `outcome unconfirmed — check workspace state before retrying` 依赖模型自觉核对。

4. **预算分散与缺乏运行期扩展代际隔离（对照 `AgentTask` 配额树与 `ExtensionDomain`）**
   - 主循环轮次/Token/成本（`runtime/src/host/task-orchestrator.mjs`，且 `task-runner.mjs` 中 `DEFAULT_MAX_TOOL_ROUNDS = Infinity`）、子代理预算（`SUBAGENT_TOKEN_BUDGET_EXCEEDED`）、Jev 决策请求与 VLM 审查各自独立统计，缺少统一的父子层级配额树；
   - 动态插件治理（`runtime/src/plugin-loader.mjs`）已具备较强的**加载前静态准入**（Ed25519 签名、SHA-256 包摘要、`permissionCeiling`、吊销列表），但缺少 `ExtensionDomain` 式的运行期 `domainEpoch` 隔离与在途回调即时作废机制（MCP Host 与 Connector Host 同理）。

与此同时，`dda` 正在按 [ADR-0024](0024-harness-facade-and-package-split.md) 抽取 `packages/harness-core` 与 `packages/harness-model`。本 ADR 借鉴 `vHarness` 的**控制面边界、分层世代作废与同步原子内核思想**，但不引入 Verus、Rust 微内核或 WASM 内嵌证明工具链。

## Decision

### D0 — 实施前量化审计门控（Pre-investment Git History Audit）

已完成对本仓 `177` 个非合并提交的分类审计（`92` 个修复类提交中命中异步/有状态控制面缺陷 **`19` 项，占比 `20.7%`**；部分提交同时命中多个类别）：

| 类别 | 命中数 | 代表提交 |
| --- | ---: | --- |
| 跨 `await` 审批或租约状态漂移 | 11 | `0ebca0b`、`062e757`、`a4e5624`、`fb36485` |
| 迟到回调与乱序事件落盘 | 3 | `5a9a390`（#30）、`d0fd74b`（#31）、`19ffea1` |
| 取消/超时竞态 | 3 | `16d68d1`（#66）、`915f542`、`7470b4f` |
| 中断续跑配对损坏或证据丢失 | 3 | `fd0db3f`（#95）、`2a55b5d`（#94）、`f1f7791` |
| 子代理、插件或连接器泄漏 | 1 | `fb36485` |

审计确认 D1/D2/D3 为最高 ROI 投资点，并保留 D4/D5 的轻量纯同步实现以消除跨模块边界漏洞。

### D1 — 在 `packages/harness-core` 建立纯同步 Run-to-Completion `ControlKernel` 与分层 `Epoch` 描述符

- **包边界与依赖方向**（严格遵循 [ADR-0024](0024-harness-facade-and-package-split.md)）：
  - 世代值对象 `EpochTuple`、描述符结构与新增事件词汇定义于零依赖的 `packages/harness-model`；
  - 纯同步（**零 `await`、零 I/O**）的 `ControlKernel` 置于 `packages/harness-core`；
  - 外层 `runtime/` 作为无特权的异步宿主负责模型流、磁盘/网络 I/O、审批界面与子进程调度，并在等待结束后持描述符回交 `ControlKernel` 仲裁。
  - 利用 Node.js 单线程事件循环中纯同步函数天然 run-to-completion 的原子性，无需引入 Rust/WASM 即可消除跨 `await` 的状态交错竞态，并逐步取代 `runtime/src/kernel/approval-session.mjs` 中手工分散的 `afterAwait checkpoint(...)` 防御。
- **分层单调世代三元组 `EpochTuple = { runEpoch, attemptEpoch, scopeEpoch }`**：
  - `runEpoch`：任务取消、超时、暂停或跨 run 恢复交接时递增；
  - `attemptEpoch`：Verifier 判定进入下一轮恢复重试或 `user_steering` 打断当前轮次时递增；
  - `scopeEpoch`（按 `subagentId` / `cellId` / `domainId` 命名空间隔离）：对应子代理终止、审批作用域关闭或扩展卸载时递增。
- **统一异步入口校验**：
  - 所有异步回调（工具返回、审批回执结算、子代理汇报、Jev 旁路返回、MCP/Connector 回调）在修改聚合状态或写入业务事件前，必须先通过同步 `ControlKernel.assertLiveDescriptor(descriptor)`。
  - 世代失配时**严禁推进业务状态机**，仅向事件存储追加一条有界审计事件 `StaleCallbackDropped`（记录 `descriptorId`、`expectedEpoch`、`observedEpoch`、`sourceKind`、`reasonCode`，不含原始敏感载荷）后立即丢弃。

### D2 — 内存态 `PolicyLease` 与持久态的“最后一微秒”同步原子核销

- **保留持久层已有校验**：不重写 `ExecutionStateStore` 已实现的 canonical `requestDigest` 与图引用校验链路。
- **补齐内存态绑定**：在 `runtime/src/runtime-safety-monitor.mjs` 的内存 `PolicyLease` 中强制绑定不可变 `{ runId, leaseRecordId, operationId, requestDigest, epochTuple }`，并将单次获批外部命令收紧至具体可执行目标。
- **单步同步临界区核销**：将 `RuntimeSafetyMonitor.authorize` 的 `lease[LEASE_CLAIM]` 与 `ControlKernel.redeemActionCap(descriptor, currentRequestDigest)` 合并为紧邻底层 OS 执行器（`spawn` / `writeFile` / `fetch`）启动前的单步同步临界区，一次性原子校验：
  1. `lease` 未消费且未过期；
  2. `!signal.aborted`；
  3. `requestDigest` 与当前规范化请求严格相等；
  4. `epochTuple` 仍处于活跃世代。
- 任一条件失败均 fail-closed 拒绝执行并标记租约撤销，彻底闭合 `await onLeaseStarted` 与执行器调用之间的异步竞态窗口。

### D3 — 结构化取消标记与严格 `tool_call ↔ tool_result` 1:1 配对（保留同轮已完成兄弟结果）

- 借鉴 `ContextSpace` 的“只追加历史与活跃提示词视图分离”原则：中断、超时或崩溃恢复时，**禁止**像当前 `balanceToolCallTranscript` 那样因部分工具未完成就整轮删除 assistant `tool-call` 消息及同批次已成功落盘的兄弟 `tool-result`。
- 改为由宿主代码确定性地维护配对不变量：
  - 完整保留同轮所有已提交的兄弟 `tool-result` 证据；
  - 对每个已记录 `ToolCallRequested` 但未收到完成回执的调用，向轨迹写入显式取消/未确认事件，并在构建活跃模型视图时确定性合成 1:1 配对的错误 `tool-result`（`isError: true`，`errorCode: 'TOOL_INTERRUPTED_UNCONFIRMED'`，`outcomeClass: 'OUTCOME_UNKNOWN'`，附带目标摘要与只读核验指引）。
- 由此将中断后的未确认状态从“依赖模型读取提示词自觉核对的概率性保证”升级为“数据结构层 100% 严格双射配对的结构性保证”。

### D4 — `AgentTask` 父子层级配额账本（Hierarchical Quota Ledger）

- 在 `ControlKernel` 内维护树状配额账本（覆盖轮次 `turns`、Token `tokens`、成本 `cost` 与并发槽位），将主循环、并行子代理（`runtime/src/subagent-runtime.mjs`）、Jev 决策调用、VLM 审查与 Verifier 恢复轮次统一挂入同一棵 `AgentTask` 树。
- 子任务启动时从父节点预留（reserve）配额上限，结束时归还结余（settle）。
- 父节点耗尽配额或 `runEpoch` 作废时，以 O(1) 级联冻结整棵子树的未决描述符与新租约申请。

### D5 — `ExtensionDomain` 运行期扩展代际隔离

- 在 `runtime/src/plugin-loader.mjs` 既有加载前静态准入（Ed25519 签名、SHA-256 包摘要、`permissionCeiling`、吊销列表）之上，为每个动态加载的 Cordis 插件、MCP Host 连接和 Connector Host 会话分配受 `ControlKernel` 管理的 `ExtensionDomain`（包含 `domainEpoch`、活跃调用计数与确定性 cleanup 句柄表）。
- 扩展热停用、连接重连、超时熔断或命中吊销列表时，同步递增 `domainEpoch` 并执行清理句柄，使所有在途扩展回调立即失配作废，不得污染宿主 `TaskRun` 状态。

### D6 — 协议兼容、渐进迁移与回滚契约（遵循 [LONG_TERM_DESIGN_INDEX](../LONG_TERM_DESIGN_INDEX.md) §5–§7）

- **向后兼容增量**：新增 `StaleCallbackDropped` 等事件 kind 与 envelope 可选 `epoch` 元数据属于 Harness Protocol minor 演进；转入实施前必须先在 [PROTOCOL_SPEC](../PROTOCOL_SPEC.md)、[STATE_MACHINE](../STATE_MACHINE.md)、[DATA_MODEL](../DATA_MODEL.md) 与 `packages/harness-model/src/event-kinds.mjs` 同步登记，并满足 §6 规则（未识别的影响状态事件置 `PAUSED_UNSUPPORTED`，可选审计显示事件安全降级）。
- **历史不重写**：历史事件不回填、不改写 digest；Reader 读取缺少 `epoch` 字段的历史事件时按 `legacy (epoch = 0)` 正常投影与回放。
- **分阶段灰度与回滚**：本 ADR 在 `Proposed` 阶段不改变任何线上行为。获批实施时按 `D0 → D1 / D2 → D3 → D4 / D5` 分阶段推进，并受特性开关与 shadow/canary 门控保护；回滚开关关闭时完整退回既有 ADR-0002 / ADR-0003 / ADR-0026 fail-closed 行为，绝不放宽任何既有安全门禁。

## Architecture

```text
Platform Shells (desktop / linux-cli / harmonyos-entry)
                         │
                         ▼
         @dda/harness-core :: HarnessFacade
                         │
                         ▼
     @dda/harness-core :: ControlKernel  (纯同步 / 零 await / 零 I/O)
     ┌──────────────────────────────────────────────────────────┐
     │  EpochTuple (runEpoch, attemptEpoch, scopeEpoch)         │
     │  QuotaTree  (turns / tokens / cost / concurrency)        │
     │  LeaseCap   (runId, leaseRecordId, opId, digest, epoch)  │
     │  ViewProjector (append-only history -> 1:1 paired view)  │
     │  ExtensionDomainRegistry (domainEpoch + cleanup handles) │
     └───────────────────▲──────────────────┬───────────────────┘
                         │ descriptor /     │ redeem / reject /
                         │ callback check   │ StaleCallbackDropped
                         │                  ▼
       Async Host Runtime (runtime/: LLM stream, Approval UI,
       Subagents, ExecutorPort, Jev, MCP/Connector/Plugins)
                         │
                         ▼
       @dda/harness-model (EpochTuple, Descriptor, EventKinds)
```

依赖方向始终与 ADR-0024 一致：`runtime/` 与 `packages/harness-core` 依赖 `packages/harness-model`；`ControlKernel` 不反向依赖异步 I/O 或供应商适配器。

## Consequences

### 正面结果

- 以 O(1) 世代比对实现异步回调作废，阻断迟到回调写脏 `TaskRun`、`Approval` 与轨迹状态；
- 彻底闭合 `await onLeaseStarted` 到执行器启动 OS 副作用之间的异步竞态窗口；
- 用纯同步控制核替代 `approval-session.mjs` 中分散、易漏写的手工 `afterAwait checkpoint`；
- 修复并行工具半中断时丢失同轮已完成兄弟 `tool-result` 的证据损失问题，并结构性保证上下文 1:1 配对；
- 与 [ADR-0024](0024-harness-facade-and-package-split.md) 抽取 `packages/harness-core` 的路线自然合流，无需引入异构语言与证明工具链。

### 代价与诚实边界

- **非形式化证明**：不引入 Verus 意味着不具备数学定理级保证，仍需依赖属性测试、确定性竞态交错注入测试与运行时不变量断言守护；
- **外部副作用不可内存回滚**：已进入 OS 内核态执行的进程、文件或网络写操作本身仍无法靠内存 `epoch++` 物理撤销，必须继续依赖 [ADR-0002](0002-event-driven-run-state.md) 的 outcome reconciliation 与 D3 的 `OUTCOME_UNKNOWN` 结构化标记；
- **兼容与投影成本**：新增事件词汇、可选 `epoch` 字段与 read-model 投影需按 §6 维护至少两个 minor 版本的向后兼容。

## Alternatives considered

### A. 引入 Verus 证明工具链、Rust 微内核与内嵌 WASM 内核（含 `--vh-verify` 式摘要校验）

拒绝。将 `runtime/src`（214 个 `.mjs` 文件）的控制面重写为 Rust/Verus/WASM 的工程与维护代价远超收益——`vHarness` 论文自身亦表明其仅覆盖约 52.0% 的历史有状态缺陷，其余仍在宿主适配与业务逻辑中。同时 `--vh-verify` 仅校验内嵌 WASM 的 SHA-256 摘要而不会重跑 Verus 证明，不能替代运行时策略门控。在 Node.js 单线程事件循环下，纯同步 JS `ControlKernel` 已天然具备无数据竞争的 run-to-completion 语义。

### B. 仅依赖 `AbortController` 级联 + 逐处补充 `afterAwait checkpoint`

拒绝。协作式 `AbortSignal` 无法表达单次 run 内部的 `attempt` / 子代理 / 扩展作用域代际切换，也无法拦截未及时监听 signal 的第三方或迟到异步回调；手工在每个 `await` 后插桩检查点在演进中极易遗漏。

### C. 仅引入单一粗粒度 `run` 级计数器

拒绝。跨次续跑本来就会更换 `runId`；真实同进程竞态大量发生在同一 `runId` 内的 Verifier 重试轮次切换、单个子代理超时重派、审批作用域关闭和连接器重连场景，必须由 `(runEpoch, attemptEpoch, scopeEpoch)` 分层表达。

### D. 维持现状（`balanceToolCallTranscript` 整轮丢弃 + 提示词要求模型自查）

拒绝。整轮丢弃会抹除同批次已成功完成兄弟工具的真实返回值证据，增加重复执行副作用的风险；而提示词层面的“请先检查工作区状态再重试”只提供概率性约束，不是结构性安全保证。

## 已落地实现模块

- `@dda/harness-model`：`packages/harness-model/src/async-safety.mjs`（`EpochTuple`、`LEGACY_EPOCH_TUPLE`、`ASYNC_SAFETY_ERROR_CODES`、`HARNESS_ASYNC_EVENT_KINDS`、`TOOL_INTERRUPTED_ERROR_CODE` / `OUTCOME_UNKNOWN`）与 `event-kinds.mjs` 新增 4 个 `control.*` 事件词汇。
- `@dda/harness-core`：`packages/harness-core/src/control-kernel.mjs`（纯同步、零 `await` 的 `ControlKernel`、`projectPairedTranscript`、`assertStrictToolCallPairing`）。
- `runtime/`：
  - `runtime-safety-monitor.mjs` / `controlled-tools.mjs` / `restricted-windows-executor.mjs` / `platform/executor.mjs` / `restricted-network-adapter.mjs`（内存态 `PolicyLease` 参数与 `requestDigest` / `epochTuple` 绑定 + 执行器前同步 `assertLiveBeforeEffect` 门控）；
  - `interrupted-continuation.mjs`（委托 `projectPairedTranscript` 保留并行已完成兄弟结果并确定性合成 `TOOL_INTERRUPTED_UNCONFIRMED`，`fallbackHandoffFromTrajectory` 解析 `ToolCallCancelMarked`）；
  - `kernel/approval-session.mjs`（审批描述符 `epoch` 校验与 `settleCellEnd`/`failAllPending` 作用域推进）；
  - `subagent-runtime.mjs`（父子配额注册/计费与每轮结束 `advanceScopeEpoch`）；
  - `mcp-host.mjs` / `connector-host.mjs` / `plugin-loader.mjs`（`ExtensionDomain` 调用代际包裹、`unload`/`close` 确定性清理）；
  - `host/task-orchestrator.mjs` / `host/task-workspace-wiring.mjs`（总装配、特征开关 `DDA_DISABLE_EPOCH_KERNEL=1`、`ToolCallCancelMarked` 落盘与 `StaleCallbackDropped` / `QuotaTreeFrozen` / `ExtensionDomainRevoked` 审计）。

## Verification（已完成与后续准入）

1. **D0 审计归档**：已完成 `177` 个非合并提交、`92` 个修复类提交中 `19` 项（`20.7%`）异步/有状态控制面缺陷统计并固化于本文 `D0`。
2. **单元与集成验证**：
   - `packages/harness-model/test/async-safety.test.mjs`
   - `packages/harness-core/test/control-kernel.unit.test.mjs`
   - `runtime/test/epoch-async-safety.test.mjs`（覆盖 D1 审批竞态、D2 `onLeaseStarted → executor` 窗口与参数篡改拒绝、D3 并行工具 2 成 1 断保留兄弟结果与 `ToolCallCancelMarked` 恢复、D4 父子配额级联冻结、D5 插件/MCP/Connector 运行期吊销、D6 历史 `epoch` 缺省兼容与 `DDA_DISABLE_EPOCH_KERNEL=1` 回滚）
   - 既有安全与续跑回归套件（`safety-executor.test.mjs`、`interrupted-continuation.test.mjs`、`cell-approval-session.test.mjs`、`lease-failure.test.mjs`、`test:integrity`）。
3. **后续专项规范同步**：转入正式发布前仍需同步更新 [SECURITY_MODEL](../SECURITY_MODEL.md)、[STATE_MACHINE](../STATE_MACHINE.md)、[PROTOCOL_SPEC](../PROTOCOL_SPEC.md)、[DATA_MODEL](../DATA_MODEL.md) 与 [PLUGIN_SPEC](../PLUGIN_SPEC.md) 的对应字段说明。
