# 核验 Windows 普通版并发布桌面 beta.6 预发布

记录编号 BL-20261220-17，北京时间 2026-12-20 13:53:17 +08:00。应用版本 1.0.7-beta.6，基线 adb4870c5bc91b7c30a1cb86040b371f53e8d810。

## 发布范围

只增加 .github/workflows/publish-beta6.yml 及变更记录。在 Windows 上静默安装普通版并核对系统 WebView2 进程。检查构建来源、客户端源码、仓库可见性及五个安装包的 SHA-256。目标为本仓库的 v1.0.7-beta.6 预发布，标签指向 5823aad2de96a189731b83d9f20c8f4ae4f974a2。附 Windows x64 普通和内置运行库版、macOS 双架构版及 Ubuntu 22.04 amd64 安装包和清单。发布后重新下载并检查摘要，保留所有旧版本。

## 验证

[原生构建与检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50583687085)成功。四种目标各通过 114 项前端用例及两款内核的标准输入与 IPC 检查。两份 DMG 均通过原生启动，并在 WebKit 模拟面板环境下使用包内内核完成冷启动与选线恢复。Ubuntu 22.04 最小容器安装和图形会话启动通过。Windows 已检查普通版内容及内置版运行库和安装启动。本地 js-yaml 和 bash -n 通过。普通版安装以及发布回读结果待本次工作流执行。未进行真机升级测试。

## 回滚

用 git log --fixed-strings --grep="Change-Record: BL-20261220-17" 定位提交，执行 git revert <提交号>，不改写共享历史。不移除已发布文件。
