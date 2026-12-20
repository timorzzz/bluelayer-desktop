# 发布桌面 beta.7 五份真机测试安装包

记录编号 BL-20261220-29，北京时间 2026-12-20 16:55:43 +08:00。应用版本 1.0.7-beta.7，基线 1508415c1386d2b8df0298b7eb5ab6361b8fface。

## 发布

[Bluelayer 1.0.7-beta.7](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.7) 已作为预发布版公开。标签指向基线提交，包含轻量模式恢复和开发者工具开关修复。打包分支为 `packaging/desktop-1.0.7-beta.7`，构建提交 `cf2d3f0a8b2ba0cb7692926641c3cec3026a4608`，发布提交 `ccb7be3e7e046de8e1d0c89b29d8316c37c9efed`。

本次仅更新 `README.md`、`docs/SHA256SUMS-1.0.7-beta.7.txt` 及变更记录和索引。旧版发布文件均保留。

## 构建和安装验证

[打包工作流](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50601276045) 与 [发布工作流](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50604326551) 均已通过。四个编译目标各通过 125 项前端测试、类型检查和开发者工具依赖检查。本次未用真实用户凭据运行安装测试。

- Windows x64 普通版在 Windows Server 2025 安装后调用系统 WebView2 并正常响应。内置版在 Windows Server 2022 核验 Microsoft 133.0.3065.92 x64 的签名，比较 168 个运行库文件，安装后确认浏览器与渲染进程来自应用目录。两版均核对服务程序。未验证 Windows 7。
- macOS 15 的 Apple Silicon 和 Intel 运行器分别完成原生构建、镜像挂载、架构与签名校验、启动检查。WebKit 模拟面板与按键事件，配合实际内核测试线路切换、重启恢复、无订阅 YAML 残留。DMG 为本地测试签名，未经 Apple 公证。
- Ubuntu 22.04 amd64 在干净容器安装 DEB 后通过依赖检查，在虚拟桌面确认主窗口可见。主程序最高依赖 GLIBC_2.35。
- 真机仍需核实轻量模式多次唤醒、系统级 F12 操作，以及不同版本操作系统下的安装与联网体验。

## 下载校验

工作流对比应用源码与安装包生成时的校验值，发布后用 curl 从六个公开链接取回文件，并执行 `sha256sum -c` 和清单比对。再次核对 GitHub 的文件状态、SHA-256、版本标签和主分支校验清单。旧版三个 Release 的 19 份文件的编号、名称、大小及摘要均未变动。

| 文件 | 字节 |
| --- | ---: |
| [Bluelayer_1.0.7-beta.7-1ubuntu22.04.1_amd64.deb](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.7/Bluelayer_1.0.7-beta.7-1ubuntu22.04.1_amd64.deb) | 51058884 |
| [Bluelayer_1.0.7-beta.7_arm64.dmg](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.7/Bluelayer_1.0.7-beta.7_arm64.dmg) | 67578539 |
| [Bluelayer_1.0.7-beta.7_x64-setup.exe](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.7/Bluelayer_1.0.7-beta.7_x64-setup.exe) | 51520604 |
| [Bluelayer_1.0.7-beta.7_x64_fixed_webview2-setup.exe](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.7/Bluelayer_1.0.7-beta.7_x64_fixed_webview2-setup.exe) | 241508274 |
| [Bluelayer_1.0.7-beta.7_x86_64.dmg](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.7/Bluelayer_1.0.7-beta.7_x86_64.dmg) | 72299263 |
| [SHA256SUMS-1.0.7-beta.7.txt](https://github.com/timorzzz/bluelayer-desktop/releases/download/v1.0.7-beta.7/SHA256SUMS-1.0.7-beta.7.txt) | 534 |

回滚文档不会撤销已发布的版本或标签。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-29"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
