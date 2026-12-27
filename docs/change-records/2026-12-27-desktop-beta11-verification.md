# 记录 Windows 虚拟网卡与桌面四目标验证结果

- 记录编号 BL-20261227-51
- 北京时间 2026-12-27 22:00:27 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `48647b49aa13d1fbf6692b857d883f2b78370853`

## 范围和结论

记录 BL-20261227-47 至 BL-20261227-50 的验证结果。本次只修改本记录和记录索引，未变更桌面客户端、Android、安装包、标签或已有发布文件。原反馈日志显示的客户端为 beta.9。已在 main 合入 beta.11 源码。

## 已验证

- [Windows、Ubuntu 22.04、macOS Intel 和 Apple 芯片的源码验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52116790383) 对应 `c9c0b5f891f268727885d798cda50aebcc0e6bca`。各目标 `pnpm run typecheck`、`node --test scripts/tests/*.test.mjs` 的 155 项测试通过。原生内存配置、面板、退出、服务预检和切换等选定测试在 Windows 通过 55 项，另外三个目标各 54 项。Windows 额外使用真实双内核和独立命名管道检查网卡状态及无服务时的拦截。退出信号测试模拟重载持锁和并发停止。
- [beta.9 安装包](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52116310543) 与 [beta.10 安装包](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52116134642) 经 SHA-256 校验后提取，`node scripts/tests/windows-tun-smoke.mjs` 在临时管理员主机为各版的两个内核各开关两轮。beta.9 稳定版开启耗时 683 和 307 毫秒，Alpha 版为 1774 和 2170 毫秒，系统网卡开启后均为 Up。
- [beta.9 服务进程验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52117069637) 使用 `cargo test --locked -p clash_verge_service_ipc --features client --test windows_tun`，核对后台服务版本、内存配置、双内核 TUN 网卡、7897 的 SOCKS 握手、配置同步、停止和端口释放，均通过。测试以独立进程运行包内服务程序，未注册系统服务。
- [main 检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52119290832) 的 155 项脚本测试和类型检查通过。

## 尚待验证

没有用户机器上的内核驱动日志。未在测试主机复现原始 15 秒卡顿，不能由 Sidecar 日志判定电脑是否具备管理员权限。普通用户接管决策通过注入服务结果测试，仍需在实际 Windows 桌面确认安装服务、普通权限运行、开关网卡及真实流量。若再次失败，可基于新增的 `[TunDiag]` 固定分类区分权限、设备冲突、超时和回退结果。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-51"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
