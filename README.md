# Bluelayer 桌面客户端

Windows、macOS 和 Ubuntu 共用这个仓库的 `main` 分支。当前测试版为 `v1.0.7-beta.13`。`v1.0.7-beta.4` 已由维护者确认在三个平台运行稳定。

## 1.0.7-beta.13 测试安装包

Windows 两个安装包都能在升级时保留已安装的后台服务。卸载时等待系统完成删除，避免服务已删除却提示失败。管理员可直接使用虚拟网卡，服务未安装时可点击扳手安装。已经手动卸载的服务不会被强制装回，卸载服务会保留共享的 Wintun 驱动。

macOS 与 Ubuntu 支持卸载已停止的服务，重复卸载按实际状态确认。Ubuntu 从此版开始区分更新和移除。从 beta.12 或更早版本升级时，旧包会先运行旧的卸载脚本。若需保留已启用的服务，请按[发布页](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.13)中的步骤，使用[升级脚本](https://github.com/timorzzz/bluelayer-desktop/blob/v1.0.7-beta.13/packaging/ubuntu/upgrade.sh)。直接覆盖后服务缺失时，可在设置中点扳手重新安装。

升级前请从托盘完全退出旧客户端。请从[测试版 Releases 页面](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.13)下载。

| 平台 | 选择的安装包 |
| --- | --- |
| Windows x64 普通版 | [Bluelayer_1.0.7-beta.13_x64-setup.exe](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.13/Bluelayer_1.0.7-beta.13_x64-setup.exe) |
| Windows x64 内置 WebView2 版 | [Bluelayer_1.0.7-beta.13_x64_fixed_webview2-setup.exe](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.13/Bluelayer_1.0.7-beta.13_x64_fixed_webview2-setup.exe) |
| macOS Apple 芯片 | [Bluelayer_1.0.7-beta.13_arm64.dmg](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.13/Bluelayer_1.0.7-beta.13_arm64.dmg) |
| macOS Intel | [Bluelayer_1.0.7-beta.13_x86_64.dmg](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.13/Bluelayer_1.0.7-beta.13_x86_64.dmg) |
| Ubuntu amd64 | [Bluelayer_1.0.7-beta.13-1ubuntu22.04.1_amd64.deb](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.13/Bluelayer_1.0.7-beta.13-1ubuntu22.04.1_amd64.deb) |

Windows 两个安装包任选其一。普通版使用系统 WebView2，如本机缺少运行时，可能需要联网安装。内置版自带 WebView2 133.0.3065.92 x64。

Ubuntu 包以 22.04 的 glibc 2.35 为构建基线。全新安装时在下载目录运行 `sudo apt install ./Bluelayer_1.0.7-beta.13-1ubuntu22.04.1_amd64.deb`。两个 DMG 均为本地测试签名，未经 Apple 公证。

五个文件的 SHA-256 见[校验清单](docs/SHA256SUMS-1.0.7-beta.13.txt)。[上一版 beta.12 安装包](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.12)继续保留。

## 开发与打包

- [桌面延迟测试流程](docs/desktop-latency.md)包含双地址 HTTPS 204 校验、补测和并发规则。
- `src/` 是共用桌面界面，`src-tauri/` 和 `crates/` 包含系统代理、虚拟网卡、服务和内核集成代码。
- 开发环境使用 Node.js 24、`package.json` 指定的 pnpm 和 Rust 1.91.0。运行 `pnpm install --frozen-lockfile` 安装前端依赖，运行 `node --test scripts/tests/*.test.mjs` 执行回归测试。
- 在 **Actions** 中选择 **Build Windows x64 installer**、**Build macOS DMG** 或 **Build Ubuntu amd64 DEB**，点击 **Run workflow** 并选择分支。macOS 在两种原生架构上分别构建。Ubuntu 使用 22.04 构建并检查实际 ELF 依赖，随后安装和启动客户端。
- 各工作流将安装包和校验文件保存到本次运行的 Artifacts。验收通过后，在本仓库为对应提交创建版本标签并发布到 Releases。
- 后续修复和功能更新提交到本仓库，按 [AGENTS.md](AGENTS.md) 更新[开发记录](docs/change-records/README.md)。
