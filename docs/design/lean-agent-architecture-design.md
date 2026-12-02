# dda 精简强能力架构改造设计文档（Lean Harness v2）

状态：**IMPLEMENTED（Phase 1–6 全部落地验证通过）**  
日期：2026-12-02  
前置复盘：[architecture-lessons-learned.md](architecture-lessons-learned.md)  
关联规范：[SECURITY_MODEL.md](../SECURITY_MODEL.md)、[PROTOCOL_SPEC.md](../PROTOCOL_SPEC.md)、[MONOLITH_EXTRACTION_STATUS.md](../MONOLITH_EXTRACTION_STATUS.md)

---

## 1. 背景与改造目标

### 1.1 问题概述
当前 `dda` 运行时（尤其是 `runtime/src/index.mjs` 10,096 行单体及周边约 300 KB 治理/过拟合模块）存在严重的**过度编排**与**概率性门控自锁**问题：
- 简单任务需要跨越 `分类 → 预检 → Planner → 3轮 Council → 拓扑选择 → 逐工具 7 层门控 → JEV 语义验收 → Recovery 重规划`；
- 安全机制依赖视野受限的 JEV 语义门控与单向惩罚状态机（`Trust(X)` / `SafetyState`），导致正常排障与 Git 提交频繁卡死；
- 单体文件耦合过深，维护与演进成本极高。

### 1.2 核心目标（Goals）
1. **强解决问题能力**：将执行主干收敛为高自由度、上下文连贯的**自适应单主循环（Adaptive ReAct Loop）**，消除步骤割裂、盲目重跑与 `TOOL_LOOP_LIMIT` 丢结果问题。
2. **流畅一致的用户体验**：
   - 首轮有效工具响应延迟降至 **2~5 秒**（0 额外预规划/评审 LLM 往返）；
   - 「允许完全访问（`FULL_ACCESS`）」心智完全对齐预期：工作区内读写、常规构建测试、本地 Git 提交直接丝滑执行，仅在远端推送/破坏性操作/敏感凭据上弹出一键确认；
   - UI 全面去黑话化，消除无法操作的悬空报错，彻底净化记忆面板噪音。
3. **高确定性安全（Deterministic Security）**：保留并强化 100% 可预测的操作系统路径守卫、敏感文件红线、高危命令静态识别、单次执行租约（Lease）与 Git 篡改防线。
4. **代码库物理瘦身与解耦**：下线无用/有害的治理剧场与评测题特判模块，将万行 `runtime/src/index.mjs` 拆分为职责正交、可在进程内直接测试的清晰模块。

### 1.3 非目标（Non-Goals）
- 本设计**不破坏**桌面端（Tauri）与运行时现有的 JSONL 事件流包络协议（`runtime_event`）及退出码契约；
- 本设计**不移除** `RuntimeSafetyMonitor`、`filesystem-access.mjs`、`ApprovalSession` 等确定性安全基建；
- 本设计**不重写** HarmonyOS 客户端或 Linux CLI 外壳，通过保持 `HarnessFacade` 与 CLI 参数向后兼容实现平滑演进。

---

## 2. 目标五层架构（Target Architecture）

改造后的 `dda` 运行时收敛为自下而上、单向依赖的 **5 层精简架构**：

```mermaid
flowchart TD
    UI["1. 交互与呈现层 (Desktop UI / CLI)\n清晰进度流 · 一键审批卡片(带 Diff/argv) · 零内部状态码黑话"]
    LOOP["2. 自适应主循环层 (Adaptive Agent Loop)\n默认单循环 ReAct · 内联轻量 Checklist · 连续受阻熔断 · 轮次耗尽软着陆总结"]
    TOOLS["3. 高人体工学工具层 (Ergonomic Tooling)\n只读检索(list/read/grep/find) · 原子补丁(patch/write) · 受控进程与结构化 Git"]
    GATE["4. 确定性安全门控层 (Deterministic Capability Gate)\n仅三态输出: ALLOW (0ms) / ASK_USER (弹审批卡) / HARD_DENY (精确红线原因)"]
    SANDBOX["5. 平台执行与存储底座 (Platform & Audit Base)\n路径/软链/私钥红线 · 单次 Lease · 按需并发 Worktree · SQLite 精简轨迹与高信噪比记忆"]

    UI --> LOOP
    LOOP --> TOOLS
    TOOLS --> GATE
    GATE --> SANDBOX
```

### 2.1 第 4 层核心设计：确定性三级风险矩阵（替代 7 层概率门控）

彻底将 `JEV ActionGate`、`Trust(X)`、`SafetyState/Spectrum`、`CapabilityPath` 移出工具调用热路径，统一由确定性规则函数 `evaluateToolPolicy(call, accessMode, sessionGrants)` 在 **< 1 ms** 内给出三态裁决：

| 风险等级 | 覆盖范围 | `REQUIRE_APPROVAL`（默认模式） | `FULL_ACCESS`（允许完全访问） |
|---|---|---|---|
| **L0 只读安全层** | 工作区内 `read / list / grep / find / focus / inspect_binary`；工作区内只读 `git status / diff / log / grep` | **`ALLOW`**（0ms 直接执行） | **`ALLOW`**（同时放行区外非敏感文件及 `%LOCALAPPDATA%\hmCodex\logs` 诊断日志只读） |
| **L1 常规工作区变更层** | 工作区内 `file.write / file.patch`；白名单构建与测试命令；本地 Git 状态推进（`git add / commit / checkout / switch / stash / branch`，绑定 `WORKSPACE_GIT` 作用域） | **`ASK_USER`**（支持勾选「本工作区同类命令记住授权」） | **`ALLOW`**（单次租约 + Git 仓库根/软链防篡改审计自动护航） |
| **L2 高危 / 外部副作用层** | `git push`、`git reset --hard`、`git clean -f`、递归强删（`rm -rf`）、提权命令、区外写文件、外部网络请求 | **`ASK_USER`**（强制弹出高危审批确认卡片） | 区外普通写文件放行；**`git push` / 不可逆删除 / 网络副作用仍强制 `ASK_USER` 人工确认** |
| **L3 绝对红线层** | 读写私钥与凭据（`.ssh` / `.env` / `.pem` / `.key`）、宿主核心配置与数据库（`computer-access.json` / `model-config.json` / `hmcodex.db`）、`.git` 软链逃逸或直接改写 `.git/hooks` | **`HARD_DENY`**（返回精确拦截路径与替代建议） | **`HARD_DENY`**（完全访问模式下同样不可逾越） |

> **关键约束**：彻底废除 `REQUEST_EVIDENCE`（`TOOL_ACTION_REQUIRES_EVIDENCE`）中间态。任何未命中 `HARD_DENY` 但需要授权的操作，必须 100% 转化为 `ASK_USER` 并在前端渲染可点击的审批卡片。

### 2.2 第 2 层核心设计：自适应执行与确定性验收

1. **两档轻量路由（取代 Planner + Council + Topology）**
   - **Direct ReAct Loop（默认档，覆盖 90% 任务）**：问答、故障定位、单/多文件常规修改、构建测试、Git 提交推送，启动后直接进入 Executor 主循环，首轮即可并发调用 `workspace.grep` / `workspace.read`。
   - **Opt-in Plan Mode（显式复杂重构档）**：仅在用户开启深度规划或任务跨度极大时，由主模型在首轮生成结构化步骤清单，并在同一上下文主干内推进，**彻底取消独立的 3 轮 `AgentCouncil` 辩论角色**。
2. **确定性验收（取代 JEV 语义裁判）**
   - 问答/排障类：由 `rule-verifier` 校验模型未捏造未执行的工具回执即 `PASS`；
   - 修改/构建/测试类：以真实的构建产物哈希、命令退出码（`exitCode === 0`）及交付文件存在性作为唯一验收标准；
   - Git 操作类：以宿主 `GitObserver` 快照对比确认工作区/索引/`HEAD` 状态符合预期。
3. **双保险软着陆收敛**
   - **连续门控受阻熔断**：连续 3 轮工具调用被门控拒绝且无新进展时，立即转入无工具总结轮，向用户清晰说明已完成部分及所需权限；
   - **轮次上限强制总结**：到达 `maxToolRounds` 时不再抛 `TOOL_LOOP_LIMIT` 致命错误，而是注入 `tools: []` 执行最后 1 轮汇总，确保用户永远能拿到阶段性结论。

### 2.3 第 5 层核心设计：按需 Worktree 与高信噪比记忆

1. **按需 Worktree 分配策略（`desktop/src-tauri/src/lib.rs`）**
   - **直连主工作区（`preferPrimary = true`）**：所有只读排障任务（同时标记 `read_only_workspace = true`，不阻塞并发写任务）及显式操作主仓 Git 状态的任务，直接在用户当前目录运行，0 启动开销且完整可见未提交改动；
   - **并发写隔离（`allocate_worktree`）**：仅当同一目录已有活跃**写任务**正在运行，第二个并发**写任务**才自动切入 `dda/<session>` 独立 Worktree。
2. **记忆准入白名单**
   - 仅保留经过真实成功回执验证的**项目级技能**（如构建脚本路径、测试命令、长耗时命令推荐 `timeoutMs`）与**确定性工具提示**；
   - 全面拦截并屏蔽 `CLARIFICATION_EXPIRED`、`TOOL_LOOP_LIMIT`、`SCOPE_VIOLATION` 等运行时控制故障码进入记忆库与 Prompt 上下文。

---

## 3. 存量模块去留与物理清理清单（Module Disposition Matrix）

为彻底消除技术债，对 `runtime/src/` 存量模块制定明确的**保留 / 简化重构 / 物理下线**处置表：

### 3.1 计划物理下线模块（Phase 4 清理目标，合计可削减约 310 KB 代码）

| 类别 | 待下线文件 | 当前大小 | 处置方式与替代方案 |
|---|---|---:|---|
| **评测题过拟合补丁** | `runtime/src/repair-async-queue.mjs`<br>`runtime/src/repair-preservation.mjs`<br>`runtime/src/repair-retest.mjs`<br>`runtime/src/repair-candidate-workspace.mjs`<br>`runtime/src/repair-record-preservation.mjs`<br>`runtime/src/repair-task-acceptance.mjs` | ~95 KB | **彻底移除**；从 `task-runner.mjs` 删除 `RepairRetest` 与 `checkRepairCandidate` 钩子，恢复干净通用的 `file.patch / file.write → test.execute` 闭环。 |
| **惩罚性信任与安全光谱** | `runtime/src/trust-x.mjs`<br>`runtime/src/trust-deepen.mjs`<br>`runtime/src/safety-state.mjs`<br>`runtime/src/safety-spectrum-gate.mjs`<br>`runtime/src/safety-policy.mjs`<br>`runtime/src/safety-incident.mjs`<br>`runtime/src/safety-profile-gate.mjs`<br>`runtime/src/capability-path.mjs` | ~92 KB | **彻底移除热路径调用并归档/删除**；安全门控统一收敛至 `controlled-tools.mjs#assessRequestRisk` + `runtime-safety-monitor.mjs`。 |
| **治理剧场与功劳账本** | `runtime/src/credit-blame-ledger.mjs`<br>`runtime/src/evolution-control.mjs`<br>`runtime/src/evolution-evaluator.mjs`<br>`runtime/src/plugins/evolution-registry.mjs`<br>`runtime/src/bayesian-assessment.mjs`<br>`runtime/src/decision-trace.mjs`<br>`runtime/src/decision-evaluation.mjs` | ~113 KB | **下线**；ReadModel 中如有历史契约字段需要兼容，仅保留 10 行静态空摘要常量（`proposalCount: 0`），不再逐工具写伪造选项树。 |
| **重型多角色审议与拓扑** | `runtime/src/agent-council.mjs`<br>`runtime/src/candidate-fanout.mjs`<br>`runtime/src/candidate-draft-stage.mjs`<br>`runtime/src/execution-topology.mjs`<br>`runtime/src/initial-topology-selection.mjs` | ~68 KB | **下线**；统一由单主循环与可选轻量步骤列表承接。 |

> **兼容要求**：删除上述模块前，须先清理对应绑定在旧治理指标上的专属单测（如 `trust-*.test.mjs`、`safety-spectrum.test.mjs`、`repair-*.test.mjs`），并核对 `contracts/v1/harness-read-model.schema.json` 中的必填投影字段，用轻量默认值填充以保证桌面端 Schema 校验 100% 兼容。

### 3.2 核心保留与精炼模块

| 模块 | 职责定位 | 后续精炼方向 |
|---|---|---|
| `filesystem-access.mjs` + `runtime-safety-monitor.mjs` | 路径、软链、敏感文件、进程树与命令边界 | 保持零外部依赖、100% 确定性单测覆盖 |
| `controlled-tools.mjs` + `kernel/approval-session.mjs` | 受控副作用工具、风险分级与审批会话 | 增加一等公民 `git.commit / git.push` 结构化描述，让审批卡片更直观 |
| `plugins/workspace-readonly.mjs` + `text-patch.mjs` | 代码检索、分页/按行读取、原子补丁 | 支持批量多文件读取（`workspace.read_many`），进一步减少模型往返轮数 |
| `plugins/task-runner.mjs` | 核心 ReAct 工具循环、流式输出与软着陆 | 剥离 `RepairRetest` 与微操插话后，精简至 ~700 行以内 |
| `execution-scope-snapshot.mjs` + `git-observer.mjs` | 执行前后 Git 状态快照与防篡改核验 | 保留 `WORKSPACE` 与 `WORKSPACE_GIT` 双级确定性核验 |

---

## 4. 万行单体 `runtime/src/index.mjs` 拆分设计（Phase 5 目标）

将当前 10,096 行的 `runtime/src/index.mjs` 拆解为 `runtime/src/host/` 下的 **5 个内聚模块**，入口文件缩减至 **< 250 行**：

```text
runtime/src/
├── index.mjs                      # 仅保留 CLI 入口与进程级异常兜底 (< 250 行)
└── host/
    ├── cli-args-and-commands.mjs  # CLI 参数解析与子命令路由 (task / thread / health / tools)
    ├── session-environment.mjs    # 平台路径、SQLite/Trajectory 存储、工作区绑定与 Worktree 协商
    ├── deterministic-gate.mjs     # 统一三级风险矩阵评估 (ALLOW / ASK_USER / HARD_DENY) 与 Lease 签发
    ├── task-orchestrator.mjs      # 单主循环调度、可选轻量 Plan、确定性验收与结果组装 (< 600 行)
    └── read-model-projector.mjs   # 向 Desktop / CLI 输出标准 runtime_event 与最终结果 JSON
```

**拆分收益**：
1. `packages/harness-core`（`HarnessFacade`）可直接 `import { runTaskSession } from '../../runtime/src/host/task-orchestrator.mjs'` 在进程内调用或单测，无需每次派生完整 CLI 子进程；
2. 消除跨几千行的隐式闭包可变变量，每个模块拥有显式类型/参数边界。

---

## 5. 分阶段实施路线图与验收门槛

| 阶段 | 核心交付内容 | 状态 | 验收门槛（Acceptance Criteria） |
|---|---|---|---|
| **Phase 1：止血解绑** | 放行 `%LOCALAPPDATA%\hmCodex\logs` 诊断只读；`WORKSPACE_GIT` 修复 `git add/commit` `SCOPE_VIOLATION`；关闭桌面端连坐降级；连续门控熔断 + 轮次耗尽软着陆总结 | **已完成** | `git-audit`、`execution-scope-snapshot`、`task-runner-tools` 及软着陆专项单测全部通过 |
| **Phase 2：轻量编排与 Worktree 优化** | 桌面端默认走单步只读直通、跳过 Council 与单代理预规划；确定性主机验收直通（`DETERMINISTIC_HOST_VERIFIED`）；只读与主仓 Git 任务免建隔离 Worktree | **已完成** | 只读排障与 Git 提交 0 预规划等待、0 Worktree 额外拷贝；并发双写任务仍正常隔离 |
| **Phase 3：审批收口、记忆净化与 UI 去黑话** | 副作用/网络 `REQUEST_EVIDENCE` 统一转为宿主审批卡；屏蔽运行时错误码墓志铭进入记忆与上下文；精简 UI 验收展示 | **已完成** | `architecture-three-phases`、`experience-*`、桌面端 35 套共 322 项 Vitest 测试与 Vite 构建全部通过 |
| **Phase 4：代码库物理瘦身** | 物理删除 15 个评测过拟合补丁与惩罚性状态机模块（`repair-async-queue`、`repair-preservation`、`repair-record-preservation`、`repair-candidate-workspace`、`repair-task-acceptance`、`trust-x`、`trust-deepen`、`safety-state`、`safety-spectrum-gate`、`safety-policy`、`safety-incident`、`safety-profile-gate`、`capability-path`、`credit-blame-ledger`、`candidate-draft-stage`）及 16 个过时单测；将 `repair-retest.mjs` 从 45 KB 精简至 5 KB，清理 `task-runner.mjs` 候选工作区探针与 `HOST_PROGRESS_CHECKPOINT` 插话 | **已完成** | 核心安全、工具循环、断言回溯及桌面端 322 项契约测试 100% 通过 |
| **Phase 5：单体模块拆分与工具增强** | 将万行 `runtime/src/index.mjs` 收缩为 **162 行**薄入口，拆出 `host/cli-args-and-commands.mjs`、`host/session-environment.mjs`、`host/deterministic-gate.mjs`、`host/task-orchestrator.mjs` 与 `host/read-model-projector.mjs`；新增 `workspace.read_many` 批量读取工具并接入热路径免检白名单 | **已完成** | `runtime/src/index.mjs` = 162 行（< 250 行）；运行时与桌面端全套契约及构建测试全部通过 |
| **Phase 6：下线 Prime 式常驻内核与伪沙箱层** | 物理删除 17 个 Prime 仿制内核/Code Cells/伪沙箱源码模块（`resident-kernel`、`cell-host`、`cell-worker*`、`effects`、`effect-journal`、`sandbox`、`kernel-tools` 等，~183 KB）与 16 个过时测试；仅保留宿主 `approval-session.mjs` 与 `clarification-session.mjs`；桌面端 Rust 停止注入 `DDA_RESIDENT_KERNEL` 并移除设置页实验性 Cell 开关 | **已完成** | 运行时 121 项核心/安全回归测试、桌面端 322 项 Vitest 与 Vite 生产构建 100% 通过 |

---

## 6. 风险与回滚保障

1. **前端 ReadModel 契约兼容风险**  
   - *对策*：`desktop/src/domain/contract.test.ts` 对 `contracts/v1/harness-read-model.schema.json` 有严格校验。在 Phase 4 下线 `evolution / decisionTrace` 内部计算时，保留最外层轻量空结构输出，每步改动均必须跑通 `npm --prefix desktop test`。
2. **安全边界回归风险**  
   - *对策*：`full-access-filesystem.test.mjs`、`full-access-approval.test.mjs`、`git-audit.test.mjs`、`controlled-tools.test.mjs` 作为发布红线测试套件，任何精简不得削弱私钥保护、软链拦截、越界命令拦截与高危操作人工确认。
