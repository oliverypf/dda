# dda 特性实现差距与验收清单

核查日期为 2026-11-21，代码基线为 `8aa4acd`。编号沿用原特性清单，方便从设计回到代码。13 项中，任务与会话（1）、模型与角色编排（2）、记忆与 Dreaming（7）、本地恢复与运维（10）、常驻内核与代码单元（11）均已接入主要运行路径。以下记录其余 8 项的具体缺口。

上轮在 Windows、Node 24.19.0 上运行桌面层 29 个测试文件，277/277 通过；运行时与 CLI 定向测试覆盖 18 个文件，176/181 通过。5 个失败分别落在第 4、5、9 项，每类各选一个用例独立复跑后仍失败。Linux、HarmonyOS 真机和 Windows 安装包未纳入该轮核查。

## 当前核验修订（2026-11-28）

上面的数字和代码基线属于 2026-11-21 的历史自述。本轮工作区当前 HEAD 为 `35a65f4d28e361c5fe9f73b9be54820273aef200`，工作区有未提交改动，不能把当前状态称为干净的 `8aa4acd` 基线；本文件也不在 `8aa4acd` 中。当前文件摘要与此前记录的 `sha256:c2ed80fa…a7a6` 不一致。

本轮直接复跑并修复了三类聚焦回归。审批夹具接入本地有限选择 JEV，Git 观察器把 `index` 与 `FETCH_HEAD` 的存在性和时间变化归一为稳定哨兵，动态插件夹具隔离宿主配置并接入本地 JEV。运行结果如下。

- `node --test linux-cli/test/controlled-approval.test.mjs`，8/8 通过。
- `node --test runtime/test/git-audit.test.mjs`，11/11 通过。
- `node --test runtime/test/dynamic-plugin-runtime.test.mjs`，1/1 通过。
- `node --test runtime/test/decision-evaluation.test.mjs`，8/8 通过。

这些修复保留运行时在 JEV 不可用时的 fail-closed 行为，通过测试夹具提供可重复的 JEV 响应。它们不等于完成插件进程隔离、跨端 fixture 一致性或设备验证。

本轮还核实了以下边界。`runtime/src/controlled-tools.mjs` 未发现直接 `child_process`、`spawn` 或 `exec`，实际执行路径在 platform executor。`SELECT_ROUTE` 仍只有保留和阻断既选路线两个候选。`runtime/src` 仍以大型 `index.mjs` 为主，并已出现 `decision/`、`kernel/`、`platform/`、`plugins/` 子系统。`contracts/v1` 当前为 17 个 schema 和 7 个 fixture。Windows capability 文件未见显式路径 scope，HarmonyOS `Index.ets` 仍直接持有 `CodexSession`，三端共享 fixture 的一致性测试和 HarmonyOS 真机验证记录仍待补。

## 后续架构演进备注（2026-12-04，基线 `7d39536`）

本文档为 2026-11-21（及 2026-11-28 复测）的历史差距记录。后续 Lean Harness v2 Phase 1–6 与主机层拆分已改变以下前提：

- **已物理移除而非接通的条目**：第 13 项引用的 `safety-state.mjs` / `safety-spectrum-gate.mjs`、第 6 项引用的 `agent-council.mjs`、第 3 项引用的 `initial-topology-selection.mjs`、文末对照表引用的 `rule-router.mjs`，以及开篇提到的 JS 常驻内核与代码单元（第 11 项）均已在 Lean Harness v2 Phase 4 / Phase 6 **物理删除**，不再作为待接通差距项（见 [lean-agent-architecture-design.md](design/lean-agent-architecture-design.md)）。
- **单体入口已拆分**：`runtime/src/index.mjs` 已缩减为 54 行薄入口，宿主编排迁至 `runtime/src/host/` 下 12 个模块（见 [MONOLITH_EXTRACTION_STATUS.md](MONOLITH_EXTRACTION_STATUS.md)）。
- **HarmonyOS 已扩展本地工作台**：`entry/src/main/ets` 已扩展至 25 个文件（新增 `WorkbenchStore`、`LocalRoleOrchestrator`、`LocalWorkspace`、`LocalRunJournal` 等），但仍未接入共享 `HarnessFacade`，Gateway 与跨设备接续仍未实现。
- **仍有效的长期差距**：插件运行期资源隔离（第 9 项）、HarmonyOS 与共享 Harness 契约对齐、Gateway 与跨设备接续（第 12 项），以及 `bayesian-assessment.mjs` 的去留决策（第 8 项）。

## 建议实施顺序

| 顺序 | 对应特性 | 可独立交付的结果 |
| --- | --- | --- |
| 先处理已复现问题 | 4 审批、5 Git、9 插件加载 | 把 5 个失败用例定位到具体阶段，修复实现或测试环境，并保留正常路径和拒绝路径的回归证据。三组可以分别处理。 |
| 再接通已有能力 | 13 安全恢复、8 反馈、6 审议、3 Jev | 每次选一条真实任务或操作入口，记录输入、决策、结果与对应测试。 |
| 单独确定范围 | 9 插件资源隔离、12 多平台 | 插件信任边界和远程部署涉及架构选择。可先做 HarmonyOS 本地适配；跨设备工作取决于远端协议、身份与状态归属。 |

## 可复现的问题

下列命令从仓库根目录运行。定位时记录平台、Node/Git 版本、失败断言和首个异常事件。三个命令分别对应三个测试文件，可以单独复跑。

### 4 · CLI 批准后的执行

历史复现曾显示三个批准路径失败。当前聚焦复测已通过，根因是测试在 JEV 被禁用时仍要求副作用步骤得到语义确认，夹具没有提供有限选择响应。现有运行时审批、拒绝和摘要核对路径保留不变。[终端审批](../linux-cli/src/terminal-approval.mjs) · [受控工具](../runtime/src/controlled-tools.mjs) · [回归用例](../linux-cli/test/controlled-approval.test.mjs)

- **定位**：运行 `node --test linux-cli/test/controlled-approval.test.mjs`。跟踪同一 requestId 的请求、批准回执、租约消费、命令输出与最终退出码，找到首个偏离预期的环节。
- **验收**：三种入口收到有效批准后各执行一次并返回预期输出；拒绝、错误摘要、输入提前结束均无命令执行。分别记录 Windows 复现环境和 Linux 原生环境结果。

### 5 · Git 元数据指纹误报

执行前后已有 Git 快照、作用域比较和审计检查点。历史失败来自 `index` 与 `FETCH_HEAD` 的生命周期变化被当作仓库状态变化。当前观察器对这两类易变元数据使用稳定哨兵，同时保留对真实暂存改动和受监控配置变化的检测。[Git 观察器](../runtime/src/git-observer.mjs) · [指纹回归](../runtime/test/git-audit.test.mjs)

- **定位**：运行 `node --test runtime/test/git-audit.test.mjs`。将工作区文件变化、索引缓存刷新、更新 FETCH_HEAD 拆开观测，找出引起摘要变化的输入。
- **验收**：普通工作区修改仍可见，索引缓存刷新和 FETCH_HEAD 更新不会单独触发越界；真实暂存或受监控配置变化仍能被发现。保留这两组相反结果，避免通过忽略整个索引来消除误报。

### 9 · 插件任务集成与资源隔离

签名校验、撤销、摘要校验和版本管理已有实现。历史复测中 ACTIVE 插件单独加载成功，但完整任务因测试宿主配置和 JEV 夹具不完整而退出码为 1。当前集成回归已通过。独立的设计差距仍在，当前加载器在宿主中导入插件模块，插件状态置为 QUARANTINED 与限制已运行代码的系统访问是两种能力。[动态加载器](../runtime/src/plugin-loader.mjs) · [集成测试](../runtime/test/dynamic-plugin-runtime.test.mjs) · [隔离与资源规范](PLUGIN_SPEC.md)

- **先恢复集成回归**：运行 `node --test runtime/test/dynamic-plugin-runtime.test.mjs`。核对测试模型服务是否被实际选中，再检查任务退出原因和插件状态。验收时，ACTIVE 插件参与完整任务，停用或撤销的插件不被导入，单个插件失败有可查记录。
- **再实施隔离**：按可信级别确定允许的宿主 API 和隔离方式。验收覆盖申请范围外的资源访问被拒、超额插件可单独终止、宿主仍可处理下一任务。测试应能区分“拒绝加载”和“运行中强制限制”。

## 已有后端，仍需接通的路径

### 13 · 安全治理的逐级恢复

历史安全状态已能收紧工具门禁。`transitionRecover` 实现了逐级恢复、观测窗口和隔离状态的人工复核条件；基线的运行时源码中仅找到该函数定义。[恢复状态机](../runtime/src/safety-state.mjs) · [执行前门禁](../runtime/src/safety-spectrum-gate.mjs)

- **实施**：将明确的复核操作接到现有状态机，保存审查依据、适用对象和迁移结果，并让下一次工具调用读取新状态。
- **验收**：缺审查依据时保持隔离；满足条件后 QUARANTINE 只降到 DENY；重启后状态可恢复，重复提交同一审查不会再次降级。用实际工具调用核对新状态下的约束。

### 8 · 用户反馈进入模型路由

运行时已有反馈提交、评分、候选排名和演化控制，桌面能显示反馈记录。待接通的是用户提交、修订、撤回反馈后，其结果如何影响下一次同类任务的候选选择。[反馈存储](../runtime/src/feedback-registry.mjs) · [评分与排序](../runtime/src/bayesian-assessment.mjs) · [原设计 F1–F5](WINDOWS_BAYESIAN_FEEDBACK_DESIGN_PLAN.md)

- **实施**：先接通桌面操作到反馈事件及刷新，再将已有排名接到通过安全筛选的候选集。为每次排序保留适用场景、评分依据及实际选择。
- **验收**：同一反馈修订不重复计权，撤回后重新计算与事件回放一致；在同类任务中可观察排名变化，被安全筛除的候选始终不能入选。样本不足时能看出使用了哪条回退规则。

### 6 · 多 Agent 之间的相互质疑

Council 已并发调用规划和评论成员，再将候选交给裁决者。桌面能展示四个阶段。当前成员收到同一组初始输入，仍缺“读到另一成员的具体提案 → 针对该提案质疑 → 裁决引用回应”的一轮交互。[Council](../runtime/src/agent-council.mjs) · [桌面面板](../desktop/src/main.ts) · [审议协议设计](AGENT_HARNESS_DESIGN.md)

- **实施**：在独立提案和裁决之间增加有界的质疑阶段，关联被质疑的提案、证据和回应；沿用现有轮次、耗时或调用预算约束。
- **验收**：用两份存在分歧的提案，验证评论成员确实收到对方提案，裁决能指出采纳或排除哪条意见。无有效意见、超时、取消时均能结束，桌面只显示实际发生的阶段。

### 3 · Jev 的受限路由选择

已有任务分类、工具门禁、候选选择、计划评审和执行方式选择。具体缺口在 `SELECT_ROUTE`：当前主路径交给 Jev 的候选仅有保留或阻断既选路线。各决策开关和缺少凭据时的保守回退已有用途。[当前路由入口](../runtime/src/index.mjs) · [执行方式选择](../runtime/src/initial-topology-selection.mjs) · [决策层设计](JEV_DECISION_PLANE_DESIGN.md)

- **实施**：先确定哪些任务有两条以上合法路线，再由宿主列出通过安全筛选的候选及依据，将选中项传给后续调度并记录到 Decision Trace。
- **验收**：同一任务提供两条合法路线时，可从轨迹追到实际执行的选择；单候选、禁用、超时和非法返回均有可核对的行为。既有审批条件和硬拒绝仍生效。

## 长期设计的分端交付

### 12 · HarmonyOS 本地运行时、Gateway 与跨设备接续

Windows 桌面与 Linux CLI 均已有运行时入口。HarmonyOS 已有 ArkUI 会话和 WebSocket 连接；页面目前直接持有 CodexSession。可选 Gateway 目录目前只有说明，本地运行时的远程恢复字段返回 LOCAL_ONLY。按下列三个交付分别跟踪。[HarmonyOS 页面](../entry/src/main/ets/pages/Index.ets) · [Gateway 说明](../gateway/README.md) · [部署设计](DEPLOYMENT_TOPOLOGY.md)

| 交付 | 首个实施切片 | 验收场景 |
| --- | --- | --- |
| HarmonyOS 本地适配 | 从只读任务开始，把提交、事件和历史视图接到统一领域契约。 | 在目标设备启动任务并看到事件；重开会话恢复同一历史；能力受限时有可见状态。 |
| 企业远程 Gateway | 确定身份、工作区作用域、策略执行位置和远端运行状态查询，再实现最小远程任务。 | 授权身份可启动并查询自己的任务；不同身份或工作区的请求被拒；断连后的状态可解释。 |
| 跨设备接续 | 在远端状态来源确定后，定义第二设备如何取得检查点、未决审批和执行权。 | 设备 A 中断后设备 B 能恢复同一任务；已执行动作不重复，过期审批不能复用，无法确认的结果保持待核对。 |

后续关闭某项时，在对应条目追加验证提交、平台、复现命令及结果。若只完成其中一个切片，保留其余切片的验收场景。

## 用解题结果排优先级：与 DeepSeek Harness、BitFun、Pi 的机制对照

后续已完成 Git 指纹误报的四客户端同题实验，包含 12 次真实运行、逐轮工具记录、源码差异与独立行为判分。见[实验报告及 dda 三次停止位置](artifacts/git-fingerprint-2026-11-21/README.md)。

dda 已在可写的修复步骤中保留失败断言、目标命令和上一补丁，并在模型提前收尾时允许有界续修。改后三次独立验收通过两次，均在首次产品补丁后通过。错误补丁后的唯一一次红色复测触发了回读，第二个补丁仍未落盘；这段是下一项待验证的差距。[续修实验与执行记录](artifacts/git-fingerprint-retest-2026-11-21/README.md)

第二阶段将修复任务的源码改为按需加载，并将已读且版本相符的断言源码和上次实际补丁交还模型。从上述错误补丁和红灯开始的三次续跑均修改了产生指纹的实现，两次通过原测试和独立验收。余下一次虽找到了发生变化的文件，仍将存在性变化误判为内容哈希变化。最终验证器与外部行为判分的差异仍在。[断点续修的三份执行记录](artifacts/git-fingerprint-resume-2026-11-21/README.md)

提出下列改进时的代码基线为 `8aa4acd`。三方参照为 2026-11-21 查阅的上游说明。最初的判断基于 dda 源码、规则分类探针和历史原始评分；上方实验报告记录了随后取得的同题运行证据。

| 上游机制 | dda 当前证据 | 建议切片及验收 |
| --- | --- | --- |
| [BitFun Debug](https://github.com/openBitFun/OpenBitFun/wiki/Agent-Modes) 把根因未知的故障交给假设、复现和观测流程。[工作区](https://github.com/openBitFun/OpenBitFun/wiki/Coding-Workspace)支持跨文件查找。 | 直接调用 [classifyTask](../runtime/src/rule-router.mjs)，“登录后窗口偶尔空白，查明原因”得到 unknown，“测试只在断线重连后失败，先定位根因”得到 test。工作区离散读工具侧重 list/read/focus，git grep 可走受控 shell。 | 先为根因未知的任务选一个能区分假设的只读探查，提供限定工作区的内容搜索，返回路径、行号和有限上下文。用跨文件回归题验证：无文件名提示能找到故障点，能复现，再修复并通过行为断言。 |
| [DeepSeek Harness 执行循环](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/core.md) 让下一步从会话事件取回已观察到的事实。 | dda 已有工具循环和事件存储。旧样本 code-feature-001 第一次用了 17 次工具，答案正确但实际测试通过检查为假，任务未完成；第二次 3 次工具通过。具体原因还需回放。[原始评分](artifacts/AGENT_GOAL_CURRENT_PAIRED_2026-10-08.json) | 在执行→验证→恢复的交接处暴露目标测试、最近一次实际结果和下一步可执行动作。回放该样本并区分未调用、调用错误目标、测试运行失败、结果未送达及结果未采信。只修复复现到的断点。 |
| [Pi 上下文压缩](https://docs.pi.dev/latest/compaction) 在工具结果写回后检查预算，并累计跟踪读写文件。 | dda 已有主动及应急压缩。[摘要构造器](../runtime/src/context-compaction.mjs)显式记录命令、退出码、错误码和文件摘要；失败断言正文与下一步验证目标没有专门字段。 | 先做强制压缩对照。只有当压缩确实损失关键事实时，补入有长度限制的失败断言、证据引用、已排除原因和未完成检查。验收看压缩后能否继续修同一故障，以及是否无故重跑已成功命令。 |

**首轮实验。** 固定同一模型版本、初始工作区、可用权限、费用或 token 预算和墙钟上限，各客户端保留其原生工具与循环。记录模型不兼容和降级。选跨文件定位、测试失败修复、中断续做三类真实任务；每题重复至少 3 次，另留未调参题。对同个任务用仓库外的行为断言独立判分，记录首个有效证据耗时、任务通过率、无新证据的重复工具调用、通过任务的成本，以及未完成的阶段。先跑四方基线，再对 dda 的三个改动逐个做开关对照；现有 [10 月配对报告](artifacts/AGENT_GOAL_CURRENT_PAIRED_2026-10-08.md)比较的是旧版 dda 和 Codex CLI。
