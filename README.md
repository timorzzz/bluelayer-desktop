# Bluelayer 客户端

Windows、macOS 和 Ubuntu 共用这个仓库的 `main` 分支。当前维护基线为 `v1.0.7-beta.4`，三个平台均已由维护者确认运行稳定。

## Android 手机和电视

本分支维护手机版 0.2.6（Android 10+）和 TV 版 0.2.4（Android 7+）。源码、构建命令和发布签名配置见 [Android 维护说明](android/README.md)。每次涉及 Android 源码或工作流的推送都会触发 [GitHub Actions 构建](https://github.com/timorzzz/bluelayer-desktop/actions?query=workflow%3A%22Build+Android+phone+and+TV%22+branch%3Aandroid)。

## 安装包

从[本版本的 Releases 页面](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.4)下载。私有仓库需要使用有访问权限的 GitHub 账号登录。

| 平台 | 选择的安装包 |
| --- | --- |
| Windows x64 | `Bluelayer_1.0.7-beta.4_x64-setup.exe` |
| macOS Apple 芯片 | `Bluelayer_1.0.7-beta.4_arm64.dmg` |
| macOS Intel | `Bluelayer_1.0.7-beta.4_x86_64.dmg` |
| Ubuntu amd64 | `Bluelayer_1.0.7-beta.4-1ubuntu22.04.1_amd64.deb` |

Ubuntu 包以 22.04 的 glibc 2.35 为构建基线。在安装包所在目录运行 `sudo apt install ./Bluelayer_1.0.7-beta.4-1ubuntu22.04.1_amd64.deb`。两个 DMG 均为本地测试签名。四个文件的 SHA-256 见[校验清单](docs/SHA256SUMS-1.0.7-beta.4.txt)。

## 开发与打包

- `src/` 是共用桌面界面，`src-tauri/` 和 `crates/` 包含系统代理、虚拟网卡、服务和内核集成代码。
- 开发环境使用 Node.js 24、`package.json` 指定的 pnpm 和 Rust 1.91.0。运行 `pnpm install --frozen-lockfile` 安装前端依赖，运行 `node --test scripts/tests/*.test.mjs` 执行回归测试。
- 在 **Actions** 中选择 **Build Windows x64 installer**、**Build macOS DMG** 或 **Build Ubuntu amd64 DEB**，点击 **Run workflow** 并选择分支。macOS 在两种原生架构上分别构建。Ubuntu 使用 22.04 构建并检查实际 ELF 依赖，随后安装和启动客户端。
- 各工作流将安装包和校验文件保存到本次运行的 Artifacts。验收通过后，在本仓库为对应提交创建版本标签并发布到 Releases。
- 后续修复和功能更新提交到本仓库，按 [AGENTS.md](AGENTS.md) 更新[开发记录](docs/change-records/README.md)。
