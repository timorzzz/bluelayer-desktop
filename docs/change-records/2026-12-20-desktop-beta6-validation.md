# 桌面 beta.6 三端源码验证结果

记录编号 `BL-20261220-15`，北京时间 `2026-12-20 04:38:10 +08:00`。应用版本 `1.0.7-beta.6`，基线 `fae0bb54c7337177745c17675b984c46df11538e`。

## 范围与目的

本记录汇总 BL-20261220-10 至 BL-20261220-14 的三端源码验证结果。只增加验证文档和索引。[已验证的源码](https://github.com/timorzzz/bluelayer-desktop/commit/fae0bb54c7337177745c17675b984c46df11538e) 已同步到 main。没有创建安装包、版本标签或发布页。beta.5 保持原状。

## 验证结果

[完整原生工作流](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50536141412)和[主分支检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50536791660)均通过。各环境通过 `pnpm run typecheck` 及 `node --test scripts/tests/*.test.mjs`，共 114 项前端用例。

| 环境 | 真实内核 | 原生结果 |
| --- | --- | --- |
| [Windows Server 2022 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50536141412/job/155933408186) | 稳定版和 Alpha 版均通过 | 桌面测试程序补入 Tauri 公共控件清单后通过，正式应用清单未改 |
| [macOS 15 Apple Silicon](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50536141412/job/155933408231) | 稳定版和 Alpha 版均通过 | 包括服务监听、守护重启和内存历史记录 |
| [Ubuntu 22.04 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50536141412/job/155933407960) | 稳定版和 Alpha 版均通过 | 包括服务监听、守护重启和内存历史记录 |

- `node scripts/verify-memory-core.mjs` 使用经过 SHA-256 校验的 beta.5 内核和合成配置。三端均确认 stdin 校验和启动、本地 IPC 热更新、拒绝损坏的更新并保留原配置，隔离目录中未出现 YAML。
- `cargo test --locked -p bluelayer-core-snapshot --lib` 和真实 IPC 用例通过。`bash packaging/check-target.sh` 验证平台、服务及代理模式。实际回环流量经过测试代理，重启后通过内存恢复手选线路，目录内检查未发现测试节点名和分组名。需要真实内核的测试独立执行。
- 三端分别通过 27 项定向桌面 Rust 测试，包含内存配置、标准输入、备份过滤、旧文件迁移、手选线路恢复条件、双内核换端口和清空线路，以及面板回归。工作流未执行安装包构建命令。

## 运行边界

完全退出客户端后，下次启动必须联网重新获取订阅。为兼容只在登录响应返回订阅地址的面板，加密会话仍保存登录所需字段和地址。普通端口和模式设置、选择偏好摘要及公共地理资源可持久化。私有提供器必须可安全转为内联内容，不支持的私有 MRS、文件型或非 HTTPS 来源会被拒绝，已有有效配置可继续使用。

验证范围是应用和内核的主动写盘行为。未改写历史备份，不覆盖系统交换区、休眠文件或崩溃转储。未使用真实账号、真实订阅及付款，未在 Windows 7 或 Intel Mac 设备上做安装或界面验收。将来打包需从 beta.6 源码构建匹配的服务程序。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-15"` 定位提交，执行 `git revert <提交号>`，不改写共享历史。此次提交仅增加验证记录，回退记录不会改变客户端。
