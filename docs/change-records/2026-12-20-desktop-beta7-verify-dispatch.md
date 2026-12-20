# 允许按分支手动验证开发者工具开关

记录编号 BL-20261220-25，北京时间 2026-12-20 16:11:49 +08:00。应用版本 1.0.7-beta.7，基线 5c9150dfb71374bcdf13b2dd1af238ad9a54fb2b。

## 原因和范围

开发分支已更新到 BL-20261220-24，自动推送后在 GitHub 没有看到对应的检查任务。原有验证流程只能通过推送触发，无法手动选择已有提交所在的分支。

本次在 `.github/workflows/verify-beta6.yml` 增加 `workflow_dispatch`，便于对 Windows、macOS 和 Ubuntu 三端重复执行同一套源码验证，包含 Cargo 依赖检查和开发者工具回归测试。保留原有分支触发条件、运行矩阵与只读权限，不修改应用代码、打包和发布流程。

## 验证

核对原工作流状态为 active。使用 `git diff --check` 和 YAML 解析对比检查，仅新增手动入口。三端任务结果在实际运行后记录。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-25"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
