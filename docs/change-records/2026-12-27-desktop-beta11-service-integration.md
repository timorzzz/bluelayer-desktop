# 验证 Windows 安装包内服务接管双内核

- 记录编号 BL-20261227-50
- 北京时间 2026-12-27 21:40:06 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `c9c0b5f891f268727885d798cda50aebcc0e6bca`

## 范围

补充 `crates/clash-verge-service-ipc/tests/windows_tun.rs` 和 `.github/workflows/windows-tun.yml`。仅在 GitHub 临时 Windows 运行器上运行，确认无现有服务后，以独立进程模式运行 beta.9 包内的服务程序。使用项目 IPC 库核对服务版本，传递无外部线路的内存配置，分别检查两个内核的网卡状态、7897 端口 SOCKS 握手和停止后的端口释放。网卡路由限定为测试网段，不注册服务。

## 验证

工作流 YAML、rustfmt、`git diff --check` 已通过。实际执行结果待 Windows 任务完成。测试服务进程运行在管理员环境下，用户电脑的权限、服务安装和驱动状况仍待确认。未修改生产代码。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-50"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
