# 单独补编 Apple 芯片版 DMG

- 记录编号 BL-20261225-44
- 北京时间 2026-12-25 22:24:19 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.10
- 基线 `48f24c2da8d8a2f4b6213e103599c47c9a9a5e90`

## 原因与范围

首轮[打包](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51796899494)中，macOS Apple 芯片任务在排队 15 分钟后取消，运行器名称为空，未执行构建步骤。其他任务仍在进行，GitHub 不接受此时单独重跑。

本次仅新增 `.github/workflows/arm64-beta10.yml`、记录和索引行。将 macOS 原生 arm64 作业单独放在 macos-26 运行器上，沿用目标 aarch64-apple-darwin、部署目标 11.0、工具链、构建及验收脚本。其余平台与应用源码不变。

## 验证

YAML 解析、触发路径、唯一任务与矩阵校验通过。已将构建步骤与原任务逐项比较，内容相同，所有 shell 命令通过 `bash -n`。实际构建和挂载测试结果另行记录。

## 回退

使用 `git log --grep="Change-Record: BL-20261225-44"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
