# 校验五份桌面测试包并发布到 GitHub Releases

- 记录编号 BL-20261227-59
- 北京时间 2026-12-27 23:08:34 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `9c80a198202eb0a0b6a75b55fd0a0cc093065b65`

## 目的与范围

[构建](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52123505508)的 5 个作业及 [Windows 成品验收](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52126814504)的 3 个作业全部成功。增加 .github/workflows/publish-beta11.yml，要求构建和测试运行编号、提交、作业结果一致，且与应用源码基线 `60a4a4fb1f1e736ee98375df292a40b747868a69` 之间只有打包、测试与记录差异。

## 行为与验证

- Windows x64 两个成品均通过 D 盘安装、手动启用、保留数据卸载、默认目录重装、双内核 TUN 和手动移除后不再恢复的测试。普通版冷启动时保留预设的 7897 端口。内置版实际使用随包的渲染程序。
- macOS 两个架构均通过原生启动和 WebKit 检查。Ubuntu 通过 22.04 干净安装和启动。发布任务会比对五个独立构建校验值，生成总清单，再把五个安装包及清单发布为 v1.0.7-beta.11 预发布版。已检查版本、附件来源、YAML 和 shell 语法。
- 发布任务不会覆盖已有标签或原版附件。公开下载后的 SHA-256 校验和最终链接将在主分支另行记录。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-59"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
