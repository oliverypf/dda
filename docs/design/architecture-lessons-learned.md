# dda 架构复盘与经验教训（Architecture Postmortem & Lessons Learned）

状态：**BASELINE（长期架构警示基线）**  
日期：2026-12-02（模块状态核对：2026-12-04，基线 `7d39536`）  
关联设计：[lean-agent-architecture-design.md](lean-agent-architecture-design.md)、[MONOLITH_EXTRACTION_STATUS.md](../MONOLITH_EXTRACTION_STATUS.md)、[SECURITY_MODEL.md](../SECURITY_MODEL.md)

---

## 0. 背景与真实故障样本

本文档总结 `dda`（`hmCodex`）在真实桌面端使用中暴露出的核心架构问题。触发本次系统性复盘的两个典型现场样本：

1. **样本 A（简单排障耗时 27 分钟、烧掉 1.9M Token 仍失败）**  
   - 运行 ID：`run-347e1196-c8be-40a3-95d3-240970f1c7c0`  
   - 用户目标：定位上一次任务报 `ROLE_BINDING_BLOCKED:REQUESTED_EXECUTOR_MODEL_UNAVAILABLE` 的原因（已开启「允许完全访问」）。  
   - 实际轨迹：启动规划与 3 轮 Council 耗费 78 秒拆出 4 步计划；第 1 步已在源码定位到根因，但读取 `%LOCALAPPDATA%\hmCodex` 日志时被宿主门控拦截 20 次（`TARGET_SCOPE_UNCLEAR` / `SAFETY_PROTECTED_PATH`），随后被 JEV 语义验收以 `UNCERTAIN (JEV_EVIDENCE_REQUIRED)` 打回重试 13 轮；第 2 步从头翻源码撞上 `TOOL_LOOP_LIMIT` 直接抛异常，**把前 36 轮已经得出的正确结论全部丢弃**。
2. **样本 B（开启「允许完全访问」执行「提交代码并推送」自锁失败）**  
   - 用户目标：在当前脏工作区执行 `git add`、`git commit` 并推送。  
   - 实际轨迹：事后 Git 审计将合法修改 `.git/index` 与 `HEAD` 判定为 `SCOPE_VIOLATION`，触发 SEV1 安全事件并扣减执行器信任分；部分动作卡在 `TOOL_ACTION_REQUIRES_EVIDENCE`（既不放行，也不弹审批卡片）；UI 直接向用户倾倒 `EXECUTION_EVIDENCE_MISSING`、`JEV_REJECTION_UNEXPLAINED`、`JEV_CHOICE` 等内部状态码，右侧记忆栏积累了 74 条类似 `任务曾因 CLARIFICATION_EXPIRED 未完成` 的无效噪音。

**核心结论**：`dda` 过去表现弱、慢、易卡死，根源不在于基础大模型能力不足，也不在于“安全做多了”，而在于**把概率性的小模型裁判（JEV）、单向惩罚状态机、瀑布流重编排和评测题过拟合补丁叠在了执行热路径上**，既没有换来真正的操作系统级安全边界，反而把主模型的手脚捆死。

---

## 1. 有害的设计（直接削弱能力、制造死锁，必须废除或移出热路径）

### 1.1 用「残缺视野的外部语义裁判（JEV）」审批和否决主模型
- **涉及模块**：`runtime/src/decision/engine.mjs`（**仍活跃**，被 `task-orchestrator.mjs` / `process-admission.mjs` 导入）、`runtime/src/decision/evidence-claim.mjs`（**仍活跃**）、`runtime/src/verdict-policy.mjs`（**仍活跃**，被 `task-orchestrator.mjs` 导入）
- **问题本质**：
  - 在 `evidence-claim.mjs` 中，传给 JEV 的每条证据被硬截断在 **`LIMIT = 500` 字符**，且剥离了完整命令与上下文。
  - 主执行模型读了几万字源码做出的工具调用和结论，却要被一个只看得见 500 字马赛克摘要的外部模型逐次审批（`ACTION_GATE`）和事后否决（`VERIFY_BEHAVIOR`）。
- **危害**：
  1. **系统性误判**：视野不足使 JEV 高频退化到保守选项 `REQUEST_EVIDENCE` 和 `UNCERTAIN`。
  2. **规则自相矛盾死锁**：宿主策略禁止读取某路径，JEV 却要求必须提供该路径的执行证据才肯放行步骤，导致无解重试。
  3. **创造「不批也不拒」的死胡同状态**：`TOOL_ACTION_REQUIRES_EVIDENCE` 既不允许工具运行，也不向用户弹出审批卡片，模型只能在原地盲猜。
- **教训**：**永远不要用上下文更少、能力更弱的裁判模型在热路径上否决主执行模型。** 安全门控必须是 100% 确定性的宿主代码规则；无法静态判定风险的操作，直接弹审批卡交给人类拍板。

### 1.2 单向收紧、永不恢复的「惩罚性信任分与安全状态机」
- **涉及模块**：`runtime/src/trust-x.mjs`（**已删除**）、`runtime/src/trust-deepen.mjs`（**已删除**）、`runtime/src/safety-state.mjs`（**已删除**）、`runtime/src/safety-policy.mjs`（**已删除**）、`runtime/src/safety-incident.mjs`（**已删除**）（原合计约 80 KB）
- **问题本质**：
  - 设计奉行 *“Soft tighten only; never demotes”*（只升风险等级、永不降级）。
  - 执行器一旦触发 `SCOPE_VIOLATION` 或 `ACTION_GATE` `BLOCK`（哪怕只是误探受保护目录或正常 `git commit` 改动了 `.git/index`），系统就会自动记录 SEV1/SEV2 事件、更新贝叶斯后验 `α/β` 惩罚分、拉高持久化 `SafetyState` 乃至生成候选限制策略。
- **危害**：
  - LLM 本身是无状态的，并不会因为上次被扣了“信任分”下次就变乖；相反，持久化的惩罚状态会让后续无关任务频繁被拦截或降权，形成**「越努力试错 → 信任分越低 → 工具越难调 → 任务越失败」的负反馈死螺旋**。
- **教训**：**安全取决于「当前请求的动作与目标资源本身的风险等级」，不取决于给同一个 LLM 记历史人品账。** 权限模型应当是无历史连坐的、可预期的静态风险矩阵。

### 1.3 把特定评测题的 AST 特判硬编码进通用运行时（Benchmark Overfitting）
- **涉及模块**：`runtime/src/repair-async-queue.mjs`（**已删除**）、`runtime/src/repair-preservation.mjs`（**已删除**）、`runtime/src/repair-retest.mjs`（**已精简保留**，~9.4 KB，仍被 `task-runner.mjs` 导入）、`runtime/src/decision/pptx-metadata.mjs`（**仍活跃**，被 `deliverable-verifier.mjs` / `task-orchestrator.mjs` / `workspace-readonly.mjs` 导入）
- **问题本质**：
  - `repair-async-queue.mjs` 在生产运行时内引入 `acorn` 解析 JS AST，用硬编码正则匹配「同键串行、尾随批次合并、失败后恢复异步队列」这一道特定算法评测题，并在 `task-runner.mjs` 的 `file.patch` / `file.write` 路径中强插候选副本预跑校验（`CANDIDATE_CHECK_FAILED`）。
- **危害**：
  - 严重破坏了通用 Coding Harness 的正交性；在真实多文件工程重构中（单次 patch 尚未改完配套文件时单测本就会暂时不过），强插的单步候选测试会错误拦截合法的中间编辑，并大幅增加磁盘拷贝与进程拉起开销。
- **教训**：**严禁为刷过某一道 Benchmark 测试题而在通用 Harness 内写题目级正则或 AST 特判。** 评测不通过只能通过改进通用工具人体工学、提示词或上下文质量来解决。

### 1.4 未读代码先盲拆多步 Plan + 3 轮 Council 辩论的瀑布流编排
- **涉及模块**：`runtime/src/agent-council.mjs`（**已删除**）、`runtime/src/execution-topology.mjs`（**已删除**）、`runtime/src/plan-step-coordinator.mjs`（**已删除**）
- **问题本质**：
  - 任务开始前，Planner 在还没读取任何具体实现源码时就被迫拆出 3~4 个固定步骤，随后再拉起 `plan-reviewer` 与 `safety-critic` 进行多轮审议。
- **危害**：
  1. 首字有效动作延迟高达 40~80 秒；
  2. 步骤之间上下文割裂，前一步定位到的代码细节在下一步被截断成简短摘要，迫使执行器反复重新 `grep / read` 同一批文件；
  3. 单步硬轮数上限（`TOOL_LOOP_LIMIT`）直接抛错，丢弃已完成的前序调查成果。
- **教训**：**代码探索与修改天然是动态闭环（ReAct Loop），不是静态瀑布流。** 80% 以上的任务应由单主循环边查、边想、边改、边验证；需要规划时也应在主循环内维护可随时修订的轻量 Checklist，并在达到轮数预算时强制无工具软着陆总结。

### 1.5 自动把系统错误与偶发失败写入长期记忆库
- **涉及模块**：`runtime/src/experience-extractor.mjs`（**仍活跃**，已加准入过滤）、`runtime/src/dream-scheduler.mjs`（**仍活跃**）、`runtime/src/dream-maintenance-supervisor.mjs`（**仍活跃**）
- **问题本质**：
  - 每次运行失败（如 `CLARIFICATION_EXPIRED`、`TOOL_LOOP_LIMIT`、命令超时），自动提炼出模板化“教训”写入 `memory-journal`，并在后续会话自动召回注入上下文。
- **危害**：
  - 上下文窗口被几十条废话墓志铭污染；LLM 对负面暗示极为敏感，看到历史失败记录后倾向于消极放弃正常工具尝试。
- **教训**：**记忆库必须宁缺毋滥。** 严禁记录运行时内部故障码；只允许沉淀两类高信噪比信息：① 经真实执行验证成功的项目构建/测试命令；② 用户显式确认的项目规范与个人偏好。

### 1.6 万行单文件上帝模块（`runtime/src/index.mjs` 10,000+ 行）
- **涉及模块**：`runtime/src/index.mjs`（**已拆分**：现仅 54 行薄入口，逻辑迁入 `runtime/src/host/` 下 12 个模块，其中 `task-orchestrator.mjs` 与 `read-model-projector.mjs` 仍待进一步拆分）
- **问题本质**：
  - CLI 分发、存储建表、进程监督、权限审批、规划器、门控链、事后审计、验收恢复全部耦合在一个闭包层级极深的单文件内，通过数十个可变 `let` 变量隐式传参。
- **危害**：
  - 认知负荷极高，修改任意门控或恢复逻辑都极易误伤其他模式或协议测试；无法在进程内直接做模块级组合调用（迫使外部只能通过子进程 CLI 驱动）。

---

## 2. 无用的设计（「治理剧场」，零实际收益，应逐步退役）

| 模块 | 当前状态 | 无用原因剖析 |
|---|---|---|
| **功劳/追责账本与进化提案**<br>`credit-blame-ledger.mjs`<br>`evolution-evaluator.mjs`<br>`evolution-control.mjs`<br>`bayesian-assessment.mjs` | `credit-blame-ledger.mjs` **已删除**；其余 3 个 **仍活跃**（被 `host/read-model-projector.mjs`、`task-workspace-wiring.mjs`、`model-scenario-profile.mjs` 导入） | 每次运行后计算角色分摊 `credit / blame` 并落盘静态提案 JSON，但既不训练模型权重，也不自动修正路由或工具代码，纯属只写不用的指标账本。 |
| **逐工具伪造候选树的 Decision DAG**<br>`decision-trace.mjs`<br>`decision-evaluation.mjs` | **仍活跃**（被 `host/task-orchestrator.mjs`、`host/read-model-projector.mjs` 导入） | 为了拼凑 `decisionCoverage: 100%`，连普通 `workspace.read` 都硬造「调该工具 vs 不调工具」两个假选项入库。真实故障排查完全依赖 `Trajectory` 里的实际工具入参与返回，不看人造选项树。 |
| **Windows 空壳安全光谱与静态能力图**<br>`safety-spectrum-gate.mjs`<br>`capability-path.mjs` | **已删除** | 设计了 `ALLOW → MONITOR → CONFIRM → SANDBOX → DENY → QUARANTINE` 六级光谱，但因 Windows 无对应 OS 沙箱后端，运行时直接将 `SANDBOX` 退化回 `ALLOW`，徒增分支与日志噪音。 |
| **高频说教式宿主插话**<br>`task-runner.mjs` (`HOST_PROGRESS_CHECKPOINT` / `HOST_FOCUS_VACUUM_ESCAPE`) | **已清理**（`task-runner.mjs` 仍为核心循环保留） | 每读取 8 次文件就插入长篇英文提示词警告模型，打断推理链条并破坏消息流尾部的缓存局部性。 |
| **双套重复只读工具命名**<br>`workspace.*` vs `kernel.workspace_*` | `kernel.workspace_*` **已删除**（Phase 6）；`workspace.*` 保留 | 在宿主与驻留 Worker 上暴露功能完全重叠的两套只读工具定义，浪费工具 Schema Token 并增加门控维护面。 |

---

## 3. 真正有价值、必须保留并强化的 20% 核心资产

剥离上述包袱后，`dda` 具备非常扎实的安全与工程底座，这是后续架构的立身之本：

1. **确定性路径、符号链接与敏感凭据守卫**（`filesystem-access.mjs`、`runtime-safety-monitor.mjs`）  
   规范化真实路径校验、防软硬链接越界、硬拦截 `.ssh / .env / .pem / 私钥` 访问、命令输出密钥脱敏、Windows Job Object 进程树绑定防残留。
2. **高危副作用确定性分级与桌面端审批会话**（`controlled-tools.mjs#assessRequestRisk`、`kernel/approval-session.mjs`）  
   用清晰的确定性规则识别 `git push`、`git reset --hard`、`git clean -f`、递归删除、提权与越界写入，并在 UI 展示带 Unified Diff 或完整 `argv` 的一键审批卡片。
3. **带哈希乐观锁的原子编辑与缓存友好压缩**（`text-patch.mjs`、`workspace-readonly.mjs`、`context-compaction.mjs`）  
   `expectedDigest` 防止并发/陈旧覆盖；`workspace.grep / find / read(startLine, endLine)` 高效定位代码；追加式消息历史配合超限压缩保护 Prompt KV Cache。
4. **并发写任务按需 Git Worktree 隔离**（`desktop/src-tauri/src/task_worktree.rs`）  
   仅在多会话并发修改同一仓库时分配独立 `dda/*` Worktree，只读与主仓 Git 操作直连原目录，兼顾并行隔离与零摩擦体验。

---

## 4. 后续演进的六条架构铁律

1. **智能归单主循环，安全归确定性代码，风险拍板归用户**：绝不再在工具执行热路径上串接小模型语义裁判。
2. **门控结果只有三态（`ALLOW` / `ASK_USER` / `HARD_DENY`）**：严禁出现「既不执行也不弹审批卡」的悬空拒绝态；任何 `HARD_DENY` 必须给出精确到路径或命令项的可执行替代说明。
3. **严禁跨运行负向连坐**：单次工具报错或越界拦截不得自动降级后续任务的模型权限或信任门槛。
4. **严禁 Benchmark 特判入核**：任何新增运行时逻辑必须对所有软件工程项目普遍成立，不得包含针对特定评测题目的正则、文件名或 AST 套路。
5. **优雅降级永不吞结果**：无论遇到轮数上限、门控连续拦截还是子步骤超时，必须强制执行最后一轮无工具总结，将已确认事实与已完成改动完整交付给用户。
6. **模块化单一职责**：新功能禁止继续往 `runtime/src/index.mjs` 堆叠闭包逻辑，按职责边界独立成纯函数或清晰的子模块。
