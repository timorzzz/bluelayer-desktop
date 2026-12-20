# 保护虚拟网卡启动与切换失败恢复

- 记录编号 BL-20261220-31
- 北京时间 2026-12-20 23:09:55 +08:00
- 桌面版本 1.0.7-beta.8
- 基线 `9dc6c2e9912e51f4e8839ab97ee4282819dca2a1`

## 原因及处理

- 仅在非管理员启动、已有虚拟网卡偏好且服务管理器报告状态过渡时，最多等待 3 秒。Windows 管道忙时在原 750 毫秒内有限重试，找不到管道仍立即查服务状态。服务停止请求失败时保留原运行状态，避免误阻塞后续快照读取。
- 原先直接覆盖偏好文件，若中途写入失败，恢复进程也无法修复被截断的文件。改用原来的加密序列化流程，在同目录先独占写入并同步设置，再替换正式文件。失败时清理临时文件并尝试恢复原内核。此流程仅用于应用偏好，订阅和运行配置仍在内存中。
- 新增三端实际服务监听器握手、偏好文件部分写入失败、启动等待和超时测试。验证任务同时覆盖 macOS Apple 芯片及 Intel 架构。

## 范围

Windows、macOS、Ubuntu 共用的 src-tauri 配置初始化、时间常量、服务、内核管理器及设置序列化，服务 IPC 客户端和监听器测试，scripts/prepare-beta6-tests.sh、scripts/tests/platform-service-check.mjs、.github/workflows/verify-beta6.yml 和 Changelog.md。界面布局、账号、订阅、线路选择及发布流程不变。

## 验证

- 本地 `node --test scripts/tests/*.test.mjs` 130 项通过。Rust 1.91 隔离验证通过原有名称与恢复流程 3 项及新增模拟写入失败、模拟启动中的服务 2 项。后两项直接提取生产函数，使用临时目录和注入的服务状态，不改动系统服务。
- 本地对本次修改的 Rust 文件执行 `rustfmt --check`，对脚本执行 `bash -n`、`node --check`，验证工作流 YAML 解析及 `git diff --check` 均通过。
- [上次源码验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50641049432) 已观察到 Ubuntu 和 macOS Apple 芯片真实内核双向切换和回退通过。此记录对应的修改待推送后通过四个原生环境复验。未打包，未进行真机界面操作。

## 回退

通过 `git log --grep='BL-20261220-31'` 定位提交，用 `git revert` 生成回退提交。保留原发布标签与安装包。
