# Windows 虚拟网卡权限、服务接管和退出时的清理

- 记录编号 BL-20261227-49
- 北京时间 2026-12-27 21:37:44 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `e5bae9405a3042e260ef64872415baa7f1c91ac5`

## 背景

用户的 Windows beta.9 客户端以 Sidecar 启动，开启虚拟网卡时 PUT 等待约 15 秒，随后重复启动候选内核并回退。最后一次在重载中退出，停止内核等待 2 秒后超时。没有当时的驱动日志，无法断定用户机器的实际权限或设备异常。beta.9 和 beta.10 在此处的重载代码一致。

## 改动范围

- `src-tauri/src/core/manager/{config,lifecycle,mod,switch,windows_tun}.rs`、`core/service.rs`、`config/config.rs`、`utils/resolve/mod.rs` 和 `feat/config.rs` 调整 Windows 启动及切换。普通用户开启前核对后台服务握手和版本，需要时先从 Sidecar 交给服务。缺少可用服务时不停止原内核，不由开关静默提权或安装服务。管理员保留直接启动能力。
- `crates/bluelayer-core-snapshot/src/lib.rs` 提供按调用指定的重载时限。仅 Windows 开启网卡给予 50 秒创建设备窗口，超时后仍回读验证。首次开启失败直接恢复已提交配置和原内核模式，保留线路选择。诊断仅记录阶段、耗时及固定的错误分类。订阅与运行配置继续在内存传递。
- `core/handle.rs` 和 `feat/window.rs` 让退出中断等待，避免把未确认的网卡状态带到下次启动。停止失败不再记作成功，服务启动中退出为 RPC 留出时间。共用退出代码在各平台核验。
- `src/hooks/use-tun-mode.ts`、`src/pages/home.tsx`、`src/components/shared/proxy-control-switches.tsx` 和 `scripts/tests/tun-permissions.test.mjs` 补充 Windows 操作提示与交互用例。Windows 系统代理保持独立，非 Windows 开关策略不变。
- 同步 package.json、Cargo.lock、src-tauri/Cargo.toml、tauri.conf.json、README 和 Changelog。扩展 `.github/workflows/verify-beta6.yml` 源码回归矩阵和临时 Windows 虚拟网卡验证。

## 验证

- [原 beta.9 安装包](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52116310543) 和 [原 beta.10 安装包](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52116134642) 的双内核在临时管理员 Windows 主机测试通过。每个内核各开启及关闭两轮，系统网卡开启为 Up，混合端口保持 7897。未在该环境复现用户设备的驱动超时。
- 本地 `node --test scripts/tests/*.test.mjs` 155 项通过，独立编译退出信号用例 4 项通过，Rust 格式、工作流解析与 `git diff --check` 通过。
- 完整桌面原生编译与回归待 CI。Windows 普通用户安装服务、设备驱动及实际流量仍需真机测试。未生成或替换安装包。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-49"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
