# dda CLI

`dda`（兼容别名 `hmcodex`）是无界面终端程序，同一套 Node 入口可以在 Linux、Windows 和鸿蒙 PC 上运行。它不包含 Tauri、Web UI 或 ArkUI，只负责参数、JSONL、审批输入、退出码和进程生命周期。任务、安全、模型和事件仍由 `runtime/` 执行。

启动时按当前系统选择平台：

| 系统 | 平台标识 | 数据目录 |
| --- | --- | --- |
| Linux | `linux-cli` | XDG，默认 `~/.local/share/hmcodex` |
| Windows | `windows-cli` | `%LOCALAPPDATA%\hmCodex`，与桌面端共用 |
| 鸿蒙 PC | `harmonyos-cli` | 有 XDG 或 `HOME` 时使用同一套家目录布局 |

鸿蒙 PC 如果 Node 把 `process.platform` 报成 `linux`，只要系统描述、`OHOS_SDK_HOME` 或 `HARMONYOS_SDK_HOME` 能看出鸿蒙，仍会使用 `harmonyos-cli`。也可以显式设置 `DDA_PLATFORM`。鸿蒙上的 ArkUI 应用仍是独立客户端；这个 CLI 只在该机器提供 Node.js 24 或更新版本时运行。

CLI 和 runtime 只读取 `DDA_*` 环境变量。旧的 `HMCODEX_*` 名称不再作为别名生效。

## 要求

- Linux x86_64、glibc
- Node.js 24 或更新版本（`package.json` 的 `engines` 要求 `>=24.0.0`）。CLI 启动时会检查 Node 主版本，低于 24 直接以 `DEPENDENCY_ERROR`（退出码 10）干净失败，不会再暴露底层 `node:sqlite` 的隐晦报错
- 不需要桌面会话、`DISPLAY` 或 Wayland

## 安装

### 从仓库运行

```bash
chmod +x linux-cli/bin/dda.mjs
node linux-cli/bin/dda.mjs --version
```

也可以把 `linux-cli/bin` 加入 `PATH`，之后直接运行 `dda`。

**Windows 二进制路径（本轮不装 PATH）：** `%LOCALAPPDATA%\hmCodex` 是**数据目录**，不是 CLI 安装根。仓库或解包的 `dda-cli` 包里，Windows 用：

```text
<root>\linux-cli\bin\dda.cmd
```

（需要本机已有 `node` 在 PATH。）`<root>\bin\dda` 是 POSIX 启动脚本，Windows 代理不要用它。本轮桌面 NSIS **不会**把 `dda` 装进 PATH；可选地自行把 `<root>\linux-cli\bin` 加进用户 PATH，验收以文档化的 `dda.cmd` 路径为准。

### 自包含 tar.gz 起步件

```bash
# 打包前先装好 runtime 依赖（脚本缺依赖会报 RUNTIME_DEPENDENCIES_MISSING）
(cd runtime && npm install)
node linux-cli/scripts/pack.mjs
# 产出 linux-cli/dist/dda-cli-<version>.tar.gz（内含 linux-cli + runtime + runtime/node_modules）

# 在目标机（需已安装 Node.js 24）上安装：
tar -xzf dda-cli-<version>.tar.gz -C /opt
export PATH="/opt/dda-cli/bin:$PATH"
dda --version
dda health
```

解包后的 `bin/dda` 是一个 POSIX 启动脚本，用宿主机的 `node` 运行捆绑的入口，捆绑包自带
`runtime/node_modules`，不需要再联网安装依赖。`node linux-cli/scripts/pack.mjs` 会打印产物路径、字节数和 sha256。

发布形态目前只有上面两种：仓库内 Node 入口和自包含 tar.gz 起步件。deb、AppImage、npm registry 包、ARM64、musl 和单文件（Node SEA）打包都还没有做。

## 数据目录

未指定路径时使用 XDG：

| 用途 | 默认路径 |
| --- | --- |
| 配置 | `${XDG_CONFIG_HOME:-$HOME/.config}/hmcodex/model-config.json` |
| 数据 | `${XDG_DATA_HOME:-$HOME/.local/share}/hmcodex/` |
| 状态 | `${XDG_STATE_HOME:-$HOME/.local/state}/hmcodex/` |
| 缓存 | `${XDG_CACHE_HOME:-$HOME/.cache}/hmcodex/` |
| 日志 | `${XDG_STATE_HOME:-$HOME/.local/state}/hmcodex/logs/` |

`--data-dir` 和 `DDA_DATA_DIR` 会覆盖数据根目录，所有 store 都从这一次解析结果派生。新建目录使用 `0700`。密钥只在对应平面仍指向默认主机时才自动传递：模型平面默认传 `OPENCODE_GO_API_KEY`，Jev 平面默认传 `JEV_API_KEY`。一旦用配置或 `DDA_MODEL_ENDPOINT` / `DDA_JEV_ENDPOINT` 改写了端点，就必须用 `apiKeyEnv`（或 `DDA_MODEL_API_KEY_ENV` / `DDA_JEV_API_KEY_ENV`）为该主机显式命名密钥变量——默认密钥不会被发到被改写的主机。被命名的密钥变量会传给子进程，未声明的密钥环境变量会被去掉。API key 不会写入配置、事件或支持信息。

Windows CLI 使用上面表格里的 `%LOCALAPPDATA%\hmCodex`。未设置 `DDA_PLATFORM` 的 runtime 仍保持原来的 Windows 目录规则，避免在 Linux 上跑 Windows 测试时改掉路径。

## Jev 决策

Jev 需要每个部署显式开启，满足下面任一条件才算“已配置”：

- 部署本地的 `model-config.json` 里有 `decision` 块；
- 环境里设置了任意 `DDA_JEV_*` 变量，例如 `DDA_JEV_ENABLED=1`，或 `DDA_JEV_ENDPOINT` + `DDA_JEV_API_KEY_ENV`。

`enabled` 默认为 false（停用）。只有在已配置的基础上显式设置 `DDA_JEV_ENABLED=1` 或 `decision.enabled: true`，并且对应密钥变量有值，runtime 才会真正调用 Jev。只设置 `JEV_API_KEY` 或仅配置端点不会开启 Jev。没开启、缺密钥、超时或返回无效时，决策层记为规则兜底（`source: rule`），保持保守：只读工具可以继续，副作用仍走审批，行为判定为 `UNCERTAIN`。任务结果里的 `decisionLayer.enabled` / `configured` 反映实际状态。

未改写端点时，默认直连 TypeSafe 官方 System One 接口（`https://api.typesafe.ai/v1/systemone`，密钥变量 `JEV_API_KEY`）。密钥和端点由各自部署的环境在本地提供，仓库不预置具体部署的密钥配置。

使用 OpenCode Go 订阅时：`decision.endpoint=https://opencode.ai/zen/go/v1/systemone`，`model=gemini-decision-1`，`apiKeyEnv=OPENCODE_GO_API_KEY`。Go 里的 `jev-1.14` 和 Zen 的 `jev-1.13-free` 有地区限制，返回 403 RegionError 时改用 `gemini-decision-1`（Console `OPENCODE_API_KEY` 可后补；GO-key fallback 可用）。完整示例见 `runtime/model-config.example.json`。

如需换到别的 System One 主机（例如 OpenRouter / TypeSafe 备援），在部署本地的 `model-config.json` 里写 `decision` 块，为新端点命名 `apiKeyEnv`。

- 路径是 `systemone`，写成 `system_one` 会 404。
- Zen 用 `jev-1.13-free`；OpenRouter / TypeSafe 备援可用 `jev-latest` 或 `typesafe/jev-1.13`。`typesafe/jev-router` 是聊天路由模型，System One 接口会返回 400，不要用在这里。
- 改写端点后，默认的 `JEV_API_KEY` 不会被发到新主机；用 `decision.apiKeyEnv` 或 `DDA_JEV_API_KEY_ENV` 命名该主机要用的密钥变量。

## 交互式 REPL

在交互终端（`stdin` 与 `stderr` 均为 TTY）中直接运行 `dda` 即可进入多轮 REPL；显式子命令 `dda repl` 与同义入口 `dda chat`、`dda --repl`、`dda --interactive`、`dda -i` 也可进入（查看帮助请用 `dda --help` / `dda -h`，查看版本用 `dda --version` / `dda -v`）。它复用同一个 `readline.Interface` 维护多轮对话、会话切换、审批与 `user.clarify` 问答，不重新实现任何 runtime 核心逻辑：

```bash
dda
dda repl --workspace /path/to/project
dda repl --unbound-project --stream
dda repl --workspace /path/to/project --thread-id THREAD_ID --prompt "继续检查"
```

要点：

- 显式传入 `--workspace` 时会严格校验路径；省略时默认绑定当前目录，若当前目录是文件系统根目录或受限目录（如 `/proc`、`/sys`），则自动回退到通用对话模式并给出提示；传 `--unbound-project` 可直接进入通用对话模式（与 `--workspace` 互斥）。
- 支持行尾 `\` 续行和 ```` ``` ```` 代码块多行输入，TTY 下支持历史记录（`${XDG_STATE_HOME:-$HOME/.local/state}/hmcodex/repl_history`，权限 `0600`）和 `/` 指令补全。
- 交互审批与澄清：TTY 下默认 `--approval-mode prompt`；非 TTY 默认 `deny`（不支持 `--approval-mode jsonl`，因为 `stdin` 由 REPL 拥有）。
- `--stream` 会在人类模式下把 `model.text_delta` 实时输出到 `stdout`，并避免在回合结束时重复打印。
- `SIGINT`（Ctrl+C）：任务执行中首次取消当前任务（再次强制终止），不退出 REPL；空闲时清空输入草稿，空输入下连按两次 Ctrl+C 退出。

常用斜杠指令：

| 指令 | 说明 |
| --- | --- |
| `/new [标题]` / `/reset` | 开启新会话 |
| `/threads [N]` / `/history [N]` | 查看会话列表（当前会话标 `*`） |
| `/thread [ID]` / `/use ID` | 查看当前会话或切换到指定会话 |
| `/fork [标题]` | 从当前会话分叉 |
| `/resume [补充说明]` / `/retry` | 续接当前会话断点或暂停任务 |
| `/workspace [PATH\|--unbound]` / `/ws` / `/cd` / `/unbound` | 查看或切换工作区 / 通用对话 |
| `/model` / `/vision` / `/effort` / `/access` / `/approval` | 查看或调整会话参数 |
| `/image [clear\|PATH...]` / `/attach` | 管理下一轮附带图片 |
| `/stream` / `/verbose` / `/quiet` | 开关流式输出、详细日志或静默事件 |
| `/say <文本>` | 原样发送以 `/` 开头的提示词 |
| `/status` / `/clear` / `/help` / `/exit` | 查看状态、清屏、帮助、退出 |
| `/health` `/tools` `/memory` `/skill` `/council` `/connector` `/schedule` `/superagent` `/bothub` `/wechat` `/provider` `/git-audit` `/diagnose` `/execution-state` `/harness-events` `/model-profile` `/plugin` `/recovery` `/support-info` `/dashboard` `/metrics` `/capacity` `/thread-events` `/cancel` | 透传受控 `dda` 子命令，自动继承数据目录、配置、工作区与输出格式 |

## 命令

```bash
dda health
dda repl [--workspace /path/to/project | --unbound-project] [--thread-id ID] [--model ID] [--stream]
dda task --workspace /path/to/project --prompt "检查项目结构"
dda task --workspace /path/to/project --prompt-file ./prompt.txt
dda thread list
dda thread get --thread-id THREAD_ID
dda thread-events --thread-id THREAD_ID [--limit 50]
dda cancel --run-id RUN_ID [--reason TEXT]
dda cancel list
dda recovery
dda tools --workspace /path/to/project
dda memory list
dda git-audit list [--run-id RUN_ID]
dda diagnose --thread-id THREAD_ID | --run-id RUN_ID | --title TEXT
dda execution-state list [--record-type intent|approval|lease]
dda harness-events summary|list [--run-id RUN_ID]
dda model-profile list
dda plugin list
dda support-info
```

`--prompt` 与 `--prompt-file` 互斥。都没有时：在 `READ_ONLY` 或 `CONTROLLED --approval-mode deny` 且 stdin 非 TTY 时，从 stdin 读任务文案；`CONTROLLED --approval-mode jsonl` 时 stdin 留给审批，不能再当 prompt（非 TTY 下缺 prompt 返回 `ARGUMENT_INVALID`）。CLI 把文案作为 runtime 的 `--prompt` 参数转发，不会把任务文案写到 runtime 子进程的 stdin。

默认 `--format` 跟随 **stderr** 是否为 TTY：有 TTY → `human`，否则 → `jsonl`。只管道 stdout、stderr 仍是终端时，默认仍是 `human`。显式 `--format` 优先。默认执行模式是 `READ_ONLY`。

### 代理调用约定（最短）

| 项 | 规则 |
| --- | --- |
| Binary | **Windows：** 仅当已把 `<root>\linux-cli\bin` 加进 PATH 时用 `dda`，否则用 `<root>\linux-cli\bin\dda.cmd`。**Linux 打包：** `<root>/bin/dda`。（没有 `hmcodex.cmd`；别名只是 npm `bin` 名。） |
| cwd | 调用方自定；工作区始终靠 `--workspace`，不由 cwd 推断 |
| Env | 只用 `DDA_*`（外加配置命名的 API key 环境变量）。`HMCODEX_*` 不再作别名 |
| Format | 解析时传 `--format jsonl`。默认 jsonl 仅当 stderr 非 TTY。jsonl 模式下 task 的 stdout 每行一个 JSON 对象（事件，最后一行结果） |
| Read-only default | 省略 `--execution-mode` → `READ_ONLY` |
| Controlled | 必须 `--execution-mode CONTROLLED` 并配置租约环境变量（`DDA_LEASE_*`） |
| Approvals | 不要加 `--yes` / `--approve` / 粘性自动批准（未知参数 → `UNKNOWN_ARGUMENT`，退出码 2）。代理用 `--approval-mode jsonl`（`approval_response` 匹配 `requestId` + `displayedDigest`）或 `deny` |
| Timeouts | 退出码 1，错误 `TASK_RESULT_UNKNOWN`，写入 ledger；再跑 `dda recovery` |
| Cancel / signal | SIGINT→130、SIGTERM→7；**没有**最终 `ok:false` JSONL。若未见到 `run.cancelled`，CLI 会在数据目录写 `CANCELLED` ledger（`SIGINT_NO_TERMINAL` / `SIGTERM_NO_TERMINAL`）。不要假设 cancel 有带 `error.code` 的结果行 |
| Watch loop | 退出码 ≠ 0 时：有最终 `ok:false` → 解析该行；退出 **130/7** 且无最终 `ok:false` → `dda recovery` 看 `cliUnknownOutcomes` / cancelled ledger |
| Failure class | **优先**读各表面的 harness `failureClass`（见下）。仅当缺失时才用 CLI 回退四类（`prompt`/`tool`/`policy`/`infra`） |

受控模式必须显式写出，并且不能自动批准：

```bash
dda task --workspace /path/to/project --prompt "运行测试" \
  --execution-mode CONTROLLED --approval-mode deny
```

受控动作还需要部署环境授予租约范围，例如 `DDA_LEASE_CAPABILITIES=shell.execute`、`DDA_LEASE_COMMANDS=node`；没授予的能力直接返回 `SAFETY_LEASE_REQUIRED`，不会进入审批。

三种审批方式：

- `prompt`：stdin 和 stderr 都是终端时才可用，也是这种情况下的默认值。CLI 在 stderr 显示 requestId、digest、风险、命令/路径和过期时间，然后问 `[y/N]`。只有 `y` / `yes` 批准；其他输入、Ctrl-D 或 stdin 关闭都算拒绝。多个请求按顺序逐个询问。
- `jsonl`：从 stdin 逐行读取下面的消息，按 `requestId` 匹配等待中的请求。stdin 结束时，所有还在等待的请求立即拒绝，不会一直等到过期。
- `deny`：每个请求都立即拒绝。

```json
{"type":"approval_response","requestId":"approval-123","approved":true,"displayedDigest":"sha256:..."}
```

当模型调用 `user.clarify` 发起澄清问题（`clarification.requested`）时：

- `prompt` 模式下，CLI 会在 stderr 展示问题和编号选项，用户在终端输入选项编号或自定义文本即可回复；
- `jsonl` 模式下，通过同一 stdin 流发送 `clarification_response`：

```json
{"type":"clarification_response","requestId":"clarify-123","selectedOptionId":"option-1"}
```

（也可用 `"answer":"自定义文本"` 代替 `selectedOptionId`。）澄清回复仅作为不可信用户输入回传给模型，不授予任何文件或命令审批权限。

digest 不一致、JSON 无效或字段缺失都会作为拒绝回给 runtime。没有 TTY 又没指定 `jsonl` / `deny` 时直接返回 `APPROVAL_UNAVAILABLE`（退出码 5）。审批被拒绝或过期后任务失败，退出码是 5，jsonl 结果带 `"approval":"DECLINED"`。CLI 不保存“以后自动批准”。

当前限制：`CONTROLLED` 在 Linux 上映射到 Phase 1.5 受控通道 `WINDOWS_PHASE1_5_CONTROLLED`（受 lease、审批和审计约束的受控策略），不再继承 Phase 2 的 `WINDOWS_FULL_LOCAL` 全本地发布门；端到端审批测试只在 Linux 上跑过，Windows / 鸿蒙真机冒烟（on-device smoke）还没做——`%LOCALAPPDATA%` 布局、进程组清理、受控审批和鸿蒙 PC 上的 Node.js 24 都只在 Linux 上以平台注入的方式回归过。


### 代理可观测性（JSONL / 失败归因 / 审计路径）

#### Task JSONL 契约
- 流式事件与最终结果行在已知时应带 `runId`。
- 事件使用 runtime 已有的 `type`/`kind`（例如 `runtime_event` + `approval.requested` / `harness.progress` / `run.failed`）；本轮不改名。
- 失败或拒绝时，CLI 重建的最终行带稳定 `error.code`（以及适用的退出码映射）。审批被拒时稳定信号是 **退出码 5** 与 `approval:"DECLINED"`；**不要**要求 `error.code` 一定是 `APPROVAL_*`（runtime 常留下原始消息字符串）。
- 重建失败最终行时会保留 runtime 附带的 `harness`（含 `harness.recovery`），以便代理继续看到 `failureClass`。

#### `failureClass` 表面路径（harness 优先，勿改名）
| 表面 | 路径 |
| --- | --- |
| `harness.progress` 事件 | `payload.recovery.failureClass` |
| `supervise status` | 顶层 `recovery.failureClass` |
| runtime 最终结果 / CLI 重建的最终 JSONL | `harness.recovery.failureClass` |

稳定 harness 类名（原样转发，不要映射成 `tool`/`policy`）：`TOOL_LOOP_LIMIT`、`APPROVAL_EXPIRED`、`WORKSPACE_HANDLER_REPEATED_FAILURE`、`MODEL_TRANSPORT`。

#### CLI 回退四类（仅当 `failureClass` 缺失）
| Class | 来自（已有 CLI `error.code` / 退出） |
| --- | --- |
| `prompt` | `PROMPT_REQUIRED`；以及 prompt 解析相关的 `ARGUMENT_INVALID`（缺 prompt / `--prompt`+`--prompt-file` 冲突 / 空 `--prompt-file`）。**不含**缺 `--workspace`、坏 flag 或其他 `ARGUMENT_INVALID` |
| `tool` | 经 `errorResult` 落到最终 CLI 结果的 tool/exec 失败码 |
| `policy` | 退出 5 且 `approval:"DECLINED"`；`APPROVAL_UNAVAILABLE`；最终 `error.code` 为 `SAFETY_LEASE_*` 时 |
| `infra` | `DEPENDENCY_ERROR`、超时→`TASK_RESULT_UNKNOWN`、`PROTOCOL_ERROR`、存储类 |

不要把下列项塞进上表：harness `failureClass` 字符串本身；“模型拒绝且未用工具”；denylist；`TOOL_NOT_ALLOWED_IN_MODE`（那是 `tool.result` 的 `errorCode`，不是最终 CLI 码）。

#### 错误码对照表（harness 自带 `failureClass` 时优先；不扩展上表四类定义）
| 错误码 | 退出码 | failureClass | 回退旁注（仅无 failureClass 时） |
| --- | --- | --- | --- |
| `MODEL_TRANSPORT` | 1 | `MODEL_TRANSPORT` | infra |
| `MODEL_PROVIDER_REJECTED:<status>` | 3 | （无） | 靠退出码 3 区分 |
| `MODEL_REQUEST_REJECTED` / `MODEL_REQUEST_REJECTED:<status>` | 1 | （无） | prompt（旁注） |
| `MODEL_RETRY_CONFIG_INVALID` | 3 | （无） | 配置 |
| `408` 归类为 `MODEL_TRANSPORT` | 1 | `MODEL_TRANSPORT` | infra |

#### 审计 / support / recovery 路径
平台数据根（可用 `--data-dir` / `DDA_DATA_DIR` 覆盖）：
- Linux / 鸿蒙 CLI：`${XDG_DATA_HOME:-$HOME/.local/share}/hmcodex/`
- Windows CLI：`%LOCALAPPDATA%\hmCodex`

| 产物 | 位置 / 命令 |
| --- | --- |
| CLI unknown/cancel ledger | `<data-root>/cli-unknown-outcomes.json` |
| `dda recovery` | 返回 runtime 对账结果，并附带 `cliUnknownOutcomes`（超时 UNKNOWN 与无终态 cancel 的 CANCELLED） |
| `dda support-info` | 平台、路径、权限、模型摘要等（不含 API key） |
| `dda support-bundle --output PATH` | 打包支持材料到指定路径 |

超时：退出 1 + 最终 JSONL `TASK_RESULT_UNKNOWN`（`state:"UNKNOWN"`）并写 ledger。Cancel：无最终 `ok:false` 时靠 `dda recovery` → `cliUnknownOutcomes` 对账。

#### 代理 harness 循环（扩现有，不另起入口）
- 日常任务：内置 harness（`harness.progress`、写入摘要、recovery 检查）见仓库 `docs/DDA_TASK_HARNESS.md`。
- 隔离循环：在与 `dda.cmd` / pack 相同的安装根执行：
  ```bash
  node <install-root>/runtime/src/index.mjs supervise prepare task.json
  node <install-root>/runtime/src/index.mjs supervise run task.json attempt-1 prompt.txt
  node <install-root>/runtime/src/index.mjs supervise status task.json attempt-1
  ```
  Pack 用户**不要**调用 `desktop/scripts/supervise-dda-task.mjs`（那是仓库 shim，不在 tar.gz 里）。本轮**没有** `dda supervise` CLI 透传。

## 退出码

| 码 | 含义 |
| ---: | --- |
| 0 | 成功 |
| 1 | 未分类 runtime 错误 |
| 2 | 参数错误 |
| 3 | 配置错误 |
| 4 | 工作区错误 |
| 5 | 审批拒绝或没有审批通道 |
| 6 | 安全策略拒绝 |
| 7 | 取消 |
| 8 | 协议错误 |
| 9 | 存储错误 |
| 10 | 依赖缺失 |
| 130 | SIGINT |

## 验证

```bash
node --test linux-cli/test/*.test.mjs runtime/test/platform.test.mjs runtime/test/release-channel.test.mjs
```

`linux-cli/test/controlled-approval.test.mjs` 用假模型服务端到端覆盖 deny、jsonl 批准、digest 不一致、stdin 结束、终端 y/n，以及通过 `bin/dda.mjs` 的 stdin 审批。`linux-cli/test/jev-opt-in.test.mjs` 覆盖 Jev 的显式开启规则。`linux-cli/test/node-check.test.mjs` 覆盖 Node >= 24 启动门。`linux-cli/test/contract-nits.test.mjs` 覆盖超时写入 `UNKNOWN` 记录并被 recovery 看到、以及未知状态事件的分类。`linux-cli/test/packaging.test.mjs` 在 Node 24 上冒烟验证打包产物解包后能跑 `--version` 和 `health`。`linux-cli/test/observability.test.mjs` 覆盖失败最终行保留 `harness.recovery`（declined 路径）以及 harness.progress / supervise status 的 `failureClass` 形状。

## 超时与取消

- CLI 超时不等于动作被取消：超时后输出最终 JSONL `TASK_RESULT_UNKNOWN`（`state: UNKNOWN`，退出码 1），并在数据目录写入 `cli-unknown-outcomes.json` 一条 `UNKNOWN` 记录。
- `dda recovery` 会把这些 CLI 记录作为 `cliUnknownOutcomes` 字段一并返回，便于对账。
- SIGINT/SIGTERM 中断后：**不会**再发最终 `ok:false` JSONL（退出码 130 或 7）。如果 runtime 没来得及写取消终态，CLI 会补写一条 `CANCELLED` 记录（`SIGINT_NO_TERMINAL` / `SIGTERM_NO_TERMINAL`）。代理应跑 `dda recovery` 读 ledger，不要假设存在带 `error.code` 的 cancel 结果行。

## 还未做

- deb、AppImage、npm registry 包、ARM64、musl、Node SEA（已交付的只有自包含 tar.gz 起步件）
- Windows / 鸿蒙真机冒烟（on-device smoke）
- 把受控执行变成默认能力。现在默认仍是只读，受控动作要显式打开，并经过 runtime 原有的 Lease、审批和审计
