# 构建桌面 beta.8 五份测试安装包

- 记录编号 BL-20261221-33
- 北京时间 2026-12-21 01:08:10 +08:00
- 桌面版本 1.0.7-beta.8
- 基线 `bb79adee59ea0f8d8b01dbb23e840a423a133685`

## 原因与范围

按真机测试要求，沿用上一版独立打包分支的工作流，在 .github/workflows/desktop-beta8.yml 和 packaging/beta8/ 中准备两份 Windows x64 安装包、macOS Apple 芯片与 Intel 两份 DMG，以及 Ubuntu 22.04 amd64 DEB。Windows 普通版使用系统 WebView2，另一个版本内置固定运行库。两个 macOS 架构均在原生环境构建并执行本地签名与启动检查。

使用已记录 SHA-256 的 beta.5 发行资源提供正式版及 Alpha 内核、地理数据与 Windows 打包依赖。桌面进程和三份系统服务程序由本次源码编译。此提交只增加打包和测试辅助文件及记录，不修改客户端逻辑，不创建标签。

## 验证

主分支和 [四个环境的验证提交](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50642209271) 仅相差两份变更记录。已核对四个版本字段，工作流 YAML 解析、Bash 脚本语法检查及 Python 语法检查均通过。构建阶段对四个目标统一复核真实内核、服务和依赖，安装及启动测试待执行。发布阶段独立检查 Windows 普通版安装与渲染进程。

## 回退

使用 `git log --grep='BL-20261221-33'` 定位本次提交，使用 `git revert` 回退相应变更。保留历史标签和已发布文件。
