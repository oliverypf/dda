# hmCodex Gateway 与本机命令桥（Local Exec Bridge）

`gateway/` 提供供 HarmonyOS 本地客户端按需使用的本机命令桥 `local-exec-bridge.mjs`（以及启动脚本 `start-harmony-bridge.sh`）。它不是必需服务，默认仅监听本机回环地址（`127.0.0.1`），用于在 HarmonyOS PC 等环境中执行沙箱外工具链命令（如 `node`、`npm`、`git`）。

## 快速启动

```sh
# 前台运行（默认监听 127.0.0.1:18765，自动生成 Bearer Token 并写入 .dda-bridge.json）
node gateway/local-exec-bridge.mjs --root /path/to/project

# 或使用封装脚本以守护进程方式启动 / 查看状态 / 停止
sh gateway/start-harmony-bridge.sh -d /path/to/project
sh gateway/start-harmony-bridge.sh status /path/to/project
sh gateway/start-harmony-bridge.sh stop /path/to/project
```

常用参数：
- `--host <ip>`：监听地址，默认 `127.0.0.1`。非回环地址默认拒绝明文 HTTP，除非显式传入 `--allow-remote-http`。
- `--port <port>`：监听端口，默认 `18765`。
- `--root <dir>`：工作区根目录，默认当前工作目录。
- `--token <secret>`：自定义 Bearer Token；未指定时自动生成随机 128-bit Token。
- `--no-auth`：关闭 Token 校验（仅允许回环地址）。
- `--prepend-path <dir>`：为子进程 `PATH` 前置额外目录。

## 安全模型

1. **回环绑定与 DNS 重绑定 / CSRF 防护**：
   - 监听回环地址时校验 `Host` 请求头必须为 `127.0.0.1`、`localhost` 或 `[::1]`。
   - `POST /exec` 拒绝携带 `Origin` 请求头或 `Sec-Fetch-Site: cross-site / same-site` 的浏览器跨站请求，并强制要求 `Content-Type: application/json`。
2. **Bearer 鉴权与健康检查最小暴露**：
   - 使用常量时间比较校验 `Authorization: Bearer <token>`。
   - `GET /health` 在启用鉴权且未认证时隐藏 `root` 与 `pid` 字段。
   - 启动输出在非 TTY 环境（如重定向到 `.dda-bridge.log`）不打印明文 Token；`start-harmony-bridge.sh` 写入日志前设置 `umask 077`，停止前校验 `/proc/$pid/cmdline`。
3. **路径与符号链接边界**：
   - `resolveSafeCwd()` 对工作区根目录与目标 `cwd` 同时执行 `fs.realpathSync()`，阻止符号链接逃逸与 `../` 遍历。
   - 仅当 `cwd` 为 HarmonyOS 应用内部沙箱路径（`/data/storage/...`）时才回退至工作区根目录，其他越界路径一律返回 HTTP 400。
4. **子进程环境与生命周期隔离**：
   - 子进程启动前剥离敏感宿主环境变量（`DDA_BRIDGE_TOKEN`、`OPENAI_API_KEY`、`DEEPSEEK_API_KEY`、`ANTHROPIC_API_KEY`、`OPENCODE_GO_API_KEY`、`AWS_SECRET_ACCESS_KEY`、`GITHUB_TOKEN`、`GH_TOKEN` 及 `*_API_KEY` / `*_SECRET_KEY` / `*_ACCESS_TOKEN`）。
   - 超时或客户端断开连接时终止整个子进程树（POSIX 使用独立进程组 `detached: true` + `process.kill(-pid)`，Windows 使用 `taskkill /PID <pid> /T /F`）。
5. **客户端自动发现边界**：
   - 启动时以 `0o600` 权限在工作区根目录写入 `.dda-bridge.json`。HarmonyOS 客户端仅通过宿主内部方法读取该文件，且严格限制桥接 URL 仅指向本机回环地址；模型工具无法直接读取 `.dda-bridge.json` 或 `.dda-bridge.log`。
