# 发布桌面 beta.6 五份真机测试安装包

记录编号 BL-20261220-20，北京时间 2026-12-20 14:01:57 +08:00。应用版本 1.0.7-beta.6，基线 5823aad2de96a189731b83d9f20c8f4ae4f974a2。

## 目的和改动范围

[桌面预发布](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.6)提供 Windows x64 普通版与内置 WebView2 版、macOS arm64 与 Intel 版、Ubuntu 22.04 amd64 版及 SHA-256 清单。标签 v1.0.7-beta.6 指向 5823aad2de96a189731b83d9f20c8f4ae4f974a2。保留 beta.4 的 Latest 标记以及 beta.5 的全部附件。此提交只更新 README.md、docs/SHA256SUMS-1.0.7-beta.6.txt 及变更记录，不修改程序和打包后的二进制。

## 验证和已知限制

[原生构建](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50583687085)通过，打包分支记录见 [BL-20261220-16 至 BL-20261220-19](https://github.com/timorzzz/bluelayer-desktop/tree/ebc50d5d134fbf56741d3714833f91e3d63a542d/docs/change-records)。四种构建环境各通过 114 项前端测试。两个内核均验证标准输入启动和 IPC 重载。Windows 两版核对服务文件，内置版完成安装和启动检查，确认使用随包提供的 WebView2。两份 DMG 均通过本地签名校验和原生启动，未做 Apple 公证。WebKit 的线路测试使用模拟面板与真实内核。Ubuntu 22.04 通过最小环境安装和桌面启动检查。

单独发布与 Windows 普通版补充启动检查未分配到运行器。已改用 GitHub 页面创建预发布，回读确认 prerelease 为真、draft 为假，五份安装包和清单的大小及 GitHub SHA-256 均与本地相同。本地从 Actions 回下载 ZIP 并逐一核对 GitHub 的摘要，再解压执行 sha256sum -c，五份均通过。Windows 普通版的安装启动与实体设备升级、联网体验仍待实测。

## 回滚

用 git log --fixed-strings --grep="Change-Record: BL-20261220-20" 定位提交，执行 git revert <提交号>，不改写共享历史。不移除已发布文件。
