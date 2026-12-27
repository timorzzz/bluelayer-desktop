# Windows 安装程序恢复已选用的虚拟网卡服务

- 记录编号 BL-20261227-53
- 北京时间 2026-12-27 22:20:00 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `74fe2e57cabec82b4881ffd82682bbedab770fff`

## 原因与行为

旧版保留数据卸载后会移除服务注册，重装只能尝试启动存在的服务。Windows 普通版和固定 WebView2 版共用同一 NSIS 模板。新流程在替换服务前记录意愿、停止旧实例，文件就绪后修复路径或注册服务，检查运行状态和 IPC 版本。未成功时安装程序报告错误并保留重试意愿。

- 服务和助手从安装资源直接提取到系统 Common Files 下的 Bluelayer/DesktopService 目录。注册表 HKLM 的独立 RestoreService 值记录是否应恢复。保留数据时保留选择，设置中主动卸载或删除应用数据时记录关闭。
- 仅在没有记录和服务时，检查当前用户旧 service-bin 的两个文件是否匹配 beta.9 或 beta.10 原始 SHA-256 组合。不运行旧目录下的文件。旧版无法区分主动卸载且留下同一文件对的情况。跨 Windows 用户提权也可能无法定位原用户目录。
- 不改变 UI、订阅、线路、代理、端口、TUN 开关策略以及其他平台安装流程。

## 范围与验证

涉及 src-tauri/packages/windows/installer.nsi、src-tauri/src/core/service.rs、crates/clash-verge-service-ipc 的 Windows 服务管理与测试、Cargo 依赖、Changelog.md、scripts/tests 及 .github/workflows/windows-service-recovery.yml。

- [旧包核对](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52121140837) 四组原包均校验成功。两种安装模式的同版本服务文件相同。
- 本地 node --test scripts/tests/*.test.mjs 通过 163 项。rustfmt --check、YAML 与 TOML 解析通过。
- 待在 Windows 运行服务注册、升级、卸载、真实双内核网卡回归和桌面原生测试，在 Linux 做 NSIS 安全预处理。本次只做源码验证，不制作或发布安装包。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-53"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
