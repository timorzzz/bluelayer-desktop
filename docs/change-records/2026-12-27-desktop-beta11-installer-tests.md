# 用 Windows 两种安装包验证更换目录后的服务恢复

- 记录编号 BL-20261227-57
- 北京时间 2026-12-27 23:00:16 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `75d88ebe68a73f8e3ccd30bd23942e0e416a48f1`

## 目的与范围

对[构建任务](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52123505508)生成的 Windows 普通版和内置 WebView2 版分别做安装测试。只增加 .github/workflows/windows-acceptance-beta11.yml 与 packaging/beta11/reinstall.ps1，应用、内核和安装模板均未修改。工作流只读获取上述构建生成的文件，不发布。

## 验收方式

- 每个安装包用全新的 Windows 主机测试。核对构建来源和 SHA-256，首次安装到 D 盘，手动启用服务，保留数据卸载。随后直接按默认目录安装，检查服务状态、启动方式、受保护路径和可执行文件校验值。
- 用安装后的内核和恢复的服务进行版本握手、创建网卡、端口握手和停止测试。主动卸载服务后再装一次，确认不再自动启用。
- 普通版另行验证系统 WebView2 和保存的 7897 端口。内置版的运行时签名、文件一致性和实际渲染进程由 Windows 构建作业检查。

## 验证

Windows 构建作业通过。测试工作流 YAML 解析及 bash -n 通过，已核对运行编号和输入。安装、重装测试结果另记。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-57"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
