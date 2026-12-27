# 独立验证 Windows 自定义安装目录卸载后改回默认目录

- 记录编号 BL-20261227-R01
- 北京时间 2026-12-27 22:08:21 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.9
- 基线 `5d5a3a365622e194791f574eba746332ef946d09`

## 背景与范围

根据自定义安装位置、启用虚拟网卡、卸载、默认位置重装的反馈，在独立测试分支中运行 beta.9 两种 Windows 安装程序。只修改 `.github/workflows/windows-reinstall-tun.yml`、`scripts/tests/windows-reinstall-tun.ps1`、`crates/clash-verge-service-ipc/tests/windows_tun.rs` 及记录，不改主分支、客户端或安装包。

## 测试方法

仅在全新 GitHub 托管 Windows 运行器校验安装包散列后静默安装。使用已发布服务安装工具注册服务，复用生产 IPC 客户端和合成配置验证两内核网卡、端口握手与释放。按默认保留用户数据卸载，之后明确选择 Program Files 的默认位置，检查是否自动恢复服务及再次启用结果。无需账号和真实线路。

## 验证

工作流 YAML 解析、Rust 格式和差异检查通过。测试结果见该分支对应的 Windows TUN reinstall regression 作业。此测试不覆盖用户电脑的实际硬件驱动、UAC 交互或第三方软件。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-R01"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
