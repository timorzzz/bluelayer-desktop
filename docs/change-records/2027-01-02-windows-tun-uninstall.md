# Windows 设置页按服务注册状态提供虚拟网卡卸载入口

- 记录编号 BL-20270102-61
- 北京时间 2027-01-02 14:14:35 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11 后续源码（未发布）
- 基线 `2f4085cb3ef3e9cdcb95defff657f1c0d4c339ab`

## 原因与改动

过去只有 IPC 握手成功才显示卸载图标。Windows 已注册但停止的服务没有可用管道，管理员也可不依赖服务直接启用虚拟网卡。

- Windows 普通版和内置 WebView2 版在设置的虚拟网卡行显示垃圾桶。打开设置时只读查询本机 SCM 中的 Bluelayer 服务，停止状态仍可卸载，未安装时置灰并解释原因。启用 TUN 仍根据管理员权限或可用性判断。
- 确认后如有需要先关闭 TUN，后端再次检查运行配置。服务承载内核时先记下手选线路，确认停核并用内存配置启动普通内核，尝试恢复线路。启动失败先尝试恢复原内核，取消卸载。原本使用普通内核时保持运行。
- 复用受保护目录下的无参数卸载助手和主动卸载标记，保留共享 Wintun。应用内取消不做变更。系统提权被拒绝时报告错误并重新查询状态，已关闭的 TUN 不自动重启。
- macOS 和 Ubuntu 延续原有入口和停核、移除、重启步骤。未调整延迟测试或发布版本。

## 范围与验证

涉及 src/components/shared/proxy-control-switches.tsx、src/hooks/use-service-uninstaller.ts、src/services/cmds.ts、src-tauri/src 的命令注册、服务及内核管理、crates/clash-verge-service-ipc 的注册检查与 Windows 测试、scripts/tests、.github/workflows/windows-service-recovery.yml 和 Changelog.md。

- 本地 `node --test scripts/tests/*.test.mjs` 通过 170 项。新增用例模拟桌面界面和原生命令，覆盖停止状态、重复点击、关闭网卡、取消、失败及其他平台原有顺序。
- 改动的 Rust 文件通过 `rustfmt --edition 2024 --config skip_children=true --check`。本地 `git diff --check` 通过。
- Windows CI 待检查真实注册、停止与主动卸载、升级恢复策略、双内核、类型检查和 Rust 编译。图形界面与系统提权交互待真机验证。

## 回退

通过 `git log --grep="Change-Record: BL-20270102-61"` 定位提交，使用 `git revert` 回退，保留其他改动及已发布标签。
