# 验证 Windows 普通版并发布桌面 beta.10 预发布版

- 记录编号 BL-20261225-45
- 北京时间 2026-12-25 22:47:20 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.10
- 基线 `6351d459501d24577a08d41718f139323dacd513`

## 目的与范围

本次在打包分支增加 `.github/workflows/publish-beta10.yml`、本记录及索引。使用[首轮构建](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51796899494)的 Windows 两份安装包、macOS Intel 和 Ubuntu 安装包，以及[Apple 芯片补编](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51799294338)的 DMG。

首轮任务中 macOS arm64 排队后取消，整轮标记为失败。发布前检查精确的构建分支、提交和工作流，要求首轮四项交付相关任务成功、被取消的任务只限未开始执行的 arm64，且其补编成功。对比源码与构建分支差异，核对五个文件的 SHA-256 和 Ubuntu 包内版本。Windows 普通版将在干净环境静默安装，预置 7897 后检查系统 WebView2、已保存端口和本地 SOCKS5 握手。全部通过后按源码 `0dee07bb4082627503a1105b40bafd3921f3f38a` 创建预发布并回下载复核。

## 已执行验证

- 四个目标的 `pnpm run typecheck` 和各 149 项前端回归、内核及服务检查均通过。
- Windows 普通版已解包检查。内置版已静默安装，客户端版本 1.0.7-beta.10，固定版 WebView2 133.0.3065.92 通过签名及 168 个文件比对，实际浏览器及渲染进程验证通过。
- 两份 DMG 均通过原生架构、打包、挂载、签名、启动和 WebKit 回归。Ubuntu 22.04 干净安装及桌面启动通过，主程序最高 GLIBC 需求为 2.35。
- 发布 YAML、任务依赖和脚本 `bash -n` 检查通过。将首轮实际任务状态输入 `jq` 验证，逐项改为失败时均被拒绝。普通版安装和正式上传结果另行记录。

## 回退

使用 `git log --grep="Change-Record: BL-20261225-45"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
