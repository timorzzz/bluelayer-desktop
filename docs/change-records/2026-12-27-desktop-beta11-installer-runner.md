# 修正 Windows 验收任务中运行器环境的读取位置

- 记录编号 BL-20261227-58
- 北京时间 2026-12-27 23:00:49 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `399269e17ba418d171a4d221d7eb5acb141557e6`

## 变更原因与验证

[首次验收调度](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52126738387) 没有启动任何作业。将 .github/workflows/windows-acceptance-beta11.yml 中的 runner.environment 从作业级环境移至实际运行安装测试的步骤，保留 GitHub 托管临时主机限制。没有更改应用、测试内容或构建产物。

YAML 解析、Bash 语法检查通过。继续使用原构建的两个 Windows 安装包执行验收。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-58"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
