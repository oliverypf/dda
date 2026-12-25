# dda-desktop.exe 编译构建记录 (BUILD-EXE-RECORD)

任务：编译 exe。本文记录可复现的构建命令、工具链与产物路径；结果以实际构建输出为准。

## 项目与目标

- 项目：dda（本仓库 `desktop/` 为 Tauri 2 桌面客户端，`runtime/` 为随包 Node/Cordis 运行时）
- 入口/清单：`desktop/src-tauri/Cargo.toml`（Rust 主程序）、`desktop/package.json`（前端与脚本）、`desktop/src-tauri/tauri.conf.json`
- 产物：`dda-desktop.exe`（productName `dda`，mainBinaryName `dda-desktop`，version 0.1.0）
- 目标平台/位数：Windows x64（`x86_64-pc-windows-msvc`）
  - `rust-toolchain.toml` 固定 `stable-x86_64-pc-windows-msvc`
  - `.cargo/config.toml` 固定 MSVC 链接器绝对路径（VS 18 BuildTools，HostX64\x64\link.exe），因此不依赖 VS Developer Shell 环境变量

## 构建命令（在 `desktop/` 目录执行）

```powershell
npm install                       # 前端/CLI 依赖（首次）
npm run runtime:install           # 随包 runtime 依赖（首次，缺失 runtime/node_modules 时）
npm run build:windows:full-local  # 完整本地构建：生成 release exe 并 stage 可运行目录（tauri.conf.json bundle.targets=[]）
npm run build:windows:installer   # 生成 Windows NSIS 安装包（build-full-local.mjs --bundles nsis）
```

- `build:windows:full-local`（`desktop/scripts/build-full-local.mjs`）：设置 `DDA_BUILD_RELEASE_CHANNEL=WINDOWS_FULL_LOCAL`，自动检查依赖、处理被占用 exe 改名让位，成功后 `stage-desktop-build.mjs` 输出可运行目录并打印 `staged runnable desktop: <path>`。
- `build:windows:installer`：复用 `build-full-local.mjs --bundles nsis`，在产出 exe 与 staged 目录的同时生成 `release/bundle/nsis/dda_0.1.0_x64-setup.exe`。
- `npm run build:exe`：仅生成 release exe（`tauri build --no-bundle`，经 VsDevCmd 初始化）。
- `npm run build:windows:full-local:fast`：`--debug --no-bundle` 快速变体，产物为 debug exe。
- **Windows ARM64 说明**：若当前 Node 为 ARM64（`process.arch === 'arm64'`），`npm install` 会自动安装 `@tauri-apps/cli-win32-arm64-msvc`，该原生绑定可直接交叉编译 `--target x86_64-pc-windows-msvc`，**不要**再执行 `npm install @tauri-apps/cli-win32-x64-msvc`（会触发 `EBADPLATFORM` 报错）。下方 2026-11-13 历史记录仅对应 x64 Node 环境。

## 依赖版本（desktop/package.json）

- @tauri-apps/cli ^2.11.4、@tauri-apps/api ^2.11.1
- typescript ^7.0.2、vite ^8.2.2、vitest ^4.1.11
- 运行时要求 Node.js 22+（Cordis runtime 以 Node 子进程运行）

## 产物路径

- 主程序 exe：`desktop/src-tauri/target[-b199|-x64]/x86_64-pc-windows-msvc/release/dda-desktop.exe`
- 安装包（若 bundle 目标启用）：同级 `release/bundle/nsis|wix/`
- staged 可运行目录：由 `stage-desktop-build.mjs` 在构建成功后打印

## 状态

- 2026-10 会话检查：`target-b199`、`target-x64` 仅存在 debug 构建目录，尚未发现 release exe；本记录创建后执行完整构建并回填产物校验结果。

## 2026-11-13 构建结果（已验证）

- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时约 8 分 50 秒。
- 前置修复：首次执行报 `Cannot find module '@tauri-apps/cli-win32-x64-msvc'`，原因是 `node_modules/@tauri-apps/` 只装了 arm64 原生绑定。执行 `npm install --no-save --no-audit --no-fund --include=optional @tauri-apps/cli-win32-x64-msvc@2.11.4` 补齐后，`node node_modules/@tauri-apps/cli/tauri.js --version` 返回 `tauri-cli 2.11.4`。`desktop/package.json` 与 `desktop/package-lock.json` 未改动。
- 产物：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,656,192 字节（约 12 MB），生成时间 2026-11-13 16:49:31
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `062581d0a28b191810046fb79d54ee0581c84d2d91a2ad0f2cf90bc04b943f22`
- 前端产物同步重建：`desktop/dist/assets/`（`index-CGht79Cf.js`、`index-BkdVLwRU.css`）。
- Rust 编译仅有 2 条警告：`runtime_process_is_active` 未使用（dead_code）以及链接器 stdout 非 UTF-8，均不影响构建。
- 注意：`--no-bundle` 只生成裸 exe，不含 `tauri.conf.json` 中声明的 runtime / harness-model 资源。需要带资源、可直接运行的目录时用 `npm run build:windows:full-local`，或 `node scripts/stage-desktop-build.mjs --profile=release`。

## 第二次编译（增量）

- 触发：`desktop/src/main.ts` 在首次构建后有改动；在 `desktop/` 再次执行 `npm run build:exe`，退出码 0。
- 前端 chunk 由 `index-CGht79Cf.js` 变为 `index-_WCzeC9w.js`（415.77 kB），`dist/index.html` 已指向新 chunk；exe 二进制中可检索到 `index-_WCzeC9w.js`，旧 chunk 名已消失，确认新前端已嵌入。
- Rust 侧增量编译 `Finished release profile in 6m 44s`，仍只有原先那 2 条警告（dead_code、链接器 stdout 非 UTF-8）。
- 产物：11,656,704 字节，生成时间 2026-11-14 10:05:53，SHA-256 `b32dfb27241ccbfa449592bb3d89abeae57ab26021490da02a240636b7c63167`。
- 本次构建进程曾被长时间挂起（前端产物与最终链接之间间隔较大），但产物时序与内嵌资源校验均正常。最新值见下一节。

## 第三次编译（当前最新产物）

- 触发：11:19–11:45 之间共 8 个源码文件有改动（`desktop/src/domain/computer-access.ts`、`desktop/src/main.ts` 及 `runtime/src/` 下 6 个文件），此前 exe 不含这些改动；在 `desktop/` 再次执行 `npm run build:exe`，退出码 0，总耗时 6m38s。
- 前端 chunk 由 `index-CnRVQO0a.js` 变为 `index-Bw3BeD9Z.js`（417.63 kB），`dist/index.html` 已指向新 chunk；exe 中可检索到新 chunk 名，上一版 chunk 名已消失。
- Rust 增量编译 `Finished release profile in 5m 23s`，仍只有原先 2 条警告。
- **当前 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,658,240 字节，生成时间 2026-11-14 11:55:34
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `c0d73327420d24adad91b9c8b9609a358946dd5f09698e63c22693d320735ec3`
- 备注：11:10/11:14 另有本会话之外触发的一次构建（chunk `index-CnRVQO0a.js`，exe SHA-256 `44cb5022ad1020e598aa74a6c3f82bee32df8cff7893b02f7b3639218381d019`），本次已覆盖。

## 2026-11-14 再次编译（增量，当前最新产物）

- 命令：在 `desktop/` 执行 `npm run build:exe`，退出码 0；`Finished release profile [optimized] target(s) in 4m 05s`。
- 前置检查：`node v24.19.0`、`npm 11.17.0`、`cargo 1.98.0`、`tauri-cli 2.11.4`；`node_modules/@tauri-apps/cli-win32-x64-msvc` 已存在，无需补装原生绑定。
- 前端重建：`dist/assets/index-CnRVQO0a.js`（416.70 kB）、`dist/assets/index-BkdVLwRU.css`；`dist/index.html` 已指向新 chunk。
- Rust 侧仍只有原先 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建。
- **当前 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,657,728 字节，文件时间 2026-11-14T02:42:37Z
  - PE Machine `0x8664`（x64），Subsystem `WINDOWS_GUI`，ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `e9090fe177e7927ee061e27562c3dd2cc2b445051cce2316159ffa888c938776`
  - 内嵌前端校验：exe 内可检索到 `index-CnRVQO0a.js`，旧 chunk `index-_WCzeC9w.js` 已不存在，确认新前端已嵌入。
- 说明：`--no-bundle` 只产出裸 exe，不携带 `tauri.conf.json` 中声明的 runtime / harness-model 资源；需要可直接运行目录时执行 `npm run build:windows:full-local` 或 `node scripts/stage-desktop-build.mjs --profile=release`。

## 只读产物复核（未重新编译）

- 本次仅做证据复核，未执行新的构建：先确认 `desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe` 存在，再做 PE 头与源文件时间戳比对。
  - PE 头：`MZ`/`PE`，Machine `0x8664`（X64），Subsystem `WINDOWS_GUI`，`dll=false`，11,657,728 字节。
  - SHA-256 `e9090fe177e7927ee061e27562c3dd2cc2b445051cce2316159ffa888c938776`，文件时间 2026-11-14T02:42:37Z，与上一节记录一致。
  - 内嵌前端：可检索到 `index-CnRVQO0a.js`（`freshChunkEmbedded=true`），旧 chunk `index-_WCzeC9w.js` 已不存在。
- 源文件新鲜度比对（`desktop/src/main.ts`、`desktop/dist/index.html`、`desktop/src-tauri/src/main.rs`、`desktop/package.json`）：均不晚于 exe 时间（`anySourceNewerThanExe=false`），因此无需重新编译。
- 复核脚本为临时文件 `.codex-tmp/exe-artifact-digest.mjs`（已被 `.gitignore` 忽略），不属于产品代码。
- `desktop/src-tauri/target-b199`、`target-x64` 仍只有 `debug/` 子目录，无 release exe；可运行产物只存在于 `target/` 下。

## 第四次编译（最新产物，2026-11-14 14:48）

> 以下为当前最新产物；上方各节标题中带"当前最新产物"字样的均为历史记录（本文件存在并发写入，历史章节保留原样）。

- 命令：在 `desktop/` 执行 `npm run build:exe`，退出码 0，耗时 4m39s（Rust 增量 3m43s）。前置检查：无 dda-desktop.exe 进程占用，`@tauri-apps/cli-win32-x64-msvc` 绑定仍在。
- 关键情况：11:50 之后只有 3 个 `runtime/src/` 文件改动（`index.mjs`、`plugins/task-runner.mjs`、`task-harness.mjs`，均于 14:40 修改），`desktop/src` 与 Rust 源码未变。前端 chunk 仍为 `index-Bw3BeD9Z.js`（417.63 kB）。**这些 runtime 改动不会进入 `--no-bundle` 的 exe 二进制**——它们是 `tauri.conf.json` 的 bundle resources，属于外部资源。
- exe 哈希仍从 `c0d73327…` 变为 `f97f11da…`，大小不变（11,658,240 字节）；PE TimeDateStamp 是真实链接时间 `0x6AF80435`（2026-11-14 14:48），差异来自重新链接而非源码。
- **当前 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,658,240 字节，生成时间 2026-11-14 14:48:21，PE `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `f97f11da15a7b8726b546d17dd65c63f9a754b0d55bd04ae6901aee6dd416ecb`
- **含最新 runtime 的可运行目录**：执行 `node scripts/stage-desktop-build.mjs --profile=release` 生成
  - `C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-G0BMc5\dda-desktop.exe`
  - 目录内还含 `openviking-server.exe`、`runtime/src`、`runtime/node_modules`、`packages/harness-model`；上述 3 个改动文件与工作区逐字节 SHA-256 比对均为 MATCH，`latest.json` 已指向该目录。
- 结论：要让 14:40 的 runtime 改动真正生效，用这个 staged 目录运行；单独替换裸 exe 不会带上这些改动。

## 第五次编译（最新产物，2026-11-14 15:17）

- 触发：`desktop/src/main.ts` 于 07:04:54Z 被改动，晚于上一次 exe（06:48:21Z）和上一次前端构建（06:44:43Z），裸 exe 已过期。`git status` 显示 `desktop/src`、`desktop/src-tauri/src/lib.rs` 共 12 个已修改文件与 4 个未跟踪新文件（含 `domain/image-attachments.ts`、`domain/thinking-stream.ts`）。
- 命令：在 `desktop/` 执行 `npm run build:windows -- --no-bundle`（等价 `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 2m58s；`Finished release profile [optimized] target(s) in 2m 50s`。
- **阻塞点与处理**：首次执行失败于 `error: failed to remove file ...\release\dda-desktop.exe / 拒绝访问。 (os error 5)`——旧的 `dda-desktop.exe` 仍被运行中的实例占用。未终止任何用户进程，而是按本目录既有命名约定把旧二进制改名让位：`dda-desktop.locked-before-20261114-071406.exe`（旧 SHA-256 `f97f11da15a7b8726b546d17dd65c63f9a754b0d55bd04ae6901aee6dd416ecb`，11,658,240 字节，未删除）。改名后重建一次通过。
- 前端重建：`dist/assets/index-BxilQIL6.js`（417.92 kB）、`dist/assets/index-BkdVLwRU.css`（67.06 kB）；`dist/index.html` 已指向新 chunk，旧 chunk `index-Bw3BeD9Z.js` 已被替换。
- Rust 侧仍只有原先 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建。
- **当前 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,658,752 字节，文件时间 2026-11-14T07:17:51Z
  - PE `MZ`/`PE`，Machine `0x8664`（X64），Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section
  - SHA-256 `b0986210d9e8c68d3856e34cd55c3e46863a68bccd255636251fd658a99cf25f`
  - 内嵌前端校验：exe 内可检索到 `assets/index-BxilQIL6.js`（`embeddedChunks` 命中），确认本次前端已嵌入。
- 新鲜度比对（`desktop/src/main.ts`、`desktop/src-tauri/src/lib.rs`、`domain/image-attachments.ts`、`domain/thinking-stream.ts`、`dist/index.html`）：全部不晚于 exe，`anySourceNewerThanExe=false`。
- 说明：`--no-bundle` 只产出裸 exe，不携带 `tauri.conf.json` 中声明的 runtime / harness-model 资源；需要可直接运行目录时执行 `npm run build:windows:full-local` 或 `node scripts/stage-desktop-build.mjs --profile=release`。本次未启动 exe（GUI 程序无 `--help`，启动会重新占用产物并弹出窗口），验证以 PE 头、哈希、内嵌 chunk 与源文件时间戳为准。

## 第六次编译（最新产物，2026-11-14 15:27）

- 触发原因：只读复核发现 `desktop/src/main.ts` 的 mtime（2026-11-14T07:22:39Z）晚于第五次产物（07:17:51Z），即上一版裸 exe 已过期（`anySourceNewerThanExe=true`）；`git status --short` 另显示 `desktop/src` 与 `desktop/src-tauri/src/lib.rs` 共 14 个已修改文件、4 个未跟踪新文件（`domain/image-attachments.ts`、`domain/thinking-stream.ts` 及两个测试）。
- 前置检查：`desktop/node_modules/@tauri-apps/cli-win32-x64-msvc` 已就位，无需补装原生绑定。
- 命令：在 `desktop/` 执行 `npm run build:windows -- --no-bundle`（等价 `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 2m19s；`Finished release profile [optimized] target(s) in 2m 12s`，`Built application at: ...\release\dda-desktop.exe`。
- 前端重建：`dist/assets/index-COxx2nA1.js`（417.02 kB）、`dist/assets/index-C6s_tEFV.css`（66.77 kB）；`dist/index.html` 已指向新 chunk，旧 chunk `index-BxilQIL6.js` 未再出现。
- Rust 侧仍只有原先 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建；本次无文件占用错误，未改名或终止任何既有二进制。
- **当前 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,657,728 字节，文件时间 2026-11-14T07:27:39Z
  - PE `MZ`/`PE`，Machine `0x8664`（X64），Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section
  - SHA-256 `c343f5a705b154b90d4bb0ac6fc79e8fa1c61d3cfdae25cdf9d6083b3c364575`
  - 内嵌前端校验：exe 内可检索到 `assets/index-COxx2nA1.js`（`embeddedChunks` 命中）
- 新鲜度比对（`desktop/src/main.ts`、`desktop/src-tauri/src/lib.rs`、`desktop/src-tauri/src/main.rs`、`desktop/dist/index.html`、`domain/thinking-stream.ts`、`domain/image-attachments.ts`）：全部不晚于 exe，`anySourceNewerThanExe=false`。
- 校验脚本：`.codex-tmp/exe-artifact-digest.mjs`（已被 `.gitignore` 忽略，非产品代码）。

## 第七次编译（最新产物，2026-11-14 15:56）

- 触发：按既定构建入口重新执行一次完整本地构建，同时产出可直接运行目录与最新裸 exe。
- 命令：在 `desktop/` 执行 `node scripts/build-full-local.mjs`（内部 `tauri build --target x86_64-pc-windows-msvc`，含 bundle；`beforeBuildCommand` = `npm run build`），退出码 0，耗时 2m52s；`Finished release profile [optimized] target(s) in 2m 52s`，`Built application at: ...\release\dda-desktop.exe`。
- 前置检查：`desktop/node_modules/@tauri-apps/cli-win32-x64-msvc` 已就位，无需补装原生绑定；全程无文件占用错误，未改名或终止任何既有二进制。
- 前端重建：`dist/assets/index-COxx2nA1.js`（417.02 kB）、`dist/assets/index-C6s_tEFV.css`（66.77 kB）；chunk 名与第六次一致（前端源码未变），`dist/index.html` 指向该 chunk。
- Rust 侧仍只有原先 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建。
- **当前 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,657,728 字节，文件时间 2026-11-14T07:56:00Z
  - PE `MZ`/`PE`，Machine `0x8664`（X64），Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section
  - SHA-256 `e638c02ce8e167856f886240ab0fc62ba34d1bc5c15b0385977c095717b5608a`
  - 内嵌前端校验：`embeddedChunks` 命中 `assets/index-COxx2nA1.js`
- staged 可运行目录（含 runtime / harness-model 资源）：构建打印 `C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-cWS08W\dda-desktop.exe`；该目录位于 `%LOCALAPPDATA%`，属受保护路径，未能由工具独立复核。
- 新鲜度比对（`desktop/src/main.ts`、`desktop/src-tauri/src/lib.rs`、`desktop/dist/index.html`、`desktop/package.json`）：全部不晚于 exe，`anySourceNewerThanExe=false`。
- 安装包未更新：`bundle/msi/dda_0.1.0_x64_en-US.msi`（SHA-256 `742143a01c6e621812577b916d824968b782d86ca181a45afbd726e73150288a`，2026-10-31T04:01:23Z）与 `bundle/nsis/dda_0.1.0_x64-setup.exe`（SHA-256 `36f5af7ad6d96506de655c81a2290764326276441f6daddfdba36db1acc97227`，2026-10-31T04:02:39Z）仍是本轮之前的产物，本次未产出新安装包。
- 说明：未启动 exe（GUI 程序，启动会重新占用产物并弹出窗口）；验证以 PE 头、SHA-256、内嵌 chunk 与源文件时间戳为准。

## 产物复核（本轮，只读；未重新编译）

- 结论：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe` 存在，且相对于全部前端与 Rust 源文件都未过期，因此本轮不触发重建。
  - PE 头（`workspace.inspect_binary`）：`MZ`/`PE` 有效，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section，11,657,728 字节。
  - SHA-256 `e638c02ce8e167856f886240ab0fc62ba34d1bc5c15b0385977c095717b5608a`，文件时间 2026-11-14T07:56:00.351Z。
  - 内嵌前端：`desktop/dist/index.html` 当前声明的 chunk 为 `assets/index-COxx2nA1.js`，exe 内可检索到同名 chunk；Vite 的 chunk 名由内容哈希生成，名称命中说明嵌入的是当前前端构建而非旧产物。
- 新鲜度：本轮把校验脚本扩展为整树扫描（`@dir` 参数，内部跳过 `node_modules`/`target`/`target-*`/`dist`/`.git`），不再只抽查几个文件。
  - `desktop/src` 最新 mtime：`desktop/src/styles.css` 2026-11-14T07:22:46.257Z。
  - `desktop/src-tauri/src` 最新 mtime：`desktop/src-tauri/src/lib.rs` 2026-11-13T02:34:32.880Z。
  - 两者均不晚于 exe（`anySourceNewerThanExe=false`）。
- 脚本：`.codex-tmp/exe-artifact-digest.mjs`（被 `.gitignore` 忽略，非产品代码），用法 `node .codex-tmp/exe-artifact-digest.mjs <exe> [file ...] [@dir ...]`。
- 边界说明：`--no-bundle` 的裸 exe 不含 `tauri.conf.json` 声明的 runtime / harness-model 资源；`runtime/src` 的改动属于外部资源，不会进入 exe 二进制。需要连同最新 runtime 一起运行时，用 `npm run build:windows:full-local` 或 `node scripts/stage-desktop-build.mjs --profile=release`（staged 目录位于 `%LOCALAPPDATA%`，本轮未由工具独立复核）。
- 本轮未做：未启动 exe（GUI 应用，启动会占用产物并弹窗）、未重新编译、未修改产品代码。

## 产物复核（verifier recovery 轮次，只读；未重新编译）

- 复查对象：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - PE 头（`workspace.inspect_binary`）：`MZ`/`PE` 有效，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section，11,657,728 字节。
  - SHA-256 `e638c02ce8e167856f886240ab0fc62ba34d1bc5c15b0385977c095717b5608a`，文件时间 2026-11-14T07:56:00.351Z（与第七次编译记录一致，未出现新的重链接）。
  - 内嵌前端：`desktop/dist/index.html` 当前声明的 chunk 为 `assets/index-COxx2nA1.js`，exe 内检索命中同名 chunk（`embeddedChunks`），说明嵌入的是当前前端构建。
- 新鲜度：整树扫描 `desktop/src`、`desktop/src-tauri/src`、`runtime/src` 与 `desktop/src/main.ts`、`Cargo.toml`、`tauri.conf.json`、`dist/index.html`，全部不晚于 exe，`anySourceNewerThanExe=false`，因此本轮不触发重建。
- 安装包：`bundle/nsis/dda_0.1.0_x64-setup.exe`（6,918,930 字节）与 `dda_0.1.0_arm64-setup.exe` 仍在，属历史产物，本轮未重新打包。
- 冒烟边界：该程序为 `WINDOWS_GUI` 子系统，无 `--help`/`--version` CLI；启动会占用产物并弹出窗口，且执行租约只批准 node/npm/npx/cargo/rustc/git，因此本轮不做启动冒烟，验证依据为 PE 头、SHA-256、内嵌 chunk 与源文件时间戳。

## 最新产物（2026-11-14 22:28 编译，含 21:39 之后的 runtime 改动）

> 本文件存在多个会话并发写入，各节"第 N 次编译"按各自会话编号，互不对齐；判断当前产物以本节为准。

- 前置状态：开始时 exe 为 15:56 版（SHA-256 `e638c02c…`，前端 chunk `index-COxx2nA1.js`）。`desktop/src` 的 6 处改动（15:05–15:22）已被 15:53 的前端构建收录；**21:39–21:41 改动的 4 个 `runtime/src/` 文件才是本次真正的新增内容**（`access-mode-instructions.mjs`、`index.mjs`、`plugins/task-runner.mjs`、`task-context.mjs`），晚于所有既有 exe 与复核时间点。
- 首次执行 `npm run build:exe` 在链接阶段失败：`error: failed to remove file ...\dda-desktop.exe` / `拒绝访问。(os error 5)`。原因是运行中的进程锁定了旧 exe；**该进程名为 `dda_desktop.exe`（下划线）**，用 `Get-Process -Name 'dda-desktop'`（连字符）检查会漏掉。用 `[IO.File]::Open(..., 'None')` 独占打开测试可确认锁定。
- 处理：未终止任何用户进程，按本目录既有 `locked-before-*` 约定把旧 exe 改名为 `dda-desktop.locked-before-20261114-222155.exe`（保留未删除）后重跑，退出码 0，耗时 6m25s（Rust 增量 2m42s）。
- 前端 chunk 仍为 `index-COxx2nA1.js`（417.02 kB，CSS `index-C6s_tEFV.css`），exe 内检索命中；Rust 侧仍是原先 2 条警告。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,657,728 字节，生成时间 2026-11-14 22:28:23，PE `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6AF87007`
  - SHA-256 `c02e9c9dbb9def52033d1bc9ceb909c7056defe992bbf630082679fdf8cc5911`
- **含最新 runtime 的可运行目录**：`node scripts/stage-desktop-build.mjs --profile=release` →
  - `C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-CBKpOO\dda-desktop.exe`
  - 目录内含 `openviking-server.exe`、`runtime/src`、`runtime/node_modules`、`packages/harness-model`；上述 4 个 runtime 文件与工作区逐字节 SHA-256 比对全部 MATCH，staged exe 与裸 exe 哈希一致，`latest.json` 已更新（此前指向 `…-cWS08W`）。
- 结论：这 4 个 runtime 改动属于 bundle resources，不进裸 exe；要验证它们请运行 staged 目录。此前几节"整树扫描 `anySourceNewerThanExe=false`"的结论在 21:39 之后已不再成立。

## 第八次编译（当前最新产物，2026-11-15 08:50 本地 / 2026-11-15T00:50:48Z）

> 判断当前产物以本节为准。

- 触发：只读校验发现上一版 exe（SHA-256 `936aa301…`，2026-11-15T00:41:21Z）晚于前端构建但**早于** `desktop/src/styles.css`（2026-11-15T00:43:12Z），即样式改动未进入产物（`anyDesktopSourceNewerThanExe=true`）；`runtime/src` 最新 mtime 为 2026-11-14T13:41:16Z，未发生新改动。
- 命令：在 `desktop/` 执行 `npm run build:windows:full-local`（内部 `npm run build` + `tauri build --target x86_64-pc-windows-msvc`，含 bundle），退出码 0，耗时 192.8s；`Finished release profile [optimized] target(s) in 2m 56s`。
- 前端重建：`dist/assets/index-iZJiR_-Y.js`（417.61 kB）、`dist/assets/index-COHUHSZN.css`（67.01 kB）；`dist/index.html` 已指向新 chunk。
- Rust 侧仍只有原有 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建；无文件占用错误，未改名或终止任何既有二进制。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,658,240 字节，文件时间 2026-11-15T00:50:48.327Z
  - PE `MZ`/`PE` 有效，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section
  - SHA-256 `c71f84bd20ccae4cd141db27c8432dad7cc77a0091afa03e079ed3f2d4792ea2`，PE TimeDateStamp `0x6AF901E8`
  - 内嵌前端校验：exe 内可检索到 `assets/index-iZJiR_-Y.js` 与 `assets/index-COHUHSZN.css`（均为 `true`），旧 chunk `assets/index-COxx2nA1.js` 已不存在（`oldChunkPresent=false`）
- 新鲜度：整树扫描 `desktop/src`、`desktop/src-tauri/src` 全部不晚于 exe，`anyDesktopSourceNewerThanExe=false`。
- staged 可运行目录（含 runtime / harness-model 资源）：构建打印 `C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-pewbcL\dda-desktop.exe`；该目录位于 `%LOCALAPPDATA%`（受保护路径），本轮未由工具独立复核。
- 说明：未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）；验证依据为 PE 头、SHA-256、内嵌 chunk 与源文件时间戳。

## staged 目录独立复核（verifier recovery 轮次，只读）

- 补上第八次编译遗留的证据缺口：staged 可运行目录位于 `%LOCALAPPDATA%`，本轮用只读脚本独立核验，未重新编译、未修改产品代码。
- `C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-pewbcL`（目录 mtime 2026-11-15T00:50:52.766Z）为最新 staged 目录，与本轮裸 exe 时间一致（00:50:48Z）。
  - staged `dda-desktop.exe`：11,658,240 字节，SHA-256 `c71f84bd20ccae4cd141db27c8432dad7cc77a0091afa03e079ed3f2d4792ea2`，与 `release/dda-desktop.exe` 完全一致。
  - 资源一致性（与工作区逐字节 SHA-256 比对，全部 `match=true`）：`runtime/src/index.mjs` `c7f0ab47…`、`runtime/src/task-context.mjs` `5d38a69d…`、`packages/harness-model/package.json` `b452acfd…`。
- 更早的 staged 目录 `…-zyoXwA`（00:41:23Z）与 `…-CBKpOO`（2026-11-14T14:28:42Z）仍保留，未被删除。
- 结论：第八次编译产出的裸 exe 与 staged 可运行目录同源同哈希，`runtime/` 资源已同步；此前"staged 目录未复核"的限制到此解除。

## 第九次编译（当前最新产物，2026-11-15T02:48:44Z）

> 判断当前产物以本节为准。

- 触发：用户说明有新开发代码，要求重新编译 exe；按既定入口对现有工程做增量编译。
- 命令：在 `desktop/` 执行 `npm run build:windows:full-local`（内部 `npm run build` + `tauri build --target x86_64-pc-windows-msvc`，含 bundle），退出码 0，总耗时约 195s（Rust 增量 2m 56s）。
- 前端重建：`dist/assets/index-iZJiR_-Y.js`（417.61 kB）、`dist/assets/index-COHUHSZN.css`（67.01 kB），与第八次编译的 chunk 名一致（前端源码未再变化），`dist/index.html` 指向该 chunk。
- Rust 侧仍只有原有 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8，为中文代码页输出导致），不影响构建；无文件占用错误，未改名或终止任何既有二进制。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,658,240 字节，文件时间 2026-11-15T02:48:44.711Z
  - PE `MZ`/`PE` 有效，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section
  - SHA-256 `2efad7347f04f04fa8ae2fec82bae378c29251de7d76ce95906ffecf0ac01f3f`（上一版为 `c71f84bd…`，差异来自重新链接）
  - 内嵌前端校验：`embeddedChunks` 命中 `assets/index-iZJiR_-Y.js`
- 新鲜度：整树扫描 `desktop/src`（最新 `styles.css` 2026-11-15T00:43:12Z）、`desktop/src-tauri/src`（最新 `lib.rs` 2026-11-13T02:34:32Z）、`runtime/src`（最新 `plugins/task-runner.mjs` 2026-11-14T13:41:16Z），全部不晚于 exe，`anySourceNewerThanExe=false`。
- staged 可运行目录（含 runtime / harness-model 资源）：构建打印 `C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-BHqxRW\dda-desktop.exe`；该目录位于 `%LOCALAPPDATA%`（受保护路径），本轮未由工具独立复核。
- 安装包：`bundle/nsis/dda_0.1.0_x64-setup.exe` 仍是 2026-10-31T04:02:39Z 的旧产物（6,918,930 字节，SHA-256 `36f5af7a…`），本轮未重新打包。`tauri.conf.json` 的 `bundle.targets` 为空数组，需显式指定 NSIS/MSI 目标才会重建安装包。
- 说明：未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）；验证依据为 PE 头、SHA-256、内嵌 chunk 与源文件时间戳。

## 第十次编译（当前最新产物，2026-11-15T03:30:46Z）

> 判断当前产物以本节为准。

- 触发：用户要求再次编译 exe。
- 命令：在 `desktop/` 执行 `npm run build:windows:full-local`（内部 `npm run build` + `tauri build --target x86_64-pc-windows-msvc`，含 bundle），退出码 0，耗时约 151s。
- **首次执行失败并处理**：第一次运行在链接阶段报 `error: failed to remove file ...\release\dda-desktop.exe` / `拒绝访问。(os error 5)`；用独占打开测试确认为 `EBUSY`，即正在运行的实例锁定了上一版 exe（11,658,240 字节，2026-11-15T02:48:44.711Z）。未终止任何用户进程，按本目录既有 `locked-before-*` 约定把旧二进制改名为 `dda-desktop.locked-before-20261115032729.exe`（保留未删除）后重跑，第二次退出码 0。
- 前端重建：`dist/assets/index-IzHDAZ8N.js`（417.61 kB）、`dist/assets/index-COHUHSZN.css`（67.01 kB）；第九次记录中的 JS chunk 名为 `index-iZJiR_-Y.js`，本次实际产物为 `index-IzHDAZ8N.js`。
- Rust 侧仍只有原有 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建；`Finished `release` profile [optimized] target(s) in 2m 19s`。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,658,240 字节，文件时间 2026-11-15T03:30:46.614Z
  - PE `MZ`/`PE` 有效，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section
  - SHA-256 `b096cd89b7169a5d93251c98414267152354ed52496b9b6c0811ba9bbaefc985`（上一版为 `2efad734…`）
  - 内嵌前端校验：`assets/index-IzHDAZ8N.js` 与 `assets/index-COHUHSZN.css` 均命中（`embeddedJs=true`、`embeddedCss=true`），旧 chunk `assets/index-iZJiR_-Y.js` 已不存在（`staleChunkPresent=false`）
- 新鲜度：整树扫描（跳过 `node_modules`/`target*`/`dist`/`.git`）。`desktop/src` 最新为 `src/main.ts` 2026-11-15T03:12:35.899Z；`desktop/src-tauri/src` 最新为 `lib.rs` 2026-11-13T02:34:32.880Z；`runtime/src` 最新为 `index.mjs` 2026-11-15T03:12:15.918Z。全部不晚于 exe，`anySourceNewerThanExe=false`。
- staged 可运行目录（含 runtime / harness-model 资源）：构建打印 `C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-8pSfra\dda-desktop.exe`；该目录位于 `%LOCALAPPDATA%`（受保护路径），本轮未由工具独立复核。
- 说明：未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）；验证依据为 PE 头、SHA-256、内嵌 chunk 与源文件时间戳。

## 第十一次编译（当前最新产物，2026-11-15T07:42:10Z）

> 判断当前产物以本节为准。

- 触发：用户要求“再编译”，采用增量编译，不执行清理。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时约 261s；Rust 增量 `Finished release profile [optimized] target(s) in 3m 57s`。
- 前端重建：`dist/assets/index-CHkkDso_.js`（419.91 kB）、`dist/assets/index-COHUHSZN.css`（67.01 kB），vite `built in 581ms`（75 modules）。
- Rust 侧仍只有原有 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,660,800 字节（上一版 11,658,240），文件时间 2026-11-15T07:42:10.915Z
  - PE `MZ`/`PE` 有效，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section
  - SHA-256 `27dc22459df3acfbd3c77966a79511d8d3c3bd15d987116ba6454a293b7ca63a`（上一版 `b096cd89…`）
  - 内嵌前端校验：`assets/index-CHkkDso_.js` 命中，且 `dist/index.html` 指向同一 chunk。
- 新鲜度（整树扫描，跳过 `node_modules` / `target*` / `dist` / `.git`）：`desktop/src` 最新为 `src/main.ts` 2026-11-15T07:39:10.762Z；`desktop/src-tauri/src` 最新为 `lib.rs` 2026-11-13T02:34:32.880Z；`runtime/src` 最新为 `context-assembler.mjs` 2026-11-15T07:38:29.904Z。全部不晚于 exe，`anySourceNewerThanExe=false`。
- `--no-bundle` 只产出裸 exe，不携带 `tauri.conf.json` 声明的 runtime / harness-model 资源；需要可直接运行目录时执行 `npm run build:windows:full-local`。
- 说明：本轮未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）；验证依据为 PE 头、SHA-256、内嵌 chunk 与源文件时间戳。

## 只读复核 + staged 重新生成（2026-11-15T08:01Z，未重新编译）

> 本轮未产生新 exe；现有裸 exe 仍是最新，判断当前产物仍以第十一次编译为准。

- 结论：不触发重新编译。裸 exe `desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe` 已包含当前前端与 runtime 源码。
  - PE（`workspace.inspect_binary`）：`MZ`/`PE`，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section，11,660,800 字节。
  - SHA-256 `27dc22459df3acfbd3c77966a79511d8d3c3bd15d987116ba6454a293b7ca63a`，文件时间 2026-11-15T07:42:10.915Z，与第十一次编译记录一致，未出现新的重链接。
  - 内嵌前端：`desktop/dist/index.html` 声明 `assets/index-CHkkDso_.js`，exe 内检索命中（`embeddedChunks` 命中同名 chunk）；`desktop/dist/assets/` 仅保留 `index-CHkkDso_.js`（419,915 B）、`index-CHkkDso_.js.map`、`index-COHUHSZN.css`（67,012 B），无旧 chunk 残留。
- 新鲜度（整树扫描，跳过 `node_modules`/`target*`/`dist`/`.git`）：`desktop/src` 最新 `src/main.ts` 2026-11-15T07:39:10.762Z、`desktop/src-tauri/src` 最新 `lib.rs` 2026-11-13T02:34:32.880Z、`runtime/src` 最新 `context-assembler.mjs` 2026-11-15T07:38:29.904Z；`anySourceNewerThanExe=false`。
- 构建输入复核（全部早于 exe）：`src-tauri/tauri.conf.json` 2026-11-10T06:19Z、`src-tauri/Cargo.toml` 2026-11-09T13:12Z、`src-tauri/build.rs` 2026-11-06T02:57Z、`src-tauri/capabilities/default.json` 2026-09-29T10:14Z、`desktop/index.html` 2026-10-08T01:04Z、`desktop/vite.config.ts` 2026-09-04T02:13Z、`desktop/package.json` 2026-11-11T04:11Z、`desktop/tsconfig.json` 2026-09-01T01:32Z、`.cargo/config.toml` 2026-09-03T12:35Z。
- 重新生成 staged 可运行目录：`node desktop/scripts/stage-desktop-build.mjs --profile=release`，退出码 0，4.6s。
  - `C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-MBxQlK\dda-desktop.exe`，目录 mtime 2026-11-15T08:01:26.569Z。
  - staged exe 与裸 exe 逐字节一致：SHA-256 `27dc22459df3acfbd3c77966a79511d8d3c3bd15d987116ba6454a293b7ca63a`，11,660,800 字节（`exeMatch=true`）。
  - 资源与工作区 SHA-256 比对全部 `match=true`：`runtime/src/index.mjs`、`runtime/src/context-assembler.mjs`、`runtime/src/plugins/task-runner.mjs`、`packages/harness-model/package.json`。
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已更新并指向该目录。
- 说明：本轮未重新编译、未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）、未修改产品代码；验证依据为 PE 头、SHA-256、内嵌 chunk、staged 资源逐字节比对与源文件时间戳。

## 复核收尾（verifier recovery 轮次，只读，未重新编译）

> 本轮未产生新 exe；当前产物判定不变，仍以「第十一次编译」一节为准。

- 本轮独立重跑校验脚本 `node .codex-tmp/exe-artifact-digest.mjs desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe desktop/src/main.ts @desktop/src @runtime/src @desktop/src-tauri/src`，退出码 0，脚本输出：
  - `sizeBytes` 11,660,800；`modified` 2026-11-15T07:42:10.915Z；`sha256` `27dc22459df3acfbd3c77966a79511d8d3c3bd15d987116ba6454a293b7ca63a`（与第十一次编译记录逐位一致，说明 exe 未被重新链接或替换）。
  - `chunkCandidates` 与 `embeddedChunks` 同为 `assets/index-CHkkDso_.js`，即 exe 内嵌的正是当前 `desktop/dist` 前端产物。
  - `anySourceNewerThanExe=false`；三棵源码树最新项分别为 `desktop/src/main.ts` 2026-11-15T07:39:10.762Z、`runtime/src/context-assembler.mjs` 2026-11-15T07:38:29.904Z、`desktop/src-tauri/src/lib.rs` 2026-11-13T02:34:32.880Z。
- 本轮独立重跑 PE 头检查（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x8664`、`architecture=X64`、`bits=64`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=6`、`executable=true`、`sizeBytes=11660800`，与脚本数值互相印证。
- 结论：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe` 为当前最新且有效的 Windows x64 GUI 可执行产物，源码与构建输入均不晚于它，无需重新编译。
- 本轮限制：仍未启动 exe（`WINDOWS_GUI` 子系统、无 `--help`/`--version`，启动会占用产物并弹出窗口），因此"可启动性"未经运行验证；`bundle/nsis/dda_0.1.0_x64-setup.exe` 仍为 2026-10-31 的旧安装包，本轮未重新打包（`bundle.targets` 为空数组，需显式指定 NSIS/MSI 目标）。

## 第十二次编译（当前最新产物，2026-11-15T11:51:55Z）

> 判断当前产物以本节为准。

- 触发：用户要求“重新编译exe”。
- 命令：在 `desktop/` 执行 `node scripts/build-full-local.mjs`（内部 `npm run build` + `tauri build --target x86_64-pc-windows-msvc`，含 bundle），退出码 0，耗时约 142s；Rust 增量 `Finished \`release\` profile [optimized] target(s) in 2m 11s`。
- **首次执行失败并处理**：第一次运行 `npm run build:windows:full-local` 在链接阶段报 `error: failed to remove file ...\release\dda-desktop.exe` / `拒绝访问。(os error 5)`，即上一版 exe（11,660,800 字节，2026-11-15T07:42:10.915Z）被运行中的实例锁定。按本目录既有 `locked-before-*` 约定把旧二进制改名为 `dda-desktop.locked-before-20261115-194842.exe`（保留未删除），未终止任何用户进程；改名成功后重跑，退出码 0。
- 前端重建：`dist/assets/index-BQA8N8X7.js`（418.88 kB）、`dist/assets/index-COHUHSZN.css`（67.01 kB），vite `built in 266ms`（75 modules）。
- Rust 侧仍只有原有 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,660,288 字节，文件时间 2026-11-15T11:51:55.535Z
  - PE `MZ`/`PE` 有效，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section
  - SHA-256 `18682ed46d1eee9aea9d725573f41d223fe80fc78ccaa6e83a4a03c1369f80f3`（上一版 `27dc2245…`）
  - 内嵌前端校验：`desktop/dist/index.html` 声明 `assets/index-BQA8N8X7.js`，exe 内检索命中同名 chunk（`embeddedChunks` 命中）。
- 新鲜度（整树扫描，跳过 `node_modules`/`target*`/`dist`/`.git`）：`desktop/src` 最新 `src/main.ts` 2026-11-15T11:30:45.618Z；`desktop/src-tauri/src` 最新 `lib.rs` 2026-11-13T02:34:32.880Z；`runtime/src` 最新 `context-assembler.mjs` 2026-11-15T07:38:29.904Z。全部不晚于 exe，`anySourceNewerThanExe=false`。
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-vp7DAZ\dda-desktop.exe`，`%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录；目录内容为 `dda-desktop.exe`（11,660,288 字节）、`openviking-server.exe`（528,896 字节）、`packages/`、`runtime/`。
- 安装包：`bundle.targets` 仍为空数组，本轮未重新打包 NSIS/MSI。
- 说明：未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）；验证依据为 PE 头、SHA-256、内嵌 chunk、staged 目录与源文件时间戳。

## 第十三轮：复核第十二次编译产物（只读，未重新编译）

> 本轮未产生新 exe。当前产物仍为「第十二次编译」（2026-11-15T11:51:55Z），本节仅回填独立复核证据。

- 复核对象：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
- 校验脚本：`node .codex-tmp/exe-artifact-digest.mjs <exe> @desktop/src @desktop/src-tauri/src @runtime/src desktop/dist/index.html`（cwd 为仓库根），退出码 0，输出：
  - `sizeBytes` 11,660,288；`modified` 2026-11-15T11:51:55.535Z；`sha256` `18682ed46d1eee9aea9d725573f41d223fe80fc78ccaa6e83a4a03c1369f80f3`（与第十二次编译记录逐位一致，说明 exe 未被重新链接或替换）。
  - `chunkCandidates` 与 `embeddedChunks` 同为 `assets/index-BQA8N8X7.js`，即 exe 内嵌的正是当前 `desktop/dist` 前端产物。
  - `anySourceNewerThanExe=false`；三棵源码树最新项：`desktop/src/main.ts` 2026-11-15T11:30:45.618Z、`desktop/src-tauri/src/lib.rs` 2026-11-13T02:34:32.880Z、`runtime/src/context-assembler.mjs` 2026-11-15T07:38:29.904Z。
- PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x8664`、`architecture=X64`、`bits=64`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=6`、`executable=true`，与脚本数值互相印证。
- 安装包（`release/bundle/nsis/`）：`dda_0.1.0_x64-setup.exe` 6,918,930 字节、`dda_0.1.0_arm64-setup.exe` 6,776,870 字节、`hmCodex_0.1.0_x64-setup.exe` 6,571,401 字节；均为历史产物，本轮未重新打包。
- 结论：当前裸 exe 是有效的 Windows x64 GUI 可执行产物，构建输入（前端与 Rust 源码）均不晚于它，因此无需再次编译。
- 本轮限制：未启动 exe（GUI 子系统，无 `--help`/`--version`，启动会占用产物并弹窗），因此“可启动性”未经运行验证；staged 目录的独立复核见下一节。

## 第十四轮：staged 目录独立复核（只读，未重新编译）

> 本轮未产生新 exe。当前产物仍为「第十二次编译」（2026-11-15T11:51:55Z）；本节只补齐第十三轮遗留的 staged 证据缺口。

- 复核对象：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-vp7DAZ`，目录 mtime 2026-11-15T11:51:59.536Z，与裸 exe 时间 11:51:55.535Z 同源。
  - 目录顶层内容：`dda-desktop.exe`、`openviking-server.exe`、`packages`、`runtime`。
  - staged `dda-desktop.exe`：11,660,288 字节，SHA-256 `18682ed46d1eee9aea9d725573f41d223fe80fc78ccaa6e83a4a03c1369f80f3`，与 `release/dda-desktop.exe` 逐字节一致（`matchBare=true`）。
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 `match=true`：`runtime/src/index.mjs`、`runtime/src/task-context.mjs`、`runtime/src/context-assembler.mjs`、`runtime/package.json`、`packages/harness-model/package.json`。
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 指向该目录（`target=x86_64-pc-windows-msvc`、`profile=release`）。
- 结论：第十二次编译的裸 exe 与 staged 可运行目录同源同哈希，`runtime/` 与 `packages/harness-model` 资源已同步；第十三轮“staged 未独立复核”的限制到此解除。
- 仍未覆盖：未启动 exe（GUI 子系统，无 `--help`/`--version`，启动会占用产物并弹窗），“可启动性”未经运行验证；`bundle.targets` 仍为空数组，NSIS/MSI 安装包未重建。

## 再编译 exe（2026-11-15T14:27:20Z，当前最新产物）

> 判断当前产物以本节为准。

- 触发：用户要求“再编译exe”，沿用既有入口做增量编译，未做清理。
- 命令：在 `desktop/` 执行 `npm run build:windows:full-local`（内部 `npm run build` + `tauri build --target x86_64-pc-windows-msvc`，含 bundle），退出码 0。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,660,800 字节，文件时间 2026-11-15T14:27:20.828Z
  - PE `MZ`/`PE` 有效，Machine `0x8664`（X64），64-bit，Subsystem `WINDOWS_GUI`，`dll=false`，6 个 section（`workspace.inspect_binary`）
  - SHA-256 `260a6f0a0746007229c8bf9e061418eea3a251b200d64af11d393b897e3b438b`，11,660,800 字节（与上述 `inspect_binary` 的 `sizeBytes` 一致）
- 内嵌前端校验：`desktop/dist/index.html`（SHA-256 `4d92f92a…`）当前声明 `assets/index-BzqFi3aA.js`，exe 内检索命中（`embeddedChunk=true`），说明嵌入的是当前前端构建。
- 新鲜度（整树扫描 `desktop/src`、`desktop/src-tauri/src`、`runtime/src`，跳过 `node_modules`/`target*`/`dist`/`.git`）：最新源文件为 `runtime/src/index.mjs` 2026-11-15T13:37:10.897Z，早于 exe，`anySourceNewerThanExe=false`。
- 说明：未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）；验证依据为构建退出码、PE 头、SHA-256、内嵌 chunk 与源文件时间戳。

## 第十五轮：本次编译的 staged 目录独立复核（只读，未重新编译）

> 本轮未产生新 exe。当前产物仍为上一节「再编译 exe」（2026-11-15T14:27:20Z）；本节只补齐该次编译的 staged 证据。

- 复核对象：`%LOCALAPPDATA%\dda\desktop-builds\latest.json` 当前指向的 `build-x86_64-pc-windows-msvc-n4Xhoz`（`target=x86_64-pc-windows-msvc`、`profile=release`）。
  - 顶层内容：`dda-desktop.exe`、`openviking-server.exe`、`packages`、`runtime`。
  - staged `dda-desktop.exe`：11,660,800 字节，mtime 2026-11-15T14:27:20.828Z，SHA-256 `260a6f0a0746007229c8bf9e061418eea3a251b200d64af11d393b897e3b438b`，与 `release/dda-desktop.exe` 逐字节一致（`stagedSha=bareSha`）。
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 `match=true`：`runtime/src/index.mjs`、`runtime/src/task-context.mjs`、`runtime/src/context-assembler.mjs`、`runtime/package.json`、`packages/harness-model/package.json`。
- 安装包：`release/bundle/nsis/` 下仍是历史产物（`dda_0.1.0_x64-setup.exe` 6,918,930 字节、`dda_0.1.0_arm64-setup.exe` 6,776,870 字节、`hmCodex_0.1.0_x64-setup.exe` 6,571,401 字节），本次未重新打包；`bundle.targets` 仍为空数组，需显式指定 NSIS/MSI 目标才会重建。
- 仍未覆盖：未启动 exe（GUI 子系统，无 `--help`/`--version`，启动会占用产物并弹窗），"可启动性"未经运行验证。
- 说明：本轮只做只读核验，未重新编译、未修改产品代码、未删除任何既有的 `locked-before-*` / `before-*` 旧二进制。

## 第十六次编译（当前最新产物，2026-11-16T08:38:07Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。编译前发现当前 exe（09:59 生成，SHA-256 `16b2d70f…`）是外部会话构建的，此后 `desktop/src/main.ts`（13:59:12Z）和 `desktop/src/styles.css`（13:59:14Z）有新改动，需要重新编译纳入。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 5m47s；Rust 增量 `Finished release profile [optimized] target(s) in 4m 43s`。
- 前端重建：`dist/assets/index-DtkTlDVh.js`（436.20 kB）、`dist/assets/index-BmXkmCaj.css`（69.79 kB），vite `built in 5.74s`（76 modules）；上一版 chunk 为 `index-CFK-MUbX.js`。
- Rust 侧仍只有原有 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建。无文件占用错误（编译前确认无 dda-desktop / dda_desktop 进程运行）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,676,160 字节，文件时间 2026-11-16T08:38:07Z（16:38:07 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `cc4e16731d6f875a7e5647da1d78dd3b7bdd06dcd38145b7c76570f8480d718d`
  - 内嵌前端校验：exe 内可检索到 `index-DtkTlDVh.js`，旧 chunk `index-CFK-MUbX.js` 已消失
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-RWIL97\dda-desktop.exe`
  - staged exe SHA-256 `cc4e1673…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/context-assembler.mjs`、`runtime/src/index.mjs`、`runtime/src/kernel/approval-session.mjs`、`runtime/src/model-usage.mjs`、`runtime/src/execution-state-store.mjs`、`runtime/src/experience-extractor.mjs`、`runtime/src/experience-placement.mjs`、`runtime/src/journal-context-port.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- `--no-bundle` 只产出裸 exe，不携带 `tauri.conf.json` 声明的 runtime / harness-model 资源；需要可直接运行目录时用暂存版。
- 说明：未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）；验证依据为 PE 头、SHA-256、内嵌 chunk 检索与 staged 资源逐字节比对。

## 第十七次编译（当前最新产物，2026-11-16T13:15:09Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。编译前发现 `dda_desktop` 进程（PID 5068，19:31 启动）正锁定旧 exe（独占打开测试报"正由另一进程使用"）；且有大批源码改动（20:30–21:04），包括 Rust 源码 `desktop/src-tauri/src/lib.rs`（20:58）与 `task_worktree.rs`（20:30）。
- 文件占用处理：按本目录既有 `locked-before-*` 约定，把旧 exe（16:38 版，SHA-256 `cc4e1673…`）改名为 `dda-desktop.locked-before-20261116-211010.exe` 保留，**未结束任何用户进程**；腾空路径后一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 5m07s；Rust 增量 `Finished release profile [optimized] target(s) in 4m 24s`。
- 前端重建：`dist/assets/index-DLKp2qG6.js`（441.49 kB）、`dist/assets/index-BmXkmCaj.css`（69.79 kB），vite `built in 3.58s`（78 modules）；上一版 chunk 为 `index-Dhet-dnJ.js`（20:18 的外部构建产物）。
- Rust 侧确实重新编译（警告行号从 `lib.rs:895` 变为 `lib.rs:977`，说明 `lib.rs` 改动已进包）；仍只有原有 2 条警告（`runtime_process_is_active` dead_code、链接器 stdout 非 UTF-8），不影响构建。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,728,384 字节（上一版 11,676,160，+52,224 B），文件时间 2026-11-16T13:15:09Z（21:15:09 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `f4b85ae30c962e316082cb282266373823dc1bde18df9a9ebfbb283c1eb55dbc`
  - 内嵌前端校验：exe 内可检索到 `index-DLKp2qG6.js`，旧 chunk `index-Dhet-dnJ.js` 已消失
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-BcAudq\dda-desktop.exe`
  - staged exe SHA-256 `f4b85ae3…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`runtime/src/agent-turns.mjs`、`runtime/src/heartbeat-worker.mjs`、`runtime/src/process-heartbeat.mjs`、`runtime/src/role-session-manager.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）。

## 第十八次编译（当前最新产物，2026-11-16T13:29:50Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。21:15 后 `desktop/src/main.ts`（21:18）、2 个测试文件及 `runtime/src` 3 个文件改动。
- 占用检查：`dda_desktop` 进程（PID 5068）仍在运行，但独占打开测试 OK（未锁定当前 exe），无需改名备份；一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 4m30s；Rust 增量 `Finished release profile [optimized] target(s) in 3m 58s`。
- 前端重建：`dist/assets/index-0l9sVSXV.js`（443.61 kB）、`dist/assets/index-BmXkmCaj.css`（69.79 kB），vite `built in 2.97s`（78 modules）；上一版 chunk 为 `index-DLKp2qG6.js`。
- Rust 侧仍只有原有 2 条警告（`runtime_process_is_active` dead_code 在 `lib.rs:977`、链接器 stdout 非 UTF-8），不影响构建；`lib.rs` 未再改动（警告行号未变）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,730,944 字节（上一版 11,728,384，+2,560 B），文件时间 2026-11-16T13:29:50Z（21:29:50 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `f28cea79de0a175e9b2073ea5500812d99d6c8937803b4a9d46be369adb92c26`
  - 内嵌前端校验：exe 内可检索到 `index-0l9sVSXV.js`，旧 chunk `index-DLKp2qG6.js` 已消失
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-DpIkPa\dda-desktop.exe`
  - staged exe SHA-256 `f28cea79…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/access-mode-instructions.mjs`、`runtime/src/agent-turns.mjs`、`runtime/src/plugins/task-runner.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第十九次编译（当前最新产物，2026-11-16T14:24:12Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。21:29 后有 32 个源码文件改动（21:59–22:17），含 Rust 源码 `desktop/src-tauri/src/lib.rs`（22:06）与 `notifications.rs`（22:05），以及 `desktop/src/main.ts`（22:17）、styles.css、多个 domain 模块与 17 个 runtime 文件。
- 文件占用处理：`dda_desktop` 进程（PID 19612，21:31 启动）锁定旧 exe（独占打开测试确认）。按既有 `locked-before-*` 约定改名为 `dda-desktop.locked-before-20261116-221934.exe` 保留，**未结束任何用户进程**；腾空路径后一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 4m37s；Rust 增量 `Finished release profile [optimized] target(s) in 3m 57s`。
- 前端重建：`dist/assets/index-BXPBzshj.js`（452.53 kB）、`dist/assets/index-DlQnljeZ.css`（70.40 kB），vite `built in 2.22s`（79 modules）；上一版 chunk 为 `index-0l9sVSXV.js`。
- Rust 侧确实重新编译（警告行号从 `lib.rs:977` 变为 `lib.rs:978`，且新增 `notifications.rs`）；仍只有原有 2 条警告，不影响构建。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,622,400 字节（上一版 11,730,944，-108,544 B），文件时间 2026-11-16T14:24:12Z（22:24:12 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `089640e356689c14e6651633404bd3586baa826540e2a2aa8d35bbe72226c83f`
  - 内嵌前端校验：exe 内可检索到 `index-BXPBzshj.js`，旧 chunk `index-0l9sVSXV.js` 已消失
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-MxgewW\dda-desktop.exe`
  - staged exe SHA-256 `089640e3…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`runtime/src/task-run-coordinator.mjs`、`runtime/src/tool-registry.mjs`、`runtime/src/kernel/clarification-session.mjs`、`runtime/src/playwright-host.mjs`、`runtime/src/thread-store.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟（`WINDOWS_GUI` 子系统，无 `--help`/`--version`）。

## 第二十次编译（当前最新产物，2026-11-17T02:29:25Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。22:24 后有 27 个源码文件改动（09:24–10:17），含 `desktop/src/main.ts`（10:17）、`desktop/src-tauri/src/lib.rs`（10:16）、多个 UI / domain 模块与 14 个 runtime 文件。
- 占用检查：无 dda-desktop / dda_desktop 进程运行，独占打开测试 OK，无需改名备份；一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 5m22s；Rust 增量 `Finished release profile [optimized] target(s) in 4m 13s`。
- 前端重建：`dist/assets/index-krdzGeKU.js`（465.95 kB）、`dist/assets/index-BGWphg1L.css`（72.31 kB），vite `built in 4.78s`（80 modules）；上一版 chunk 为 `index-BXPBzshj.js`；CSS 文件名也从 `index-DlQnljeZ.css` 变为 `index-BGWphg1L.css`。
- Rust 侧确实重新编译（`lib.rs` 10:16 改动）；仍只有原有 2 条警告，不影响构建。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,902,464 字节（上一版 11,622,400，+280,064 B），文件时间 2026-11-17T02:29:25Z（10:29:25 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `c24febdae1125ee7b65851e6c794b37c455705888b2bbdf8441dbd9d92378e6f`
  - 内嵌前端校验：exe 内可检索到 `index-krdzGeKU.js`，旧 chunk `index-BXPBzshj.js` 已消失
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-WC1Jfg\dda-desktop.exe`
  - staged exe SHA-256 `c24febda…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`runtime/src/kernel/approval-session.mjs`、`runtime/src/memory-journal.mjs`、`runtime/src/context-assembler.mjs`、`runtime/src/harness-event-store.mjs`、`runtime/src/thread-store.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十一次编译（当前最新产物，2026-11-17T07:49:36Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。10:29 后有 30 个源码文件改动（11:18–15:42），含 `desktop/src/main.ts`（15:42）、`desktop/src-tauri/src/lib.rs`（15:41）、新增 `runtime/src/decision/` 三文件与 `uncertain-step-continuation.mjs` 等 18 个 runtime 文件。
- 占用检查：无 dda-desktop / dda_desktop 进程运行，独占打开测试 OK，无需改名备份；一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 5m55s；Rust 增量 `Finished release profile [optimized] target(s) in 4m 47s`。
- 前端重建：`dist/assets/index-oh7Yskeg.js`（465.90 kB）、`dist/assets/index-Bjo6shPx.css`（72.55 kB），vite `built in 4.57s`（80 modules）；上一版 chunk 为 `index-krdzGeKU.js`，CSS 由 `index-BGWphg1L.css` 变为 `index-Bjo6shPx.css`。
- Rust 侧确实重新编译（`lib.rs` 15:41 改动）；仍只有原有 2 条警告，不影响构建。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,903,488 字节（上一版 11,902,464，+1,024 B），文件时间 2026-11-17T07:49:36Z（15:49:36 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `f5a0503b72828779f0c4f9fbd6ba261454f6f7ca809b8f095bf1bef45b2fb110`
  - 内嵌前端校验：exe 内可检索到 `index-oh7Yskeg.js`，旧 chunk `index-krdzGeKU.js` 已消失
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-Icge8d\dda-desktop.exe`
  - staged exe SHA-256 `f5a0503b…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`runtime/src/kernel/approval-session.mjs`、`runtime/src/decision/engine.mjs`、`runtime/src/uncertain-step-continuation.mjs`、`runtime/src/rule-router.mjs`、`runtime/src/role-session-manager.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十二次编译（当前最新产物，2026-11-17T14:03:04Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。15:49 后有 28 个源码文件改动（17:11–21:50），含 `desktop/src/main.ts`（21:18）、`desktop/src-tauri/src/lib.rs`（21:50）、新增 `runtime/src/decision/process-admission.mjs`、`runtime/src/model-context-limits.mjs/.d.mts`、`safety-executor.mjs`、`task-recovery-controller.mjs` 等 21 个 runtime 文件。
- 文件占用处理：`dda_desktop` 进程（PID 30020，19:51 启动）锁定旧 exe（独占打开测试确认）；按既有 `locked-before-*` 约定改名为 `dda-desktop.locked-before-20261117-215800.exe` 保留，**未结束任何用户进程**；腾空路径后一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 5m05s；Rust 增量 `Finished release profile [optimized] target(s) in 4m 00s`。
- 前端重建：`dist/assets/index-Bz5Z96I5.js`（470.91 kB）、`dist/assets/index-DJ_-lfQd.css`（73.12 kB），vite `built in 4.46s`（82 modules）；上一版 chunk 为 `index-oh7Yskeg.js`，CSS 由 `index-Bjo6shPx.css` 变为 `index-DJ_-lfQd.css`。另有 vite 插件耗时提示（82% 时间在插件钩子，含 `vite:prepare-out-dir` 2.1s），信息性警告，不影响产物。
- Rust 侧确实重新编译（警告行号从 `lib.rs:978` 跳到 `lib.rs:1024`，说明 lib.rs 有较大改动）；仍只有原有 2 条警告，不影响构建。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,948,032 字节（上一版 11,903,488，+44,544 B），文件时间 2026-11-17T14:03:04Z（22:03:04 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `2266f5d8d83f0fc4122e8a39258a59356395e9ead0722a2f59cae53849ad3380`
  - 内嵌前端校验：exe 内可检索到 `index-Bz5Z96I5.js`，旧 chunk `index-oh7Yskeg.js` 已消失
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-05EYa8\dda-desktop.exe`
  - staged exe SHA-256 `2266f5d8…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`runtime/src/kernel/kernel-tools.mjs`、`runtime/src/decision/process-admission.mjs`、`runtime/src/model-context-limits.mjs`、`runtime/src/safety-executor.mjs`、`runtime/src/task-recovery-controller.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十三次编译（当前最新产物，2026-11-18T03:52:37Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。编译前发现当前 exe 为 11-18 09:10 生成的外部构建（SHA-256 `785e04ab…`、chunk `index-CIqDJdQ8.js`）。时间线：`desktop/src/main.ts`（09:06）已被 09:10 那版收录，Rust 源码未再改动；真正的新改动是 11:30 的 5 个 `runtime/src` 文件（`controlled-tools.mjs`、`index.mjs`、`playwright-host.mjs`、`runtime-safety-monitor.mjs`、`safety-executor.mjs`）与 11-17 22:20 的 `harness-event-store.mjs`，均属 bundle resources。
- 占用检查：`dda-desktop` 进程（PID 12828，09:13 启动，**连字符命名**）在运行，但独占打开测试 OK（未锁 exe），无需改名备份；一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 6m31s；Rust 增量 `Finished release profile [optimized] target(s) in 5m 35s`。
- 前端重建：`dist/assets/index-CIqDJdQ8.js`（471.35 kB）、`dist/assets/index-DJ_-lfQd.css`（73.12 kB），vite `built in 3.88s`（82 modules）；chunk 名与上一版一致（前端源码未再变化）。vite 插件耗时提示为信息性警告，不影响产物。
- Rust 侧本轮重新编译了较多 crate（`vswhom-sys`、`embed-resource`、`tauri-build`、`tauri` 等，疑为构建缓存失效），`lib.rs` 警告仍停在 1024 行（源码未改）；仍只有原有 2 条警告。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,951,616 字节（与上一版 09:10 的 11,951,616 相同），文件时间 2026-11-18T03:52:37Z（11:52:37 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `c9e91a0638491a8ab9ebc85ee161433d6e25c7af70dadd8202953e51aab5c32c`（上一版 `785e04ab…`，差异来自重新链接）
  - 内嵌前端校验：exe 内可检索到 `index-CIqDJdQ8.js`
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-Y3enwk\dda-desktop.exe`
  - staged exe SHA-256 `c9e91a06…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/controlled-tools.mjs`、`runtime/src/index.mjs`、`runtime/src/playwright-host.mjs`、`runtime/src/runtime-safety-monitor.mjs`、`runtime/src/safety-executor.mjs`、`runtime/src/harness-event-store.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 11:30 那批 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十四次编译（2026-11-18 后续构建，dda 运行内完成）

- 触发：用户要求“执行一次本地 Windows 构建并验证产物”。
- 命令：在 `desktop/` 执行 `npm run build:windows:full-local:fast`，退出码 0（fast 变体；本轮未使用 `build:exe`）。
- **裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,951,616 字节（与第二十三次记录数值相同，属重新链接后的同尺寸产物）
  - PE 校验：`MZ` 有效、PE 签名存在，Machine `0x8664`（X64），64 位，Subsystem `WINDOWS_GUI`，6 个 section，非 DLL
  - 同目录保留旧备份 `dda-desktop.locked-before-20261117-215800.exe`（11,903,488 字节）
- 同一 release 目录内已存在的安装包：
  - `bundle/msi/dda_0.1.0_x64_en-US.msi` 12,476,171 字节；`dda_0.1.0_arm64_en-US.msi` 12,270,780 字节；旧名 `hmCodex_0.1.0_x64_en-US.msi` 11,981,832 字节
  - `bundle/nsis/dda_0.1.0_x64-setup.exe` 6,918,930 字节；`dda_0.1.0_arm64-setup.exe` 6,776,870 字节；旧名 `hmCodex_0.1.0_x64-setup.exe` 6,571,401 字节
- 本轮未观察到的项：产物 SHA-256、staged 目录路径与资源比对结果、GUI 冒烟启动。二进制检查工具只返回头部元数据，因此本节不登记新摘要。

## 第二十五次：产物摘要回填与新鲜度复核（只读，2026-11-18T10:40:53Z 产物）

> 本轮未重新编译；本节补上第二十四次编译明确缺失的产物摘要，判断当前产物以本节数据为准。

- 复核对象：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`（与本任务已记录的成功构建 `npm run build:windows:full-local`（exit=0）时间一致）。
  - 大小 11,951,104 字节，文件时间 2026-11-18T10:40:53.733Z（18:40:53 +08:00）。注意：第二十四次记录写作 11,951,616 字节且未登记摘要，与当前文件不一致，说明此后又发生了一次重新链接。
  - SHA-256 `07027a6d519c7a7eb40fca25e25bc6be7e1fcf9ebeeb330f3ef1362223f207c4`。
- PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x8664`、`architecture=X64`、`bits=64`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=6`、`executable=true`、`sizeBytes=11951104`，与脚本侧数值互相印证。
- 内嵌前端校验：`desktop/dist/index.html` 当前声明 `assets/index-D5UVLL9s.js`，exe 内检索命中（`embeddedChunk=true`）；旧 chunk `index-CIqDJdQ8.js`、`index-Bz5Z96I5.js`、`index-oh7Yskeg.js`、`index-krdzGeKU.js` 全部不存在（`staleChunks=[]`）。
- 新鲜度（整树扫描，跳过 `node_modules`/`target*`/`dist`/`.git`/`bundle`）：`desktop/src` 最新 `src/main.ts` 2026-11-18T10:23:38.820Z、`desktop/src-tauri/src` 最新 `lib.rs` 2026-11-17T13:50:43.387Z、`runtime/src` 最新 `index.mjs` 2026-11-18T10:32:23.998Z；全部不晚于 exe，`anySourceNewerThanExe=false`。
- 安装包：`release/bundle/nsis/` 与 `release/bundle/msi/` 内仍是历史产物（`dda_0.1.0_x64-setup.exe` 6,918,930 字节、`dda_0.1.0_arm64-setup.exe` 6,776,870 字节、`hmCodex_0.1.0_x64-setup.exe` 6,571,401 字节；`dda_0.1.0_x64_en-US.msi` 12,476,171 字节、`dda_0.1.0_arm64_en-US.msi` 12,270,780 字节、`hmCodex_0.1.0_x64_en-US.msi` 11,981,832 字节），未重新打包（`bundle.targets` 仍为空数组）。
- 仍未覆盖：未启动 exe 做 GUI 冒烟（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口）；staged 可运行目录位于 `%LOCALAPPDATA%\dda\desktop-builds\`（受保护路径），本轮未独立复核其路径与资源比对。

## 第二十六次编译（当前最新产物，2026-11-18T11:07:17Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译 exe"。编译前取证发现 exe 已过期：`desktop/dist/index.html` 已指向 `assets/index-DtYKXeND.js`，而旧 exe（`07027a6d…`，11,951,104 字节，2026-11-18T10:40:53.733Z）内嵌的仍是 `index-D5UVLL9s.js`（`embedded=false`）；同时 `desktop/src/main.ts` 2026-11-18T11:02:42.387Z、`desktop/src/domain/approval-review.ts` 2026-11-18T11:00:30.208Z 晚于旧 exe。
- 占用检查：对旧 exe 做读写打开成功（`lockFree=true`），无需 `locked-before-*` 改名备份，未终止任何进程。
- 命令：在 `desktop/` 执行 `npm run build:windows:full-local`（内部 `npm run build` + `tauri build --target x86_64-pc-windows-msvc`，含 bundle），退出码 0，耗时约 244s；Rust 增量 `Finished \`release\` profile [optimized] target(s) in 3m 38s`。
- 前端重建：`dist/assets/index-CzaMEmI2.js`（474.64 kB）、`dist/assets/index-DJ_-lfQd.css`（73.12 kB），vite `built in 515ms`（82 modules）；`dist/assets/` 仅保留这三个文件（JS + JS map + CSS），无旧 chunk 残留。
- Rust 侧仍只有原有 2 条警告（`runtime_process_is_active` dead_code 位于 `lib.rs:1024`、链接器 stdout 非 UTF-8），不影响构建。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,951,616 字节，文件时间 2026-11-18T11:07:17.526Z（19:07:17 +08:00）
  - PE（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x8664`、`architecture=X64`、`bits=64`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=6`、`executable=true`
  - SHA-256 `6947ad5c83fb8342cbebe646701e10f4749707055c1d47a8f72fcb0582e0263b`（上一版 `07027a6d…`）
  - 内嵌前端校验：`assets/index-CzaMEmI2.js` 与 `assets/index-DJ_-lfQd.css` 均命中（`embeddedJs=true`、`embeddedCss=true`）；旧 chunk `index-D5UVLL9s.js`、`index-DtYKXeND.js`、`index-CIqDJdQ8.js` 均不存在（`staleEmbedded=[]`）。
- 新鲜度（整树扫描，跳过 `node_modules`）：`desktop/src`、`desktop/src-tauri/src`、`runtime/src` 三棵树无任何晚于 exe 的文件（`sourceNewerThanExe=[]`）；最晚源码为 `desktop/src/main.ts` 2026-11-18T11:02:42.387Z。
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\\Users\\User\\AppData\\Local\\dda\\desktop-builds\\build-x86_64-pc-windows-msvc-6wWJdA\\dda-desktop.exe`
  - 顶层内容：`dda-desktop.exe`、`openviking-server.exe`、`packages`、`runtime`
  - staged exe 11,951,616 字节，SHA-256 `6947ad5c…`，与裸 exe 逐字节一致（`matchBare=true`）
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 `match=true`：`runtime/src/index.mjs`、`runtime/src/context-assembler.mjs`、`runtime/package.json`、`packages/harness-model/package.json`
  - `%LOCALAPPDATA%\\dda\\desktop-builds\\latest.json` 已指向该目录（`target=x86_64-pc-windows-msvc`、`profile=release`）
- 安装包：`bundle.targets` 仍为空数组，本轮未重新打包；`release/bundle/nsis/` 与 `release/bundle/msi/` 内仍是历史产物（`dda_0.1.0_x64-setup.exe` 6,918,930 字节等）。
- 说明：未启动 exe（`WINDOWS_GUI` 子系统，无 `--help`/`--version`，启动会占用产物并弹出窗口），因此"可启动性"未经运行验证；验证依据为 PE 头、SHA-256、内嵌 chunk/CSS、staged 逐字节比对与源文件时间戳。

## 第二十四次编译（当前最新产物，2026-11-19T03:57:34Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。编译前 exe 为 11-19 09:15 的外部构建（SHA-256 `bf037fd9…`、chunk `index-C8f3FV9f.js`，10:38 的前端产物未进 exe）。源码时间线：`desktop/src/main.ts`（11:16）晚于 exe 与 dist，前端需重建；`desktop/src-tauri/src/lib.rs`（09:15:39）与 exe（09:15:21）几乎同时，Rust 也重编；runtime 有 11:20–11:33 的大批新改动（bundle resources）。共 23 个文件改动。
- 占用检查：`dda-desktop` 进程（PID 24600，11:02 启动）在运行，独占打开测试 OK（未锁 exe），无需改名备份；一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 8m42s；Rust 增量 `Finished release profile [optimized] target(s) in 7m 30s`。
- 前端重建：`dist/assets/index-C6pHg4SH.js`（478.50 kB）、`dist/assets/index-DJ_-lfQd.css`（73.12 kB），vite `built in 4.76s`（82 modules）；上一版 chunk 为 `index-C8f3FV9f.js`。vite 插件耗时提示为信息性警告。
- Rust 侧本轮重新编译了较多 crate（`vswhom-sys`、`embed-resource`、`tauri-build`、`tauri` 等，缓存仍失效），`lib.rs` 警告仍停在 1024 行；仍只有原有 2 条警告。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,957,760 字节（上一版 11,951,616，+6,144 B），文件时间 2026-11-19T03:57:34Z（11:57:34 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `5ed803d34112e5d15b506f5b0cfe8dd81bf9511e646ea884a0f9ce5ea9768036`
  - 内嵌前端校验：exe 内可检索到 `index-C6pHg4SH.js`，旧 chunk `index-C8f3FV9f.js` 已消失
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-fvBAzN\dda-desktop.exe`
  - staged exe SHA-256 `5ed803d3…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`runtime/src/controlled-tools.mjs`、`runtime/src/decision/build-test-verification.mjs`、`runtime/src/safety-policy.mjs`、`runtime/src/kernel/approval-session.mjs`、`runtime/src/rule-router.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 11:20 那批 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十五次编译（当前最新产物，2026-11-20T07:23:27Z）

> 判断当前产物以本节为准。

- 触发：用户要求"再编译exe"。编译前 exe 为 11-20 14:14 的外部构建，前端 chunk `index-8zo4-Rds.js`（14:08，已进 exe）。源码时间线：`desktop/src`（最新 `main.ts` 10:56）与 Rust 源码（`lib.rs` 10:45）均早于 14:14 exe；真正的新改动是 14:46 的 `runtime/src/index.mjs`（bundle resources）。`lib.rs` 警告行号从 1024 变 1028，说明 Rust 源码有实质变化被本次重编纳入。
- 占用检查：`dda-desktop` 进程（PID 20388，14:22 启动）在运行，独占打开测试 OK（未锁 exe），无需改名备份；一次编译通过。
- 命令：在 `desktop/` 执行 `npm run build:exe`（VsDevCmd `-arch=x64` → `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，耗时 8m11s；Rust 增量 `Finished release profile [optimized] target(s) in 7m 22s`。
- 前端重建：`dist/assets/index-8zo4-Rds.js`（477.35 kB）、`dist/assets/index-DJ_-lfQd.css`（73.12 kB），vite `built in 3.65s`（83 modules）；chunk 名与 14:14 版一致（前端源码未再变化）。vite 插件耗时提示为信息性警告。
- Rust 侧本轮重新编译了较多 crate（`vswhom-sys`、`embed-resource`、`tauri-build`、`tauri` 等，缓存仍失效），`lib.rs` 警告行号 1024→1028；仍只有原有 2 条警告。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 11,965,440 字节（上一版 11,951,616，+13,824 B），文件时间 2026-11-20T07:23:27Z（15:23:27 +08:00）
  - PE Machine `0x8664`（X64），ProductName `dda`，FileVersion `0.1.0`
  - SHA-256 `91e004c1b6e966050987c9ddcb85b058da16c3bd0c2f61413312e8d9e44c4a45`
  - 内嵌前端校验：exe 内可检索到 `index-8zo4-Rds.js`
- staged 可运行目录（含 runtime / harness-model 资源）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-KCefO2\dda-desktop.exe`
  - staged exe SHA-256 `91e004c1…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`runtime/src/decision/plan-tier.mjs`、`runtime/src/decision/pptx-metadata.mjs`、`runtime/src/kernel/resident-kernel.mjs`、`runtime/src/deliverable-verifier.mjs`、`runtime/src/memory-verifier.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 14:46 的 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十六次编译（2026-11-23 19:14，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 9m55s（Vite 7.50s；Rust `Finished release profile` 8m33s）。编译前无 dda 进程占用、独占打开测试 OK，一次通过；CLI x64 绑定在位。
- 编译前 exe 为 11-20 15:23 版（SHA `91e004c1…`）。期间 `desktop/src/main.ts`、`styles.css`、`domain/models.ts`、`src-tauri/src/lib.rs` 均为 11-20 16:27 修改（晚于旧 exe），Rust 侧 `lib.rs:1028` 警告行号未变但确实重编；前端 chunk 名仍为 `index-8zo4-Rds.js`、CSS `index-DJ_-lfQd.css`（内容哈希未变，说明这些源码改动未改变最终 bundle 内容）。83 个模块；Rust 仍只有原有 2 条警告（dead_code、链接器 stdout 非 UTF-8）。
- 新增插件耗时提示（信息性）：`vite:prepare-out-dir renderStart` 3.8s、`vite:css-post renderChunk` 1.7s。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,965,952 字节，生成时间 2026-11-23 19:14:54
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6B04202C`
  - SHA-256 `59ef246234933553e30e85960eaa3ae9539f8f064ff9173654be982e17675bab`
  - 内嵌 chunk `index-8zo4-Rds.js` 与 CSS `index-DJ_-lfQd.css` 均校验命中
- 期间共 37 个源文件变动，其中 33 个在 `runtime/src/`（含 11-23 当天 `index.mjs` 09:09、`repair-retest.mjs` 16:47，以及 decision/、repair-* 系列），属 bundle resources、不进裸 exe，故另行暂存：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-WOqH82\dda-desktop.exe`
  - staged exe SHA-256 `59ef2462…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`agent-turns.mjs`、`context-compaction.mjs`、`repair-retest.mjs`、`decision/bounded-judgments.mjs`、`kernel/approval-session.mjs`、`plugins/workspace-readonly.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 11-23 的 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十七次编译（2026-11-23 21:01，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 5m40s（Vite 3.62s；Rust `Finished release profile` 4m48s）。编译前无 dda 进程占用、独占打开测试 OK，一次通过；CLI x64 绑定在位。
- 编译前 exe 为同日 19:14 版（SHA `59ef2462…`）。`desktop/src` 与 Rust 源码最新仍为 11-20 16:27（已被早前 exe 收录），前端 chunk 名保持 `index-8zo4-Rds.js`、CSS `index-DJ_-lfQd.css`（内容哈希未变）；`lib.rs:1028` 警告行号未变。83 个模块；Rust 重编了 `vswhom-sys`、`embed-resource`、`tauri-build`、`tauri` 等一批 crate（缓存持续失效），仍只有原有 2 条警告（dead_code、链接器 stdout 非 UTF-8）。
- `desktop/package.json` 于 20:36 新增脚本 `build:windows:stage-only`（`build-full-local.mjs --stage-only`），不影响本次编译产物。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,965,952 字节（与上版相同），生成时间 2026-11-23 21:01:08
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6B043914`
  - SHA-256 `aebc74a263b64cbc65145314f4de9494b8e18d7290b13c9f46f5ec9e1ec10e64`（哈希变化为重新链接所致）
  - 内嵌 chunk `index-8zo4-Rds.js` 与 CSS `index-DJ_-lfQd.css` 均校验命中
- 真正的新改动是 20:36–20:44 的 3 个 `runtime/src` 文件（`index.mjs`、`controlled-tools.mjs`、`restricted-windows-executor.mjs`），属 bundle resources、不进裸 exe，故另行暂存：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-pV1t2b\dda-desktop.exe`
  - staged exe SHA-256 `aebc74a2…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`controlled-tools.mjs`、`restricted-windows-executor.mjs`、`agent-turns.mjs`、`kernel/approval-session.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 20:36–20:44 的 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十八次编译（2026-11-24 15:23，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 5m58s（Vite 4.67s；Rust `Finished release profile` 5m08s）。编译前有 `dda-desktop` 进程（PID 18928，12:38 启动）但独占打开测试 OK、exe 未锁，无需改名备份，一次通过；CLI x64 绑定在位。
- 编译前 exe 为当日 12:36 外部构建（SHA `be9249af…`），dist 有 14:40 的新前端产物未进 exe。前端 `main.ts`、`styles.css`（14:40）及 `tool-command.ts`（14:29）、`ui/live-timeline.ts`/`keyed-list.ts`（14:32）改动均被本次收录：chunk 由 `index-8zo4-Rds.js` 变为 `index-CX9SytvF.js`（483.40 kB），CSS 由 `index-DJ_-lfQd.css` 变为 `index-Dr_aH7n7.css`（77.34 kB），83 个模块；exe 内新 chunk/CSS 校验命中、旧 chunk 已消失。Rust `lib.rs` 未改（11-20），仍重编 `tauri` 等一批 crate（缓存持续失效），警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,972,096 字节，生成时间 2026-11-24 15:23:30
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6B053B71`
  - SHA-256 `ff7306c3ceb2561a86853040a6beccf322c274b869171fe33a759484525c84c2`
- 期间 9 个 `runtime/src` 文件改动（`index.mjs` 13:07、`decision/workspace-context.mjs` 11:08、`decision/build-test-verification.mjs`、`decision-evaluation.mjs`、`model-config.mjs`、`task-run-coordinator.mjs`、`rule-router.mjs`、`plugins/task-runner.mjs` 等），属 bundle resources、不进裸 exe，已暂存：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-XJT2y6\dda-desktop.exe`
  - staged exe SHA-256 `ff7306c3…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`decision/workspace-context.mjs`、`decision/build-test-verification.mjs`、`decision-evaluation.mjs`、`model-config.mjs`、`task-run-coordinator.mjs`、`rule-router.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 11-24 的 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第二十九次编译（2026-11-25 10:14，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 6m17s（Vite 4.74s；Rust `Finished release profile` 5m22s）。编译前无 dda 进程占用、独占打开测试 OK，一次通过；CLI x64 绑定在位。
- 编译前 exe 为 11-24 17:58 外部构建（SHA `06c14e6f…`），dist 为 17:53。`main.ts`（11-24 18:19）、`domain/task-requirements.ts`（18:18）晚于旧 exe/dist，被本次收录：chunk 由 `index-CX9SytvF.js` 变为 `index-De3B8irD.js`（484.17 kB），模块数 83→84，CSS 保持 `index-Dr_aH7n7.css`（77.34 kB）；exe 内新 chunk/CSS 校验命中、旧 chunk 消失。Rust `lib.rs` 未改（11-20），仍重编 `tauri` 等一批 crate（缓存持续失效），警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,973,120 字节，生成时间 2026-11-25 10:14:12
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6B064474`
  - SHA-256 `37c7ddeadbf5cec9b5245208e5f5a12d77e49d1f9dfd19f1d22cdfa16c3cdf96`
- 期间 14 个 `runtime/src` 文件改动（`index.mjs` 11-25 09:21、`task-requirements.mjs` 18:14、`verdict-policy.mjs` 18:15、`promote-align-aggregate.mjs` 18:17、`deliverable-verifier.mjs`、`kernel/approval-session.mjs`、`task-recovery-controller.mjs` 等），属 bundle resources、不进裸 exe，已暂存：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-KVT0a0\dda-desktop.exe`
  - staged exe SHA-256 `37c7ddea…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`task-requirements.mjs`、`verdict-policy.mjs`、`promote-align-aggregate.mjs`、`deliverable-verifier.mjs`、`kernel/approval-session.mjs`、`task-recovery-controller.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 11-24/11-25 的 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第三十次编译（2026-11-25 14:05，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m39s（Vite 3.26s；Rust `Finished release profile` 3m48s）。编译前有 `dda-desktop` 进程（PID 13324，10:17 启动）但独占打开测试 OK、exe 未锁，无需改名备份，一次通过；CLI x64 绑定在位。
- 编译前 exe/裸 exe 均为当日 10:14 版（SHA `37c7ddea…`），dist 已换成 12:24 的 `index-DuHuxtvS.js`。唯一源码改动 `main.ts`（11:46）晚于旧 exe，被本次收录：chunk 由 `index-De3B8irD.js` 变为 `index-DuHuxtvS.js`（484.66 kB），84 个模块，CSS 保持 `index-Dr_aH7n7.css`（77.34 kB）；exe 内新 chunk/CSS 校验命中、旧 chunk 消失。Rust `lib.rs` 未改（11-20），本轮仅增量编译 `dda-desktop` 主 crate（依赖缓存命中），警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,973,632 字节，生成时间 2026-11-25 14:05:30
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6B067AAA`
  - SHA-256 `d317caa6992dad5207302ff4966598fa11da418caed29fe54926638fdf4495a9`
- 本轮无新的 `runtime/src` 改动（最新 `index.mjs` 09:21 已在 10:14 版暂存过），仍重新暂存以确保 staged 目录使用本次新 exe：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-cqJKtm\dda-desktop.exe`
  - staged exe SHA-256 `d317caa6…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`task-requirements.mjs`、`verdict-policy.mjs`、`kernel/approval-session.mjs`、`task-recovery-controller.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源；未启动 exe 做 GUI 冒烟。

## 第三十一次编译（2026-11-25 16:46，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m03s（Vite 3.14s；Rust `Finished release profile` 3m13s）。编译前有 `dda-desktop` 进程（PID 13324，10:17 启动）但独占打开测试 OK、exe 未锁，一次通过；CLI x64 绑定在位。
- **本轮 14:05 之后无任何源码 / 配置改动**，dist（14:01）与 exe（14:05）均已是最新。按请求照常重编：前端 chunk 保持 `index-DuHuxtvS.js`（484.66 kB）、CSS `index-Dr_aH7n7.css`（77.34 kB），84 个模块，exe 内均校验命中；Rust 仅增量编译 `dda-desktop` 主 crate，警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,973,632 字节（与上版相同），生成时间 2026-11-25 16:46:18
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6B06A05A`
  - SHA-256 `bd5130997746664e615f21df513767cdeb3197df228830ce19ef0df5d1524d2b`（哈希变化为重新链接所致）
- runtime 无新改动（最新 `index.mjs` 09:21 已在 10:14 版暂存过），仍重新暂存以确保 staged 目录使用本次新 exe：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-7nLk7g\dda-desktop.exe`
  - staged exe SHA-256 `bd513099…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/index.mjs`、`task-requirements.mjs`、`verdict-policy.mjs`、`kernel/approval-session.mjs`、`task-recovery-controller.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源；未启动 exe 做 GUI 冒烟。

## 第三十二次编译（2026-11-26 10:25，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m46s（Vite 3.52s；Rust `Finished release profile` 3m56s）。编译前有 `dda-desktop` 进程（PID 6984，09:12 启动）但独占打开测试 OK、exe 未锁，一次通过；CLI x64 绑定在位。
- 编译前 exe 为 11-25 16:46 版（SHA `bd513099…`）。期间唯一改动是 `runtime/src/plugins/task-runner.mjs`（11-25 16:50，外部资源）；`desktop/src` 与 Rust 源码均未改，前端 chunk 保持 `index-DuHuxtvS.js`（484.66 kB）、CSS `index-Dr_aH7n7.css`（77.34 kB），84 个模块，exe 内均校验命中。Rust 仅增量编译 `dda-desktop` 主 crate，警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,973,632 字节（与上版相同），生成时间 2026-11-26 10:25:17
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6B07988D`
  - SHA-256 `e86ffc5975f45c75ce6f1bbb35d7ee33d2ece869804ddc375616003308b8a108`（哈希变化为重新链接所致）
- `task-runner.mjs` 属 bundle resources、不进裸 exe，故重新暂存：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-zuw8aE\dda-desktop.exe`
  - staged exe SHA-256 `e86ffc59…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/plugins/task-runner.mjs`、`index.mjs`、`task-requirements.mjs`、`verdict-policy.mjs`、`kernel/approval-session.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 11-25 16:50 的 `task-runner.mjs` 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第三十三次编译（2026-11-26 14:09，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 5m31s（Vite 3.26s；Rust `Finished release profile` 4m45s）。编译前无 dda 进程占用、独占打开测试 OK，一次通过；CLI x64 绑定在位。
- 编译前 exe 为当日 10:25 版（SHA `e86ffc59…`），dist 已有 11:45 的新前端产物。`main.ts`（11:45）晚于旧 exe，被本次收录：chunk 由 `index-DuHuxtvS.js` 变为 `index-MK6Z0Kdy.js`（484.20 kB），84 个模块，CSS 保持 `index-Dr_aH7n7.css`（77.34 kB）；exe 内新 chunk/CSS 校验命中、旧 chunk 消失。Rust `lib.rs` 未改（11-20），仅增量编译 `dda-desktop` 主 crate，警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,973,120 字节，生成时间 2026-11-26 14:09:20
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，PE TimeDateStamp `0x6B07CD10`
  - SHA-256 `3b7a67e7bdf5684cb0805bb7c991f45ec9e1779dfa8bb67583d7e2d6659dfe17`
- 期间 3 个 `runtime/src` 文件改动（`kernel/kernel-tools.mjs` 11:10、`plugins/workspace-readonly.mjs` 11:09、`tool-registry.mjs` 11:10），属 bundle resources、不进裸 exe，已暂存：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-6BI0hX\dda-desktop.exe`
  - staged exe SHA-256 `3b7a67e7…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/kernel/kernel-tools.mjs`、`plugins/workspace-readonly.mjs`、`tool-registry.mjs`、`plugins/task-runner.mjs`、`index.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 11:09–11:10 的 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第三十四次编译（2026-11-26 16:56，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m9s（Vite 3.40s；Rust `Finished release profile` 3m35s）。编译前有 `dda-desktop` 进程（PID 4224，占用的是 staged 副本 6BI0hX，与 target exe 不同 inode），独占打开测试 target exe 未锁，一次通过；CLI x64 绑定在位。
- 编译前 exe 为当日 14:09 版（SHA `3b7a67e7…`）。`desktop/src/main.ts`（11:45）、dist chunk（14:04）均早于旧 exe，前端无新内容；chunk 保持 `index-MK6Z0Kdy.js`（484.20 kB）、CSS `index-Dr_aH7n7.css`（77.34 kB），84 个模块，exe 内新 chunk/CSS 校验命中、旧 chunk `index-DuHuxtvS.js` 消失。Rust `Cargo.toml`（11-09）/ lib.rs 未改，仅增量编译主 crate，警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,973,120 字节，生成时间 2026-11-26 16:56:17
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `5c86b7bf4225ab430128f414de3a3afc0180286053186e63a532bbe5b20811fe`（哈希变化为重新链接所致）
- 期间 3 个 `runtime/src` 文件有新改动（`access-mode-instructions.mjs` 16:20、`workspace-readonly.mjs` 16:21、`tool-registry.mjs` 16:21），属 bundle resources、不进裸 exe，已暂存：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-kGWadu\dda-desktop.exe`
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/access-mode-instructions.mjs`、`kernel/kernel-tools.mjs`、`plugins/task-runner.mjs`、`plugins/workspace-readonly.mjs`、`tool-registry.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe，不携带 runtime / harness-model 资源，验证 16:20–16:21 的 runtime 改动须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第三十五次编译（2026-11-27 09:41，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 3m46s（Vite 2.90s；Rust `Finished release profile` 2m59s）。编译前有 `dda-desktop` 进程（PID 1720，占用别处副本、路径为空），独占打开测试 target exe 未锁，一次通过；CLI x64 绑定在位。
- 编译前 exe 为 11-26 16:56 版（SHA `5c86b7bf…`）。自上次编译后前端 / Rust / runtime 源码均无新改动（main.ts 11:45、Cargo.toml 11-09、runtime 源码最新 11-26 16:21，均早于旧 exe）。前端 chunk 保持 `index-MK6Z0Kdy.js`（484.20 kB）、CSS `index-Dr_aH7n7.css`（77.34 kB），84 个模块，exe 内新 chunk/CSS 校验命中、旧 chunk `index-DuHuxtvS.js` 消失。Rust 仅增量编译主 crate，警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,973,120 字节，生成时间 2026-11-27 09:41:20
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `0e2368da4375164a72d42ee3295ca8ec1bb60ffe652fdfe59d9cfa95d305e6d4`（哈希变化为重新链接所致）
- 无新增 runtime 改动，仍重新暂存以保证 latest 指向最新构建：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-AhKwwA\dda-desktop.exe`
  - staged exe SHA-256 `0e2368da…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/kernel/kernel-tools.mjs`、`plugins/task-runner.mjs`、`plugins/workspace-readonly.mjs`、`tool-registry.mjs`、`access-mode-instructions.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：本轮为纯重新构建（无源码内容变化）；`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第三十六次编译（2026-11-27 09:53，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m31s（Vite 2.68s；Rust `Finished release profile` 4m00s）。编译前有 `dda-desktop` 进程（PID 1720，占用别处副本、路径为空），独占打开测试 target exe 未锁，一次通过；CLI x64 绑定在位。
- 编译前 exe 为当日 09:41 版（SHA `0e2368da…`）。本轮**有前端改动被收录**：`desktop/src/styles.css`（09:44）、`desktop/src/main.ts`（09:46）均晚于旧 exe；Rust / runtime 源码无新改动。chunk 由 `index-MK6Z0Kdy.js` 变为 `index-2eqLxltn.js`（484.20 kB）、CSS 由 `index-Dr_aH7n7.css` 变为 `index-C155rC3n.css`（77.11 kB），84 个模块；exe 内新 chunk/CSS 校验命中、旧 chunk 全部消失。Rust 仅增量编译主 crate，警告仅原有 2 条（dead_code、链接器 stdout 非 UTF-8）。
- **当前裸 exe**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 大小 11,973,120 字节，生成时间 2026-11-27 09:53:44
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `aafc582ed15cee6b8cda115cee797e5ae4114dd5f85fd47e7b7d6c341a110cf2`
- 无新增 runtime 改动，仍重新暂存以保证 latest 指向最新构建：
  - staged 可运行目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-BvDHsa\dda-desktop.exe`
  - staged exe SHA-256 `aafc582e…` 与裸 exe 完全一致
  - 资源逐字节比对（staged 与工作区 SHA-256）全部 MATCH：`runtime/src/kernel/kernel-tools.mjs`、`plugins/task-runner.mjs`、`plugins/workspace-readonly.mjs`、`tool-registry.mjs`、`access-mode-instructions.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第三十七次编译（2026-11-28 08:53，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m11s（Vite 3.35s；Rust `Finished release profile` 3m24s）。编译前有 `dda-desktop` 进程（PID 13928，占用别处副本、路径为空），独占打开测试 target exe 未锁，一次通过；CLI x64 绑定在位。
- 本轮源码改动较多（11-27 下午至夜间）：Rust `src-tauri/src/lib.rs`（20:26，有一个 `runtime_process_is_active` 未使用的 dead_code 警告，不影响构建）；前端 `src/main.ts`（22:39）、`src/domain/models.ts`（22:00）及 `plan-failure.ts` 等；runtime 侧 13 个文件（含 `task-run-coordinator.mjs`、`thread-store.mjs`、`agent-turns.mjs`、`verdict-policy.mjs` 等）。
- 前端 chunk 已更新：`index-2eqLxltn.js` → `index-NT5AgXEN.js`，CSS 保持 `index-C155rC3n.css`；exe 内 grep 新 JS 命中 2、CSS 命中 1，旧 JS chunk `index-2eqLxltn.js` / `index-Dany_Ykd.js` 均为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 11,976,192 字节，生成于 2026-11-28 08:53:35
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `9d05aeaef2befb195addac1420a1f0676f396a1a04f4369ab68e572489349203`
- 含 runtime 的可运行版（推荐）：
  - staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-5WfRrF\dda-desktop.exe`
  - staged exe SHA-256 `9d05aea…` 与裸 exe 完全一致
  - 13 个本轮改动的 runtime 文件逐字节 SHA-256 比对全部 MATCH（含 `access-mode-instructions.mjs`、`agent-turns.mjs`、`index.mjs`、`kernel-tools.mjs`、`plan-step-coordinator.mjs`、`task-runner.mjs`、`workspace-readonly.mjs`、`read-model-rebuilder.mjs`、`task-run-coordinator.mjs`、`thread-history-reader.mjs`、`thread-store.mjs`、`tool-registry.mjs`、`verdict-policy.mjs`）
  - 注意：`index.mjs` 初次比对 DIFF 是 `find | head -1` 取到 node_modules 同名文件所致，精确比对 `runtime/src/index.mjs` 一致（均为 `05901623…`）
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第三十八次编译（2026-11-28 10:49，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 5m05s（Vite 4.41s；Rust `Finished release profile` 4m10s）。编译前有 `dda-desktop` 进程（PID 26968，占用别处副本、路径为空），独占打开测试 target exe 未锁，一次通过；CLI x64 绑定在位。
- 本轮源码改动（08:53 之后）：Rust `src-tauri/src/lib.rs`（10:38，仍有 `runtime_process_is_active` dead_code 警告，行号由 1028 变为 1037）；前端 `src/main.ts`（10:42）、`src/styles.css`（10:36）、`src/domain/models.ts`（10:35）；runtime 3 个文件 `decision/engine.mjs`（10:16）、`model-config.mjs`（10:34）、`index.mjs`（10:34）。
- 前端 chunk + CSS 均已更新：JS `index-NT5AgXEN.js` → `index-Dw3L_ns4.js`，CSS `index-C155rC3n.css` → `index-C085RKsr.css`；exe 内 grep 新 JS 命中 2、新 CSS 命中 1，旧版全部为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 11,981,312 字节，生成于 2026-11-28 10:49:50
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `15bc24180c0f33ec94f30e9e4023485af79b7bddee0cd878a511c408d0926692`
- 含 runtime 的可运行版（推荐）：
  - staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-lEl0VE\dda-desktop.exe`
  - staged exe SHA-256 `15bc241…` 与裸 exe 完全一致
  - 3 个本轮改动的 runtime 文件用精确路径逐字节比对全部 MATCH：`runtime/src/decision/engine.mjs`、`runtime/src/model-config.mjs`、`runtime/src/index.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第三十九次编译（2026-11-28 11:36，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m55s（Vite 5.64s；Rust `Finished release profile` 4m09s）。编译前有 `dda-desktop` 进程（PID 27752，占用别处副本、路径为空），独占打开测试 target exe 未锁，一次通过；CLI x64 绑定在位。
- 本轮源码改动（10:49 之后）：Rust `src-tauri/src/lib.rs`（10:50，仍有 `runtime_process_is_active` dead_code 警告，行号 1038）；前端 `src/main.ts`（11:29）；runtime 新增 `tool-outcome.mjs`（10:52）及 `tool-registry.mjs`、`plugins/task-runner.mjs`、`index.mjs`、`decision/engine.mjs` 改动。
- 前端 chunk 更新：JS `index-Dw3L_ns4.js` → `index-H7c3FFi-.js`，CSS 保持 `index-C085RKsr.css`；exe 内 grep 新 JS 命中 2、CSS 命中 1，旧 JS 全部为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 11,983,360 字节，生成于 2026-11-28 11:36:44
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `9d3244d0795fbb35df28c6aa1740247fbc34c7189954a378e22e4a71375581ca`
- 含 runtime 的可运行版（推荐）：
  - **最终** staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-v81i6o\dda-desktop.exe`
  - staged exe SHA-256 `9d3244d…` 与裸 exe 完全一致
  - 5 个本轮改动 runtime 文件精确路径逐字节比对全部 MATCH：`tool-outcome.mjs`、`tool-registry.mjs`、`plugins/task-runner.mjs`、`index.mjs`、`decision/engine.mjs`
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
  - 注意：编译/stage 期间有其他进程并发编辑 runtime 源码（`index.mjs` 在 11:37:28、11:38:44 两次更新，`decision/engine.mjs` 在 11:38:20 更新），故连续 stage 了 3 次（D3u4m6 → pXGJKq → v81i6o），最后一次在源码稳定后（11:39:30）做即时比对，全部 MATCH
- 说明：`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第四十次编译（2026-11-28 14:27，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m35s（Vite 2.49s；Rust `Finished release profile` 4m09s）。编译前无 `dda-desktop` 进程占用 exe；CLI x64 绑定在位，一次通过。Rust 沿用 `src-tauri/src/lib.rs`（10:50，仍有 `runtime_process_is_active` dead_code 警告，行号 1038）。
- 本轮源码改动较多（11:36 之后）：前端 `src/main.ts`（13:00）、`src/domain/tool-command.ts`（11:40，及对应 test）；runtime 13 个文件（11:37–13:33）：`verdict-policy.mjs`、`git-observer.mjs`、`decision/engine.mjs`、`access-mode-instructions.mjs`、`decision/evidence-claim.mjs`、`plugins/workspace-readonly.mjs`、`index.mjs`、`platform/workspace-path.mjs`、`filesystem-access.mjs`、`platform/environment-policy.mjs`、`tool-registry.mjs`、`platform/process-supervisor.mjs`、`persistent-json-store.mjs`。
- 前端 chunk 更新：JS `index-H7c3FFi-.js` → `index-B8W6JwDX.js`，CSS 保持 `index-C085RKsr.css`；exe 内 grep 新 JS 命中 2、CSS 命中 1，旧 JS 为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 11,983,872 字节，生成于 2026-11-28 14:27:01
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `51a52553d2cb87e48478c75b8b0af7333c02f8ac84ef528560569453afffdb05`
- 含 runtime 的可运行版（推荐）：
  - staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-IzaaJQ\dda-desktop.exe`
  - staged exe SHA-256 `51a5255…` 与裸 exe 完全一致
  - 13 个本轮改动 runtime 文件用精确路径逐字节比对全部 MATCH（14:28:15 即时验证，本轮无并发编辑干扰）
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第四十一次编译（2026-11-28 15:51，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 6m48s（Vite 5.01s；Rust `Finished release profile` 5m45s，本轮增量编译较慢）。编译前无 `dda-desktop` 进程占用 exe；CLI x64 绑定在位，一次通过。Rust 沿用 `src-tauri/src/lib.rs`（10:50，仍有 `runtime_process_is_active` dead_code 警告，行号 1038）。
- 本轮源码改动集中在 runtime（14:27 之后，5 个文件）：`platform/paths.mjs`（15:20）、`decision/rules.mjs`（15:28）、`plugins/task-runner.mjs`（15:30）、`decision/engine.mjs`（15:31）、`decision/types.mjs`（15:40）。前端无源码改动，但构建时 chunk 仍更新：JS `index-B8W6JwDX.js` → `index-zP83hvqW.js`，CSS 保持 `index-C085RKsr.css`；exe 内 grep 新 JS 命中 2、CSS 命中 1，旧 JS 为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 11,983,872 字节，生成于 2026-11-28 15:51:46
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `2242bf39ed2ddb73e5cc2613f212f5f8e532a9a7cadd9c4ef219ba643e20352a`
- 含 runtime 的可运行版（推荐）：
  - staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-Th4VuK\dda-desktop.exe`
  - staged exe SHA-256 `2242bf3…` 与裸 exe 完全一致
  - 5 个本轮改动 runtime 文件精确路径逐字节比对全部 MATCH（15:53:02 即时验证）
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第四十二次编译（2026-11-30 11:04，本会话最新产物）

- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 3m12s（Vite 3.06s；Rust `Finished release profile` 2m31s）。编译前有 `dda-desktop` 进程（PID 16940，占用别处副本、路径为空），独占打开测试 target exe 未锁，一次通过；CLI x64 绑定在位。
- 本轮源码改动（11-28 15:51 之后，跨两天）：Rust 新增 `src-tauri/src/dream_maintenance.rs`（11-30 10:46）并修改 `lib.rs`（10:45，warning 增至 3 个：`runtime_process_is_active`、`runtime_last_phase` dead_code + linker Non-UTF-8）；前端 `src/main.ts`（11-30 10:52）、`src/styles.css`（11-28 17:06）；runtime 新增 `runtime-safety-monitor.mjs`、`repair-task-acceptance.mjs`，并改动 `persistent-json-store.mjs`、`index.mjs`、`kernel/approval-session.mjs`、`kernel/cell-host.mjs`、`decision/jev-client.mjs`、`read-model-rebuilder.mjs`、`harness-event-store.mjs` 等。
- 前端 chunk + CSS 均更新：JS `index-zP83hvqW.js` → `index-DYoj7H1U.js`，CSS `index-C085RKsr.css` → `index-1fTtxj1u.css`；exe 内 grep 新 JS 命中 2、新 CSS 命中 1，旧版全部为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 11,998,720 字节，生成于 2026-11-30 11:04:25
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `8b7140fcda03389f05bcdea720452827aa9586c660774bf61f93428cbed4422c`
- 含 runtime 的可运行版（推荐）：
  - staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-YBbMSV\dda-desktop.exe`
  - staged exe SHA-256 `8b7140f…` 与裸 exe 完全一致
  - 27 个 runtime 文件（含全部本轮改动）精确路径逐字节比对全部 MATCH（11:05:51 即时验证）
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第四十三次编译（2026-11-30 15:58，本会话最新产物）

- 编译前检查：有 `dda-desktop` 进程（PID 3264，占用别处副本、路径为空），独占打开测试 target exe 未锁。**x64 原生绑定 `@tauri-apps/cli-win32-x64-msvc` 缺失**（node_modules 被清理过），先用 `npm install --no-save --no-audit --no-fund --include=optional @tauri-apps/cli-win32-x64-msvc@2.11.4` 恢复（CLI 版本恰为 2.11.4），`package.json` / `package-lock.json` 未改。
- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 3m00s（Vite 2.50s；Rust `Finished release profile` 2m37s）。Rust 沿用 11:30 上午的 `lib.rs` / `dream_maintenance.rs`（3 个 warning，不影响构建）。
- 本轮源码改动（11:04 之后）：前端 `src/main.ts`（15:44）、`src/styles.css`（11:41）、`src/ui/live-timeline.ts`（11:40）及多个 UI 测试文件；runtime 10 个文件（14:22–14:26）：`harness-event-store.mjs`、`run-response-store.mjs`、`agent-turns.mjs`、`plan-step-coordinator.mjs`、`task-run-coordinator.mjs`、`thread-store.mjs`、`credit-blame-ledger.mjs`、`execution-state-store.mjs`、`index.mjs`、`decision/*` 等。
- 前端 chunk + CSS 均更新：JS `index-DYoj7H1U.js` → `index-DAMoE6Se.js`，CSS `index-1fTtxj1u.css` → `index-B_vkcmgl.css`；exe 内 grep 新 JS 命中 2、新 CSS 命中 1，旧版全部为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 12,002,816 字节，生成于 2026-11-30 15:58:27
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `43792a3c55a047c8c4cc0bdf566e8f07d66e80f8dc0b91f184401b9c32d7b134`
- 含 runtime 的可运行版（推荐）：
  - staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-xIzHVy\dda-desktop.exe`
  - staged exe SHA-256 `43792a3…` 与裸 exe 完全一致
  - 32 个 runtime 文件精确路径逐字节比对全部 MATCH（16:00:08 即时验证）
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- 说明：`--no-bundle` 只产出裸 exe、不携带 runtime/harness-model 资源，验证须运行 staged 版；未启动 exe 做 GUI 冒烟。

## 第四十四次编译（2026-12-03 18:01，本轮产出 NSIS 安装包）

- 任务：编一个 Windows 版本安装包。先执行 `node scripts/build-full-local.mjs`（内部 `npm run build` + `tauri build --target x86_64-pc-windows-msvc`），退出码 0，耗时 159s，Rust `Finished release profile` 2m 23s，打印 `DDA_BUILD_ARTIFACT` 与 `staged runnable desktop: C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-5v3lMJ\dda-desktop.exe`。**但该命令未重建安装包**：`bundle/nsis/dda_0.1.0_x64-setup.exe` 仍是 07:27:53 的旧产物，与 `tauri.conf.json` 中 `bundle.targets: []`（不指定打包目标）一致。
- 安装包构建命令（显式指定 NSIS 目标，在 `desktop/` 执行）：`node node_modules/@tauri-apps/cli/tauri.js build --target x86_64-pc-windows-msvc --bundles nsis`，退出码 0，耗时 213s；日志 `Patching ... with bundle type information: nsis`、`Target: x64`、`Running makensis to produce ...\bundle\nsis\dda_0.1.0_x64-setup.exe`、`Finished 1 bundle at:`。
- 安装包产物：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\dda_0.1.0_x64-setup.exe`
  - 8,368,916 字节，生成于 2026-12-03T10:01:55Z
  - SHA-256 `2fcc38f4b3af3c6d1cffadd3df9e110c0ddaf640b537f6dbd9bcf9a18c5c65fd`
  - PE 头：MZ/PE 有效，`WINDOWS_GUI` 子系统，5 个 section，machine `0x014c`（X86——NSIS 引导程序固定为 32 位，安装后释放的 app 为 x64）
- 同轮裸 exe：`release\dda-desktop.exe` 12,097,536 字节，生成于 2026-12-03T10:01:56Z，SHA-256 `7140d85e5fdea168dae980e165f1f3834b5ffa8c73298e3fb315bae06f3cf30a`（与上一轮 09:57:43 的 `8057cb40…` 不同，因二次构建重链）。前端 chunk：`index-BCJv-iB0.css` 77.46 kB、`index-N0UnmwcC.js` 485.40 kB。
- 未覆盖：未运行 `dda_0.1.0_x64-setup.exe` 做安装/卸载冒烟（perMachine 安装需管理员权限，且会写入系统），因此“可安装、可启动”未经运行验证；MSI 目标本轮未重建（`bundle/msi/dda_0.1.0_x64_en-US.msi` 仍为 2026-10-31 旧产物）。

## 第四十五次编译（2026-12-03 21:34 本地 / 2026-12-03T13:34:38Z，NSIS 安装包）

- 任务：再次编译 Windows 安装包。在 `desktop/` 执行 `node node_modules/@tauri-apps/cli/tauri.js build --target x86_64-pc-windows-msvc --bundles nsis`，退出码 0，总耗时 246s（Rust `Finished release profile [optimized] target(s) in 2m 47s`）。
- 日志关键行：`Running beforeBuildCommand \`npm run build\``、`Patching ...\dda-desktop.exe with bundle type information: nsis`、`Info Target: x64`、`Running makensis to produce ...\bundle\nsis\dda_0.1.0_x64-setup.exe`、`Finished 1 bundle at: ...`。
- 前端产物本轮重建：`dist/assets/index-BCJv-iB0.css` 77.46 kB、`dist/assets/index-DaJIM3bW.js` 485.51 kB（上一轮记录为 `index-N0UnmwcC.js` 485.40 kB）。
- 安装包产物：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\dda_0.1.0_x64-setup.exe`
  - 8,400,298 字节，生成于 2026-12-03T13:34:37.961Z（上一轮 8,368,916 字节 / `2fcc38f4…` 已被替换）
  - SHA-256 `3c0d132bdb16296ef5b6bcf04fb52535cbe088c760f375eabf163027b30aca41`
  - PE 头：MZ/PE 有效，`WINDOWS_GUI` 子系统，5 个 section，machine `0x014c`（X86）、32 位可选头——NSIS 引导程序固定 32 位，安装后释放的 app 为 x64
- 同轮裸 exe：`release\dda-desktop.exe` 12,094,976 字节，生成于 2026-12-03T13:34:38.089Z，SHA-256 `95e893ea17655adf65b3a0243428ad71e0679632c7cc39347ce0bebfbebeabe9`；PE Machine `0x8664`（X64）、64 位可选头、`WINDOWS_GUI`、6 个 section。
- Rust 警告 3 条：`runtime_process_is_active`、`runtime_last_phase` 未使用（dead_code）与链接器 stdout 非 UTF-8，均不影响构建。
- 未覆盖：未运行 `dda_0.1.0_x64-setup.exe` 做安装/卸载/GUI 冒烟（`installMode: perMachine` 需管理员权限并写入系统）；MSI 目标本轮未重建。

## 第四十六次编译（2026-12-04 09:16 本地 / 2026-12-04T01:16:22Z，NSIS 安装包）

- 第一步按项目脚本执行 `npm run build:windows:full-local`（`scripts/build-full-local.mjs` → `tauri build --target x86_64-pc-windows-msvc`），退出码 0，耗时 206.9s（Rust `Finished release profile [optimized] target(s) in 3m 06s`）。与第四十四轮一致，该命令**只重编裸 exe、不产安装包**（`bundle.targets: []`），日志无 `Running makensis`；打印 `DDA_BUILD_ARTIFACT`（`release\dda-desktop.exe`，SHA-256 `033e631e…`）与 `staged runnable desktop: C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-LMwtvu\dda-desktop.exe`。
- 第二步生成安装包（在 `desktop/` 执行）：`node node_modules/@tauri-apps/cli/tauri.js build --target x86_64-pc-windows-msvc --bundles nsis`，退出码 0，耗时 241.7s（Rust `Finished release profile [optimized] target(s) in 2m 36s`）。日志关键行：`Running beforeBuildCommand \`npm run build\``、`Patching ...\dda-desktop.exe with bundle type information: nsis`、`Info Target: x64`、`Running makensis to produce ...\bundle\nsis\dda_0.1.0_x64-setup.exe`、`Finished 1 bundle at: ...`。
- 前端产物本轮重建：`dist/assets/index-BCJv-iB0.css` 77.46 kB、`dist/assets/index-q1amTgOw.js` 485.54 kB（85 个模块）。
- 安装包产物：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\dda_0.1.0_x64-setup.exe`
  - 8,406,811 字节，生成于 2026-12-04T01:16:22.601Z（替换第三轮 13:34:37Z 的 8,400,298 字节 / `3c0d132b…`）
  - SHA-256 `f16677181d7358940aea19ee1b53bb81fe8dbe1803218bb7e9316a3183d20ad6`
  - PE 头：MZ/PE 有效，`WINDOWS_GUI` 子系统，5 个 section，machine `0x014c`（X86）、32 位可选头——NSIS 引导程序固定 32 位，安装后释放的 app 为 x64
- 同轮裸 exe：`release\dda-desktop.exe` 12,094,976 字节，生成于 2026-12-04T01:16:22.716Z，SHA-256 `04e8e9ec883558edc84779db1d2dd3593c5e78967382f4b92c294252f13fb560`；PE Machine `0x8664`（X64）、64 位可选头、`WINDOWS_GUI`、6 个 section。
- Rust 警告 3 条：`runtime_process_is_active`（lib.rs:1090）、`runtime_last_phase`（lib.rs:4109）未使用（dead_code）与链接器 stdout 非 UTF-8，均不影响构建。
- 注意：`staged runnable desktop` 目录（`build-x86_64-pc-windows-msvc-LMwtvu`）来自第一步的裸 exe（SHA `033e631e…`），第二步 `tauri build --bundles nsis` 未运行 `stage-desktop-build.mjs`，故该 staged 目录内的 exe 与最终 `04e8e9ec…` 不是同一份二进制。
- 未覆盖：未运行 `dda_0.1.0_x64-setup.exe` 做安装/卸载/GUI 冒烟（`installMode: perMachine` 需管理员权限并写入系统）；MSI 目标本轮未重建（`bundle/msi/` 仍为旧产物）。

## 第四十七次编译（2026-12-04 16:44 本地 / 2026-12-04T08:44:48Z，NSIS 安装包）

- 前置判断：本轮开始前安装包为 8,406,811 字节 / 2026-12-04T01:16:22.601Z（第四十六轮），而只读扫描发现工作区源码更新到 `runtime\src\tool-registry.mjs` 2026-12-04T08:31:19.254Z，`anyNewerThanSetup=true`，故需要重新打包。
- 构建命令（在 `desktop/` 执行）：`node node_modules/@tauri-apps/cli/tauri.js build --target x86_64-pc-windows-msvc --bundles nsis`，退出码 0，耗时 313.4s（Rust `Finished release profile [optimized] target(s) in 3m 42s`）。日志关键行：`Running beforeBuildCommand \`npm run build\``、`Built application at: ...\release\dda-desktop.exe`、`Patching ... with bundle type information: nsis`、`Info Target: x64`、`Running makensis to produce ...\bundle\nsis\dda_0.1.0_x64-setup.exe`、`Finished 1 bundle at: ...`。本轮未先跑 `build:windows:full-local`（该脚本只重编裸 exe，`bundle.targets: []` 不产安装包）。
- 前端产物本轮重建：`dist/index.html` 507 字节、`dist/assets/index-BCJv-iB0.css` 77.46 kB、`dist/assets/index-BJkRgNP8.js` 485.91 kB（85 个模块，map 1,479.72 kB，构建耗时 528ms）。
- 安装包产物：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\dda_0.1.0_x64-setup.exe`
  - 8,407,774 字节，生成于 2026-12-04T08:44:48.948Z（替换 01:16:22Z 的 8,406,811 字节 / `f1667718…`）
  - SHA-256 `983017910fbdbe98c4c880f469806863200fca1f2dcf05f434db0cf4ad9b53a8`
  - PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x014c`、`architecture=X86`、`bits=32`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=5`——NSIS 引导程序固定 32 位，安装后释放的 app 为 x64
- 同轮裸 exe：`release\dda-desktop.exe` 12,095,488 字节，生成于 2026-12-04T08:44:49.077Z，SHA-256 `ac68212c60097509924ed2e664bdae87fc5af5baff4f0204e1cd07a0a629854e`（上一轮 12,094,976 字节 / `04e8e9ec…`）。
- 新鲜度复核：构建后再扫 `desktop/src`、`desktop/src-tauri/src`、`runtime/src`、`packages` 与 `tauri.conf.json`、`Cargo.toml`、`package.json`，最新项仍为 `runtime\src\tool-registry.mjs` 2026-12-04T08:31:19.254Z，`anyNewerThanSetup=false`，产物覆盖本轮全部构建输入。
- `dist/index.html` 当前声明的 chunk 为 `assets/index-BJkRgNP8.js`、`assets/index-BCJv-iB0.css`，与本次 `tauri build` 输出的文件名一致。
- Rust 警告 3 条：`runtime_process_is_active`（lib.rs:1090）、`runtime_last_phase`（lib.rs:4109）未使用（dead_code）与链接器 stdout 非 UTF-8，均不影响构建。
- 配置漂移提示：`tauri.conf.json` 现为 `bundle.nsis.installMode: currentUser`，不再是本轮之前记录里写的 `perMachine`（该文件当前处于未提交修改状态）。
- 未覆盖：未运行 `dda_0.1.0_x64-setup.exe` 做安装/卸载/GUI 冒烟（启动/安装会写入系统并弹出窗口）；MSI 目标本轮未重建（`bundle/msi/` 仍为 2026-10-31 旧产物）。
- 本轮只新增本节记录，未修改产品代码，未删除任何既有历史产物（`dda_0.1.0_arm64-setup.exe` 6,776,870 字节、旧名 `hmCodex_0.1.0_x64-setup.exe` 6,571,401 字节仍在）。

## 第四十八次编译（2026-12-04 19:50，裸 exe + staged runtime，本会话最新产物）

- 编译前检查：无 `dda-desktop` 进程占用 exe；**x64 原生绑定 `@tauri-apps/cli-win32-x64-msvc` 再次缺失**（node_modules 被清理），用 `npm install --no-save --no-audit --no-fund --include=optional @tauri-apps/cli-win32-x64-msvc@2.11.4` 恢复，`package.json` / `package-lock.json` 未改。
- 在 `desktop/` 执行 `npm run build:exe`（= `tauri build --target x86_64-pc-windows-msvc --no-bundle`），退出码 0，总耗时 4m43s（Vite 3.55s；Rust `Finished release profile` 4m14s）。因绑定重装触发依赖重编：`vswhom-sys`、`vswhom`、`embed-resource`、`tauri-winres`、`tauri-build 2.6.3`、`tauri 2.11.5` 均重新编译。
- 本轮源码改动量大（11-30 15:58 之后跨 12-03～12-04）：前端 `main.ts`（12-04 19:39）、`styles.css`（19:33）、`domain/store.ts`、`domain/tool-command.ts`、`domain/models.ts`、`domain/clarification.ts`、`ui/timeline-copy.ts` 等；Rust `src-tauri/src/lib.rs`（12-03 21:49）；runtime 数十个文件（`tool-registry.mjs`、`presentation-*`、`role-workflows.mjs`、`host/*`、`decision/*`、`kernel/*`、`plugins/*`、`subagent-runtime.mjs`、`subagent-worktree.mjs`、`storage-capacity.mjs` 等）。
- 前端产物：`dist/assets/index-Bz-cnC9E.js`（491.81 kB）、`dist/assets/index-fX1-MtaC.css`（79.27 kB）；exe 内 grep 新 JS 命中 2、新 CSS 命中 1，旧版 `index-DAMoE6Se.js` / `index-B_vkcmgl.css` 均为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 12,099,584 字节，生成于 2026-12-04 19:50:59
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.0`，CompanyName `dda`
  - SHA-256 `6c72560fef26b0407f63abe82e47ada4d8f79eff6fb0ef0b6d9a936530bd049b`
- 含 runtime 的可运行版（推荐）：
  - staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-xr2cen\dda-desktop.exe`
  - staged exe SHA-256 `6c72560…` 与裸 exe 完全一致
  - **全量递归比对**：`runtime/src` 下 175 个文件（`.mjs`/`.js`/`.json`）两侧 SHA-256 清单 diff 为空，`ALL_MATCH`（19:52 即时验证）
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- Rust 警告 3 条：`runtime_process_is_active`（lib.rs:1090）、`runtime_last_phase`（lib.rs:4109）未使用（dead_code）与链接器 stdout 非 UTF-8，均不影响构建。
- 说明：本轮为裸 exe 路线（`--no-bundle`），未产出 NSIS 安装包；未启动 exe 做 GUI 冒烟。

## 第四十九次编译（2026-12-06，裸 exe + staged runtime，本会话最新产物）

- 首次执行 `npm run build:windows:full-local`（`desktop/`）**失败**，退出码 1，Vite 阶段正常（90 模块、`dist/assets/index-D7TBr9i2.js` 561.17 kB / CSS 91.39 kB），Rust 阶段报 2 处编译错误：
  - `error: cannot find macro json in this scope --> src\lib.rs:3819:8`（`Ok(json!({`，位于 `get_runtime_info`）
  - `error: cannot find macro json in this scope --> src\lib.rs:3847:53`（`serde_json::to_string_pretty(&json!({`，位于 `set_runtime_override`）
  - 根因：`src/lib.rs` 只 `use serde_json::Value;`（第 3 行），未导入 `json` 宏；文件中其余 21 处均写作全路径 `serde_json::json!`，仅这 2 处漏了前缀所以无法编译。
- 修复：把这两处改为全路径 `serde_json::json!` / `serde_json::to_string_pretty(&serde_json::json!(`，仅 2 行、不引入新 import、不改变语义（`desktop/src-tauri/src/lib.rs`，SHA-256 由 `5be4306e…` → `c7d9bea3b0e65c3cc12c573b46a82709be98693a8b1b0c2996975e00ac8a3b40`）。
- 重跑 `npm run build:windows:full-local`（`desktop/`），**退出码 0**，`build_total` 178,452 ms（tauri_build 172,803 ms / stage_desktop 5,233 ms；Rust `Finished release profile [optimized] target(s) in 2m 46s`）。
- 前端产物本轮重建：`dist/index.html` 0.50 kB、`dist/assets/index-BlcKtiXZ.css` 91.39 kB、`dist/assets/index-D7TBr9i2.js` 561.17 kB（map 1,668.66 kB，90 个模块，构建 272ms）。
- 裸 exe：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 12,500,480 字节，SHA-256 `fa347a04ecc452eb781dccc449846895051400f101f95fd1715d1a811b374de3`（脚本标记 `DDA_BUILD_ARTIFACT` / `GENERATED`）
  - PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x8664`、`architecture=X64`、`bits=64`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=6`
- 含 runtime 的可运行版（推荐）：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-Z5LajD\dda-desktop.exe`（脚本打印 `staged runnable desktop`）。
  - staged exe 与裸 exe 同为 12,500,480 字节，PE 头一致（`0x8664` / X64 / 64 位 / `WINDOWS_GUI` / 6 section）
  - 全量递归比对：`runtime/src` 192 个文件与 staged 目录 `runtime/src` SHA-256 全部一致（`missingInStaged:0`、`contentDiff:0`、`dstFiles:192`，2026-12-06 即时验证）
- Rust 警告 5 条：`runtime_process_is_active`（lib.rs:1099）、`runtime_last_phase`（lib.rs:4601）、`should_isolate_in_worktree`（task_worktree.rs:59）、`prune_stale_clean_worktrees`（task_worktree.rs:73）未使用（dead_code）与链接器 stdout 非 UTF-8，均不影响构建。
- 未覆盖：本轮为裸 exe 路线（`bundle.targets: []`，日志无 `Running makensis`），未产出 NSIS 安装包；未启动 exe 做 GUI 冒烟；未单独执行 `cargo test`。

## 2026-12-07 NSIS 安装包（已验证）

- 需求：生成 Windows 安装包（此前记录均为裸 exe 路线，`bundle.targets: []`，未产出安装包）。
- 命令：在 `desktop/` 执行 `node node_modules/@tauri-apps/cli/tauri.js build --target x86_64-pc-windows-msvc --bundles nsis`，**退出码 0**，总耗时 222,860 ms。
- 前置检查：`runtime/node_modules`（44 个条目）、`desktop/node_modules/@tauri-apps/cli`、`@tauri-apps/cli-win32-x64-msvc` 均存在，无需补装原生绑定或 runtime 依赖。
- 前端产物本轮重建：`dist/index.html` 0.50 kB、`dist/assets/index-BhKADdu0.css` 91.51 kB、`dist/assets/index-BlcVpYXG.js` 561.60 kB（map 1,670.67 kB，90 个模块，299ms）。
- Rust：`Finished release profile [optimized] target(s) in 2m 22s`，5 条警告（`runtime_process_is_active`、`runtime_last_phase`、`should_isolate_in_worktree`、`prune_stale_clean_worktrees` dead_code，链接器 stdout 非 UTF-8），不影响构建。
- 打包：`Info Patching ... with bundle type information: nsis` → `Running makensis` → `Finished 1 bundle at:`
- **安装包**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.0_x64-setup.exe`
  - 8,681,140 字节（约 8.3 MB），文件时间 2026-12-07T02:02:17Z
  - PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x014c`、`architecture=X86`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=5`（NSIS 安装器桩为 32 位自解压引导程序，属正常；内部载荷应用为 x64）
  - SHA-256 `215a1612b45817da2c61f1aa88a1aca54085d03c6c374215527bbb4d375ca709`
- 同轮裸 exe：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`，12,504,064 字节，SHA-256 `387b0517fa158119d24e90aa2683b93c7b8d98f53deb496fe385821b804c2d3e`。
- 安装包内容（由生成的 `nsis/x64/installer.nsi` 与打包资源目录核对）：已按 `tauri.conf.json` 的 `bundle.resources` 收录 `runtime/`（2,261 个文件，约 51.1 MB，含 `runtime/node_modules`）、`packages/harness-model`（5 个文件）、`resources`（1 个文件）。
- 目录内另有陈旧的历史安装包（非本轮产物）：`dda_0.1.0_arm64-setup.exe`（2026-10-12）、`hmCodex_0.1.0_x64-setup.exe`（2026-10-03），请勿与本轮 x64 包混用。
- 未覆盖：未执行安装包静默安装/卸载冒烟测试，未启动安装后的 GUI。

## 2026-12-07 19:48 NSIS 安装包重打（本轮最新产物）

- 需求：生成 Windows 安装包。`tauri.conf.json` 的 `bundle.targets` 仍为空数组，因此必须显式指定 NSIS 目标。
- 命令（在 `desktop/` 执行）：`node node_modules/@tauri-apps/cli/tauri.js build --target x86_64-pc-windows-msvc --bundles nsis`
  - 退出码 0，总耗时 270,837 ms（约 4 分 31 秒）
  - 日志关键行：`Finished \`release\` profile [optimized] target(s) in 3m 10s` → `Built application at: ...\release\dda-desktop.exe` → `Patching ... with bundle type information: nsis` → `Target: x64` → `Running makensis to produce ...\bundle\nsis\dda_0.1.0_x64-setup.exe` → `Finished 1 bundle at:`
- 前端产物本轮由 `beforeBuildCommand` 重建：`dist/index.html` 0.50 kB、`dist/assets/index-BhKADdu0.css` 91.51 kB、`dist/assets/index-BlcVpYXG.js` 561.60 kB（map 1,672.68 kB，90 个模块，537ms）。
- Rust：5 条警告，与上一轮同源，不影响构建 —— `runtime_process_is_active`（lib.rs:1099）、`runtime_last_phase`（lib.rs:4601）、`should_isolate_in_worktree`（task_worktree.rs:59）、`prune_stale_clean_worktrees`（task_worktree.rs:73）均为 dead_code，另有链接器 stdout 非 UTF-8。
- **安装包**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.0_x64-setup.exe`
  - 8,683,030 字节（约 8.3 MB），文件时间 2026-12-07T11:48:40.529Z（本地 19:48）
  - SHA-256 `59e024c36c2a5ab9a826338b5a22cd79212f3c19a60e8c3f26b27b403b0eebe4`
  - PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x014c`、`architecture=X86`、`bits=32`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=5`、`executable=true`（NSIS 自解压桩为 32 位引导程序，属正常；载荷应用为 x64）
- 同轮裸 exe：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 12,501,504 字节，文件时间 2026-12-07T11:48:40.592Z，SHA-256 `ac235160a01fb81fdb10e988c6daa5d5d1309cf4520692096ba63a2894e5e13d`
  - 内嵌前端校验：`dist/index.html` 声明 `assets/index-BlcVpYXG.js`，exe 内检索命中（`embedded=true`），即本轮安装包载荷与当前前端构建同源。
- 安装包内容核对（生成脚本 `release/nsis/x64/installer.nsi`，627,668 字节）：
  - `File` / `File /a` 指令共 2,208 条；`SetCompressor /SOLID "lzma"`
  - 已收录 `packages/harness-model`（`package.json`、`src/event-kinds.mjs`、`src/exit-codes.mjs` 等）与 `runtime/src`（脚本内 `hasRuntimeRes=true`、`hasHarness=true`），与 `tauri.conf.json` 的 `bundle.resources` 一致
  - 因 LZMA solid 压缩，安装包二进制内无法直接检索到 `index-BlcVpYXG.js` 明文（`chunkInSetup=false` 属压缩所致，不是缺件）；载荷同源性以上述裸 exe 内嵌 chunk 命中为准
- 目录内另有陈旧历史安装包，非本轮产物，请勿混用：`dda_0.1.0_arm64-setup.exe`（6,776,870 字节）、`hmCodex_0.1.0_x64-setup.exe`（6,571,401 字节）。
- 未覆盖：未执行安装包静默安装/卸载冒烟测试，未启动安装后的 GUI；安装包未做代码签名（`bundle.targets` 与签名配置未改）。

## 2026-12-08 11:38 NSIS 安装包重打（本轮最新产物）

- 需求：生成 Windows 安装包。`tauri.conf.json` 的 `bundle.targets` 仍为空数组（`[]`），因此依旧必须显式指定 `--bundles nsis`。
- 命令（在 `desktop/` 执行）：`node node_modules/@tauri-apps/cli/tauri.js build --target x86_64-pc-windows-msvc --bundles nsis`
  - 退出码 0，总耗时 299,059 ms（约 4 分 59 秒）
  - 日志关键行：`Finished \`release\` profile [optimized] target(s) in 3m 32s` → `Built application at: ...\release\dda-desktop.exe` → `Patching ... with bundle type information: nsis` → `Target: x64` → `Running makensis to produce ...\bundle\nsis\dda_0.1.0_x64-setup.exe` → `Finished 1 bundle at:`
- 前端产物由 `beforeBuildCommand` 本轮重建：`dist/index.html` 0.50 kB、`dist/assets/index-BhKADdu0.css` 91.51 kB、`dist/assets/index-BlcVpYXG.js` 561.60 kB（90 个模块，495ms，map 1,672.68 kB）。
- Rust：5 条警告，与历史轮次同源、不影响构建 —— `runtime_process_is_active`（lib.rs:1099）、`runtime_last_phase`（lib.rs:4601）、`should_isolate_in_worktree`（task_worktree.rs:59）、`prune_stale_clean_worktrees`（task_worktree.rs:73）均为 dead_code，另有链接器 stdout 非 UTF-8。
- **安装包**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.0_x64-setup.exe`
  - 8,688,381 字节（约 8.29 MiB），文件时间 2026-12-08T03:38:14.281Z（本地 11:38）
  - SHA-256 `8cf0352d3166dd9b62837198b0ba5e05b7728af9761afb96ee0ef0c1a0c36da5`
  - PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x014c`、`architecture=X86`、`bits=32`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=5`、`executable=true`（NSIS 自解压桩为 32 位引导程序，属正常；载荷应用为 x64）
- 同轮裸 exe：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 12,501,504 字节（约 11.92 MiB），文件时间 2026-12-08T03:38:14.350Z，SHA-256 `11a48940479ae62748d5a7244dfbe69ee830481be98a6874f9235a9de1969955`
  - PE 头：`format=PE`、`machineHex=0x8664`、`architecture=X64`、`bits=64`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=6`、`executable=true`
  - 内嵌前端校验：`dist/index.html` 声明 `assets/index-BlcVpYXG.js`，exe 内检索命中（`embedded=true`）；旧 chunk `index-BhKADdu0.js`、`index-COxx2nA1.js`、`index-D5UVLL9s.js` 全部不存在（`staleChunks=[]`），说明打包载荷与当前前端构建同源。
- 安装包内容核对（生成脚本 `release/nsis/x64/installer.nsi`，627,666 字节）：`File` / `File /a` 指令共 2,208 条；`hasRuntimeRes=true`、`hasHarness=true`，与 `tauri.conf.json` 的 `bundle.resources`（`runtime/src`、`runtime/node_modules`、`packages/harness-model` 等）一致。
- 目录内另有陈旧历史安装包，非本轮产物，请勿混用：`dda_0.1.0_arm64-setup.exe`（6,776,870 字节）、`hmCodex_0.1.0_x64-setup.exe`（6,571,401 字节）。
- 未覆盖：未执行安装包静默安装/卸载冒烟测试，未启动安装后的 GUI；安装包未做代码签名（`bundle.targets` 与签名配置未改）。

## 2026-12-08 11:56 本地 / 2026-12-08T03:56:00Z NSIS 安装包重打（本轮最新产物）

- 需求：生成 Windows 安装包。`tauri.conf.json` 的 `bundle.targets` 仍为 `[]`，因此必须显式指定 `--bundles nsis`。
- 命令（在 `desktop/` 执行）：`node node_modules/@tauri-apps/cli/tauri.js build --target x86_64-pc-windows-msvc --bundles nsis`
  - 退出码 0，总耗时 195,555 ms（约 3 分 16 秒）；`Finished \`release\` profile [optimized] target(s) in 2m 30s`
  - 日志关键行：`Running beforeBuildCommand \`npm run build\`` → `Built application at: ...\release\dda-desktop.exe` → `Patching ... with bundle type information: nsis` → `Info Target: x64` → `Running makensis to produce ...\bundle\nsis\dda_0.1.0_x64-setup.exe` → `Finished 1 bundle at:`
- 前端产物由 `beforeBuildCommand` 本轮重建：`dist/index.html` 0.50 kB、`dist/assets/index-BhKADdu0.css` 91.51 kB（gzip 16.84 kB）、`dist/assets/index-BlcVpYXG.js` 561.60 kB（gzip 185.44 kB，map 1,672.68 kB，90 个模块，307ms）。
- Rust：5 条警告，与历史轮次同源、不影响构建 —— `runtime_process_is_active`（lib.rs:1099）、`runtime_last_phase`（lib.rs:4601）、`should_isolate_in_worktree`（task_worktree.rs:59）、`prune_stale_clean_worktrees`（task_worktree.rs:73）为 dead_code，另有链接器 stdout 非 UTF-8。
- **安装包**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.0_x64-setup.exe`
  - 8,688,441 字节（约 8.29 MiB），文件时间 2026-12-08T03:56:00.180Z
  - SHA-256 `9b0644afca65a77a7a08331d6ecb8eabf49cb7af7a32bfe090f4f6f32e6faf84`（替换本轮 11:38 的 `8cf0352d…`）
  - PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x014c`、`architecture=X86`、`bits=32`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=5`、`executable=true`（NSIS 自解压桩固定 32 位，属正常；载荷应用为 x64）
- 同轮裸 exe：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 12,501,504 字节，文件时间 2026-12-08T03:56:00.234Z，SHA-256 `340a3a92092f69de7b0a51e9e818ad41ca05333ae41154bda6145c52826bcc4f`
- 安装包内容核对（重新生成的本轮脚本 `release/nsis/x64/installer.nsi`，627,668 字节，mtime 2026-12-08T03:55:21.861Z）：`File` / `File /a` 指令 2,208 条；`hasRuntimeRes=true`、`hasHarness=true`，与 `bundle.resources` 一致。
- 未覆盖：未执行安装包静默安装/卸载冒烟，未启动安装后的 GUI；安装包未做代码签名。

## 2026-12-09 16:4x 本地 NSIS 安装包重打（本轮最新产物）

- 需求：生成 Windows 安装包。入口沿用 `desktop/package.json` 的 `build:windows:installer`（`build-full-local.mjs --bundles nsis`），在 `desktop/` 执行 `npm run build:windows:installer`，最终退出码 0，耗时 525,311 ms（约 8 分 45 秒；其中 tauri_build 405,121 ms、stage_desktop 116,378 ms）。
- 前两次尝试均失败并暴露了工作区未完成的重构（`desktop/src-tauri/src/lib.rs`、`dream_maintenance.rs` 处于未提交修改状态）：
  - 第 1 次：`error[E0433]: cannot find windows_proxy in crate` + `error[E0061]: 9 arguments but 8 supplied`（`dream_maintenance::start` 新增 `on_spawn` 参数）。重试时源码已包含 `mod windows_proxy;`（lib.rs:27）与 `on_spawn` 闭包（lib.rs:2719），确认为旧快照编译。
  - 第 2 次：`error[E0425]: cannot find value stdout_text`（lib.rs:3396）。
- 本轮修复（仅改动编译错误点，未改行为语义）：`BoundedLineTail` 增加 `#[derive(Clone)]`；`BoundedTaskOutput` 增加 `tail_text()` 从有界 tail 缓冲导出文本；监督器终态分支改用 `terminal_stdout_error(&stdout_output.tail_text())`。修复后 `lib.rs` digest `sha256:356848915ba2356c58cb104cb57fd33cc721e8d700add8f79dbef0efd2f2b440`。
- 前端由 `beforeBuildCommand` 本轮重建：`dist/index.html` 0.50 kB、`dist/assets/index-DAItpEu-.css` 92.01 kB（gzip 16.89 kB）、`dist/assets/index-Db88_9xe.js` 566.41 kB（gzip 187.04 kB，map 1,684.00 kB，90 个模块，440ms）。
- Rust：4 条警告，不影响构建 —— `ChildStdout` 未使用导入（lib.rs:11）、`runtime_process_is_active`（lib.rs:1233）与 `runtime_last_phase`（lib.rs:4882）为 dead_code，另有链接器 stdout 非 UTF-8。
- **安装包**：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/dda_0.1.0_x64-setup.exe`
  - 8,350,640 字节（约 7.96 MiB），disposition `GENERATED`
  - SHA-256 `bcafcaded811a2f8f4f8108cb52df6367ee421c40b37b02b0025b148708fe3af`
  - PE 头（`workspace.inspect_binary`）：`format=PE`、`mz=MZ`、`peSignature=PE`、`machineHex=0x014c`、`architecture=X86`、`bits=32`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=5`、`executable=true`（NSIS 自解压桩固定 32 位，属正常；载荷应用为 x64）
- 同轮裸 exe：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`
  - 12,222,464 字节（约 11.66 MiB），SHA-256 `cedae6e1d5a19d3ae02aa9dec8e93838bf297b7df2aaf978daf6e5a8a88296e4`
  - PE 头：`format=PE`、`machineHex=0x8664`、`architecture=X64`、`bits=64`、`subsystem=WINDOWS_GUI`、`dll=false`、`sectionCount=6`、`executable=true`
- staged 可运行目录：`C:\\Users\\User\\AppData\\Local\\dda\\desktop-builds\\build-x86_64-pc-windows-msvc-OliB89\\dda-desktop.exe`（构建脚本打印）。
- 目录内另有陈旧历史安装包，非本轮产物，请勿混用：`dda_0.1.0_arm64-setup.exe`（6,776,870 字节，`REUSED`）、`hmCodex_0.1.0_x64-setup.exe`（6,571,401 字节，`REUSED`）。
- 未覆盖：未执行安装包静默安装/卸载冒烟，未启动安装后的 GUI；安装包未做代码签名；未运行 `cargo test` 或前端测试套件。

## 第五十次编译（2026-12-25 11:09，裸 exe + staged runtime，本会话最新产物）

- 编译前检查：无 `dda-desktop` 进程占用 exe；**x64 原生绑定 `@tauri-apps/cli-win32-x64-msvc` 再次缺失**，用 `npm install --no-save --no-audit --no-fund --include=optional @tauri-apps/cli-win32-x64-msvc@2.11.4` 恢复（CLI 与绑定均为 2.11.4，`package.json` / `package-lock.json` 未改）。
- **首次两次编译因系统内存耗尽失败（非代码问题）**：`FATAL ERROR: Committing semi space failed / JavaScript heap out of memory`（npm 阶段）与 `failed to mmap ... libcore.rlib: 页面文件太小，无法完成操作 (os error 1455)`（cargo 阶段）。定位到两个 **Token Monitor** 进程（PID 8240 / 12448，`C:\Users\User\AppData\Local\Programs\Token Monitor\Token Monitor.exe`，12-21 启动）各占约 9.6 GB / 10.2 GB 私有内存，把 18 GB 内存 + 页面文件的 49.9 GB 提交上限顶到 49.1 GB。经用户确认后结束这两个进程，内存恢复（可用 RAM 8.5 GB，提交 24.3/43.3 GB），随后编译一次通过。
- 在 `desktop/` 执行 `npm run build:exe`，退出码 0，总耗时 4m42s（Vite 3.51s；Rust `Finished release profile` 4m10s，本轮全部 crate 重新编译，含 proc-macro2/serde/tauri 2.11.5 等）。
- 本轮源码改动量大（12-04 19:50 之后，186 个文件变动）：前端 `main.ts`、`styles.css`、`ui/mermaid-svg.ts`、`ui/markdown.ts`、`domain/task-diagnosis.ts`、`domain/approval-review.ts`、`services/desktopBridge.ts` 等；Rust `lib.rs`（12-25 09:48）；runtime 大量文件（`mermaid-compiler.mjs`、`memory-tools.mjs`、`context-compaction.mjs`、`runtime-safety-monitor.mjs`、`restricted-windows-executor.mjs`、`restricted-network-adapter.mjs`、`subagent-runtime.mjs`、`diagnosis-subagent.mjs`、`cli-error-diagnostics.mjs`、`task-diagnostics.mjs` 等）。
- 前端产物：`dist/assets/index-D-dsZbbJ.js`（751.59 kB，>500 kB 提示）、`dist/assets/index-DewqbB1B.css`（127.03 kB）；exe 内 grep 新 JS 命中 1、新 CSS 命中 1，旧版 `index-Bz-cnC9E.js` / `index-fX1-MtaC.css` 均为 0。
- 裸 exe（`--no-bundle` 产物）：`desktop\src-tauri\target\x86_64-pc-windows-msvc\release\dda-desktop.exe`
  - 16,917,504 字节，生成于 2026-12-25 11:09:11
  - PE Machine `0x8664`（x64），ProductName `dda`，FileVersion `0.1.14`，CompanyName `dda`
  - SHA-256 `141ed6b9160af5f933df17a82f010a2e6a2ef81ebd8ad4fe25c6fc433c1391d6`
  - 版本号观察：`package.json` 与 `tauri.conf.json` 均为 `0.1.14`（exe VersionInfo 取此值），`Cargo.toml` 仍为 `0.1.12`（cargo 输出 `Compiling dda-desktop v0.1.12`），未改动
- 含 runtime 的可运行版（推荐）：
  - staged 目录：`C:\Users\User\AppData\Local\dda\desktop-builds\build-x86_64-pc-windows-msvc-HRfquj\dda-desktop.exe`
  - staged exe SHA-256 `141ed6b…` 与裸 exe 完全一致
  - **全量递归比对**：`runtime/src` 下 214 个文件（`.mjs`/`.js`/`.json`）两侧 SHA-256 清单 diff 为空，`ALL_MATCH`（11:11 即时验证）
  - `%LOCALAPPDATA%\dda\desktop-builds\latest.json` 已指向该目录
- Rust 警告 3 条：`ChildStdout` 未使用导入（lib.rs:11）、`runtime_process_is_active`（lib.rs:1456）、`runtime_last_phase`（lib.rs:6027）dead_code，均不影响构建。
- 说明：本轮为裸 exe 路线（`--no-bundle`），未产出 NSIS 安装包；未启动 exe 做 GUI 冒烟。
