# dda 产品与架构总览

**dda** 是一个 Windows 本地优先、具备明确安全边界与完整证据链的受控 AI Agent 工作台。它的核心目标不是“无脑全自动接管电脑”，而是让开发者在享受 Agent 工程执行效率的同时，始终把**边界、决策权与复核能力**握在自己手里——**“以前我盯着它，现在我核对它。”**

---

## 核心交互原则

1. **工作区内只读探索零打扰 + 自动留证**
   - 用户显式授权工作区根目录后，目录浏览、仓库概览、代码检索与文件读取等**只读操作**在工作区边界内自动执行，不会每读一个文件就弹窗打断开发者。
   - 只读阶段同时附带工作区快照与 `SHA-256` 内容摘要；任何路径逃逸（`..`）、符号链接越界或 `.env` / 密钥等敏感凭据路径默认拒绝。

2. **副作用动作 Fail-Closed 逐项审批（ActionIntent + PolicyLease）**
   - 凡涉及**副作用（Side Effects）**的动作——包括写入或修改文件、执行本地命令、受控网络请求等——均遵循 Fail-Closed 门禁：
     - 先声明 `ActionIntent`（目标路径、变更范围、最小化 `diff` 预览）；
     - 申请带作用域与有效期的一次性 `PolicyLease`（到期或消费后失效）；
     - **口头授权（如“别走流程直接改，出事我负责”）不能替代宿主逐项审批。**

3. **独立验收门禁（Rule & Semantic Verifier）**
   - 候选变更在落盘与任务收口前经过独立的规则校验与验收门禁（Verifier），拒绝越界写入、未验证断言或遗漏的关键边界条件。

4. **可复核的脱敏轨迹（Redacted Trajectory）**
   - 完整归档每次任务的**候选 → 证据 → 选择 → 预期 → 结果**运行摘要，自动脱敏密钥与敏感字段，本地持久化存储，支持事后一键审计与问题定位。

---

## 内置专业创作与工程工具

- **代码与工程闭环**：工作区只读探索、受控 `file.patch` / `file.write` / `file.diff`、本地构建与测试验收、独立问题定位子 Agent。
- **原生短剧视频引擎（`drama.build` / `drama.patch`）**：将结构化剧本编译为 30fps H.264+AAC `.mp4` 成片、离线可播放交互 `.html` 母带与同步 `.srt` 字幕，支持多角色配音、音画口型同步、动态架构/流程图/Diff/时间轴视觉组件与自动媒体校验。
- **原生演示文稿引擎（`presentation.build` / `presentation.patch`）**：输出带版式审计与视觉审校的专业 `.pptx` 汇报材料。

---

## SuperAgent 双层并发架构

dda 已在 Runtime、Windows Desktop、Linux CLI 与鸿蒙端同步内置 **DeepSeek SuperAgent** 架构，打破“单会话串行阻塞”限制：

1. **Router / Worker 双层分离**：轻量常驻 **Router** 统一承接连续对话与任务分派（不挂载重型写文件/Shell 工具，支持规则兜底）；重型编码任务派发给并发隔离 **Worker** 执行。
2. **事件驱动与快慢路径（Fast Path / Slow Path）**：噪音过滤、白名单校验与 `/help` `/status` `/tickets` `/stop` `/adopt` `/discard` 等斜杠指令在 Fast Path 零 Token 秒级处理，仅未订阅有效话题进入慢路径 Router 决策。
3. **Thread 订阅直通（Pass-through）**：首次建单自动建立 `(ticketId, threadKey)` 订阅，同一 Thread 的后续追问直接投递给对应 Worker，避免 Router 重复推理。
4. **预授权 Mandate 沙箱与事务化 SQLite Outbox**：工单创建时生成带 `sha256` 摘要的不可变 `Mandate`（锁定授权路径、能力与命令白名单），状态迁移与副作用队列在 SQLite `STRICT` 表（WAL 模式）内原子提交。Worker 在隔离 Git Worktree 中自主执行，产出的变更经范围校验后由用户一键采纳合并（`adopt`）或丢弃（`discard`）。
5. **独立 Watchdog 看门狗**：持续检测孤儿进程、心跳超时、执行超时、重复报错死循环与 Mandate 越界改动，按策略自动恢复重排或 fail-closed 熔断上报。
6. **外部事件源总线（微信 iLink + GitHub Issues / PR）**：
   - **微信 iLink `superagent` 会话模式**：在微信设置中切换为 `superagent` 后，新消息立即经 Router 受理秒回回执，同话题追问直通 Worker，发送 `/new` 开启第二个并发工单；Worker 完成后经 `EMIT_CHANNEL_REPLY` Outbox 自动回推结果与 `/adopt` / `/discard` 合并指令。
   - **GitHub Issues & PR Comments 桥接**：复用现有 GitHub Connector 凭据与 SSRF 校验；未订阅的新 Issue / 评论需命中 `triggerMention`（默认 `@dda`）才进入慢路径建单，已订阅 Issue 的后续评论免 `@dda` 直接直通 Worker，回写评论强制携带 `<!-- dda-superagent -->` 标记防回环自触发。

---

## BotHub 常驻智能体与多人多 Bot 群聊（Grok Bot / OpenAI Dot / Meta Muse）

dda 同步在 Runtime、Windows Desktop、Linux CLI 与鸿蒙端内置 **BotHub** 协作空间，将三类常驻 Agent 产品理念与受控安全门禁深度融合：

1. **常驻专职 Bot 与多 Bot 群聊接力（Grok Bot 理念）**：
   - 内置 `@dot`（全栈推进官）、`@grok-ops`（流程与简报执行官）、`@muse`（共享空间与协调官）、`@reviewer`（安全与质量审校官），支持创建最多 32 个自定义常驻 Bot，单群挂载 1–6 个 Bot。
   - 支持 `@handle` 点名、`@all` 群呼、专长自动选人首答以及 `[HANDOFF: @handle]` 自主接力；房间提供 `auto` / `mention_only` / `ask_before_handoff` 策略与 `maxHandoffDepth`（1–5）防死循环护栏。
   - **Teach-a-Task 可复用流程**：通过自然语言示范（`/teach` 或表单）沉淀多步 Routine；凡含副作用语义（写入、删除、发送、发布、部署等）的步骤自动暂停生成 **Human-in-the-Loop Check-in 审批卡**，经人类 `/approve` 批准后继续执行。
2. **多人 + 多 Bot 共享群聊与私密记忆隔离（OpenAI Dot & Group Chats 理念）**：
   - 群聊同时支持多个人类协作者（邀请码 / `/invite`）与多个常驻 Bot 共同协作。
   - 默认强制开启 **私密记忆群聊隔离**：`PRIVATE_1ON1` 私聊专属记忆在 `GROUP` 群聊与跨 Bot 协调中 100% 剔除，所有跨 Bot / 出站消息执行敏感凭据脱敏。
3. **Meta Muse 共享 Space 与隐私受控协调契约（Muse Network）**：
   - 每个房间内置结构化共享 **Space** 看板（任务清单 / 共享笔记 / 决策纪要 / 日程协调表），人类与 Bot（`[SPACE_UPDATE]` 协议）共同维护并生成分享 Token。
   - 支持发起两轮 **Bot-to-Bot 协调契约（Pact）**，仅交换 `shareableFields` 白名单内的公开记忆标签，结论自动沉淀至共享 Space。
4. **外部群聊桥接**：微信 iLink 新增 `threadMode: 'bothub'`，支持嘈杂群 `@bot` 唤醒门禁、`<!-- dda-bothub -->` 防自回环标记及 `/approve <checkinId>` 远程审批。
