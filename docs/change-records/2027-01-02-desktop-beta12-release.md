# 发布桌面 beta.12 五份真机测试安装包

- 记录编号 BL-20270102-70
- 北京时间 2027-01-02 15:54:48 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12
- 基线 82288a3eb387c045db7a18af9d32ca4857d1bd3c

## 目的与范围

以 82288a3eb387c045db7a18af9d32ca4857d1bd3c 为源码标签发布 [v1.0.7-beta.12](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.12)，旧版保留。本次主分支提交只更新 README.md、Changelog.md、docs/SHA256SUMS-1.0.7-beta.12.txt、本记录和索引。[打包与验收分支](https://github.com/timorzzz/bluelayer-desktop/tree/0fba10ba7a7e1189ed226cd1ba94e0618752646c)保留 BL-20270102-67 至 BL-20270102-69 的专用脚本和流程。

## 验证结果

- [全部构建及 Ubuntu 安装](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53265303330)五项通过。四个目标均通过类型检查、189 项前端测试、实际打包用稳定及 Alpha 内核的 HTTPS 204 回环测试和服务检查。Ubuntu 22.04 amd64 干净环境安装通过，桌面用户启动后显示 800 × 580 主窗口。主程序最高 GLIBC 依赖为 2.35。
- macOS Apple 芯片和 Intel 两份 DMG 均通过挂载、签名、启动和模拟面板 WebKit 测试，覆盖登录、组选择、模式切换及重启恢复。两份 DMG 使用本地测试签名，未经 Apple 公证。
- Windows 普通版使用系统 WebView2。内置版校验 Microsoft 签名和 168 个固定运行时文件，并验证包内 133.0.3065.92 x64 实际运行。[Windows 成品验收](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53267718360)三项通过。两版均验证自定义目录安装、保留数据卸载、重装回默认目录、已启用服务恢复、手动移除后保持关闭，以及双内核 TUN 启动、SOCKS5、配置同步和端口释放。普通版还验证了冷启动保留 7897。
- [预发布与公开下载复验](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53268682076)通过。已核对源码标签、五个安装包和校验文件的名称、大小、公开链接及 SHA-256，重新下载的所有文件与发布源一致。仓库内的校验清单和发布清单哈希相同。

## 验证范围

在托管环境中执行，Windows 服务测试使用隔离的管理员主机。真实订阅、实际线路延迟、普通用户权限和不同系统环境的体验待真机确认。

## 回退

通过 git log --grep='BL-20270102-70' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
