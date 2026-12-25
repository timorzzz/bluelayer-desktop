# 发布桌面 beta.10 五份真机测试安装包

- 记录编号 BL-20261225-46
- 北京时间 2026-12-25 22:49:57 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.10
- 基线 `0dee07bb4082627503a1105b40bafd3921f3f38a`

## 目的与范围

已发布 [v1.0.7-beta.10](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.10)，用于验证代理端口重启后保留的修复。标签指向以上源码基线，上一版安装包保留。仅更新 `README.md`、`docs/SHA256SUMS-1.0.7-beta.10.txt`、本记录及索引。

- [Windows、Ubuntu 和 macOS Intel 构建](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51796899494)及[打包记录](https://github.com/timorzzz/bluelayer-desktop/blob/48f24c2da8d8a2f4b6213e103599c47c9a9a5e90/docs/change-records/2026-12-25-desktop-beta10-packaging.md)。首轮 Apple 芯片任务排队取消，整轮显示失败，实际用于发布的其余四个作业均成功。
- [Apple 芯片原生补编](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51799294338)及[补编记录](https://github.com/timorzzz/bluelayer-desktop/blob/6351d459501d24577a08d41718f139323dacd513/docs/change-records/2026-12-25-desktop-beta10-arm64.md)。
- [发布与下载复验](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51802116104)及[发布流程记录](https://github.com/timorzzz/bluelayer-desktop/blob/1793151cfe51fb174f090bb9c8b887f0dbc03a5d/docs/change-records/2026-12-25-desktop-beta10-publication.md)。

## 验证结果

- 四个目标分别通过 `pnpm run typecheck` 和 `node --test scripts/tests/*.test.mjs` 的 149 项测试。运行库、内核和服务检查通过。
- Windows x64 双版静默安装及启动通过，产品版本均为 1.0.7-beta.10。普通版使用系统 WebView2，测试在干净 Windows 环境预置混合代理端口 7897 后冷启动，确认偏好仍为 7897，且 127.0.0.1 的该端口完成 SOCKS5 握手。未模拟用户在图形界面修改端口的全过程，未通过此握手访问外网。
- 内置版核对 Microsoft WebView2 133.0.3065.92 签名和 168 个文件，启动后确认使用随包安装的浏览器和渲染进程。
- macOS Apple 芯片和 Intel 版均通过 DMG 挂载、签名、启动窗口及 WebKit 模拟面板回归。均为本地测试签名，未经 Apple 公证。
- Ubuntu 22.04 amd64 干净安装、依赖检查和桌面用户启动通过，主程序最高 GLIBC 需求为 2.35。
- 已核对构建来源、版本、标签、预发布状态、附件数量和大小。公开下载的五个安装包通过 `sha256sum -c`，清单通过 `cmp`，仓库清单与发布附件的 SHA-256 一致。

## 回退

使用 `git log --grep="Change-Record: BL-20261225-46"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
