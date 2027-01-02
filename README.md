# Bluelayer 桌面客户端

Windows、macOS 和 Ubuntu 共用这个仓库的 `main` 分支。当前测试版为 `v1.0.7-beta.12`。`v1.0.7-beta.4` 已由维护者确认在三个平台运行稳定。

## 1.0.7-beta.12 测试安装包

[桌面延迟测试](docs/desktop-latency.md)改为 Cloudflare 和 Google 双地址 HTTPS 204 校验，每条线路取有效最低值，失败最多补测一次。

Windows 在设置的虚拟网卡模式旁显示卸载图标。服务停止时仍可卸载，未安装时图标置灰。卸载只移除 Bluelayer 后台服务，保留共享的 Wintun 驱动。

升级前请从托盘完全退出旧客户端。请从[测试版 Releases 页面](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.12)下载。

| 平台 | 选择的安装包 |
| --- | --- |
| Windows x64 普通版 | [Bluelayer_1.0.7-beta.12_x64-setup.exe](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.12/Bluelayer_1.0.7-beta.12_x64-setup.exe) |
| Windows x64 内置 WebView2 版 | [Bluelayer_1.0.7-beta.12_x64_fixed_webview2-setup.exe](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.12/Bluelayer_1.0.7-beta.12_x64_fixed_webview2-setup.exe) |
| macOS Apple 芯片 | [Bluelayer_1.0.7-beta.12_arm64.dmg](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.12/Bluelayer_1.0.7-beta.12_arm64.dmg) |
| macOS Intel | [Bluelayer_1.0.7-beta.12_x86_64.dmg](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.12/Bluelayer_1.0.7-beta.12_x86_64.dmg) |
| Ubuntu amd64 | [Bluelayer_1.0.7-beta.12-1ubuntu22.04.1_amd64.deb](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.12/Bluelayer_1.0.7-beta.12-1ubuntu22.04.1_amd64.deb) |

Windows 两个安装包任选其一。普通版使用系统 WebView2，如本机缺少运行时，可能需要联网安装。内置版自带 WebView2 133.0.3065.92 x64。

Ubuntu 包以 22.04 的 glibc 2.35 为构建基线。在安装包所在目录运行 `sudo apt install ./Bluelayer_1.0.7-beta.12-1ubuntu22.04.1_amd64.deb`。两个 DMG 均为本地测试签名，未经 Apple 公证。

五个文件的 SHA-256 见[校验清单](docs/SHA256SUMS-1.0.7-beta.12.txt)。[上一版 beta.11 安装包](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.11)继续保留。

## 开发与打包

- `src/` 是共用桌面界面，`src-tauri/` 和 `crates/` 包含系统代理、虚拟网卡、服务和内核集成代码。
- 开发环境使用 Node.js 24、`package.json` 指定的 pnpm 和 Rust 1.91.0。运行 `pnpm install --frozen-lockfile` 安装前端依赖，运行 `node --test scripts/tests/*.test.mjs` 执行回归测试。
- 在 **Actions** 中选择 **Build Windows x64 installer**、**Build macOS DMG** 或 **Build Ubuntu amd64 DEB**，点击 **Run workflow** 并选择分支。macOS 在两种原生架构上分别构建。Ubuntu 使用 22.04 构建并检查实际 ELF 依赖，随后安装和启动客户端。
- 各工作流将安装包和校验文件保存到本次运行的 Artifacts。验收通过后，在本仓库为对应提交创建版本标签并发布到 Releases。
- 后续修复和功能更新提交到本仓库，按 [AGENTS.md](AGENTS.md) 更新[开发记录](docs/change-records/README.md)。
