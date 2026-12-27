# 发布桌面 beta.11 五份真机测试安装包

- 记录编号 BL-20261227-60
- 北京时间 2026-12-27 23:10:35 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `60a4a4fb1f1e736ee98375df292a40b747868a69`

## 目的与范围

已发布 [v1.0.7-beta.11](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.11)，标签指向以上已验证的源码，保留之前的版本。主分支仅更新 README.md、Changelog.md 的发布状态、docs/SHA256SUMS-1.0.7-beta.11.txt 及本记录与索引。构建和验收脚本可在[打包分支](https://github.com/timorzzz/bluelayer-desktop/tree/04584c2fcfb08d14c5a2a4407c7194e56dbff7d3)查阅，对应 BL-20261227-56 至 BL-20261227-59。

## 已验证

- [构建任务](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52123505508) 共 5 个作业通过。四个目标的类型检查及 163 项脚本测试均通过。内置 WebView2 版验证 Microsoft 签名和 168 个运行时文件，确认实际使用包内的 WebView2 133.0.3065.92 x64 运行。
- [Windows 成品验收](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52126814504) 三项通过。双版分别安装到 D 盘，首次安装未启用服务。启用后保留数据卸载，再次安装自动回到 Program Files，后台服务恢复。稳定和 Alpha 内核均通过虚拟网卡 Up、7897 的 SOCKS5 握手、内存配置同步和端口释放。主动移除服务后重装保持关闭。普通版还验证了系统 WebView2 和预置 7897 后的冷启动。
- 两份 macOS DMG 在各自架构下通过挂载、签名检查、启动和模拟面板 WebKit 验收，使用本地测试签名，未经 Apple 公证。Ubuntu 22.04 amd64 在干净环境中安装成功，桌面用户启动后显示 800 × 580 窗口，主程序最高 GLIBC 需求为 2.35。
- [发布及下载复验](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52127796261) 成功。已核对源码标签、预发布状态、五份成品和校验文件的大小及哈希。公开链接下载的五份文件逐一通过 sha256sum -c，仓库清单与发布清单的 SHA-256 一致。

## 验证范围

Windows 使用隔离的管理员测试主机和受限测试网段，尚需在普通权限的用户电脑上验证实际线路和外网流量。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-60"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
