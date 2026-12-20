# 桌面内核切换和服务探测验证结果

- 记录编号 BL-20261220-32
- 北京时间 2026-12-20 23:29:42 +08:00
- 桌面版本 1.0.7-beta.8
- 基线 `bb16b58ef9cf5eb983a2a0bb7a94c64084943814`

## 原因与范围

补记 BL-20261220-30 和 BL-20261220-31 的验证结果。本次只更新 docs/change-records 下的本文和索引。主分支已同步至通过检查的同一份源码，原有安装包和发布标签不变。

## 原生环境验证

[四个环境的源码验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50642209271) 全部成功。下表每行单独统计前端用例和最后一组桌面 Rust 用例，其他独立的 IPC、服务、路由检查另计。

| 环境 | 前端测试 | 桌面专项 | 正式版与 Alpha 双向切换及回退 |
| --- | --- | --- | --- |
| [Windows Server 2022 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50642209271/job/156264713063) | 130 通过 | 42 通过 | 通过 |
| [Ubuntu 22.04 amd64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50642209271/job/156264713105) | 130 通过 | 42 通过 | 通过 |
| [macOS 15 Apple 芯片](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50642209271/job/156264712843) | 130 通过 | 42 通过 | 通过 |
| [macOS 15 Intel](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50642209271/job/156264713172) | 130 通过 | 42 通过 | 通过 |

- 各环境执行 `pnpm run typecheck` 和 `node --test scripts/tests/*.test.mjs`。前端通过模拟原生命令验证旧名称兼容、重复点击、单次错误提示和切换后刷新。
- `scripts/verify-memory-core.mjs`、`scripts/tests/core-snapshot-smoke.mjs` 和 `packaging/check-target.sh` 验证内存配置、实际控制端通信、模式切换、流量、重启、服务和开发者工具关闭状态。
- 使用 `cargo test --locked` 运行服务探测及带 client、standalone 特性的真实监听器握手。每个干净环境连续探测未安装服务 12 次，测试断言无重试警告。四份任务日志均未出现原有的 Connection attempt 失败行。对正常停止、权限不足、超时、握手失败和启动过渡状态另有注入或状态解析测试。
- `cargo test --locked --target "$BLUELAYER_BUILD_TARGET" -p bluelayer --no-default-features --lib` 按工作流筛选 42 项，含内核切换、快照等待、内存配置、面板、轻量模式会话和虚拟网卡启动。真实内核测试使用校验过摘要的现有内核及隔离配置，先拒绝无效配置，再复用同一端口和控制端双向切换，模拟保存失败后恢复原内核并校验配置。另用临时目录验证中途写入失败保留原文件且无残留临时文件。
- [主分支独立检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50643955217) 再次通过 130 项测试与 TypeScript 检查。

## 验证边界

未生成安装包，未在用户电脑运行桌面界面或安装系统服务，未使用真实账号、订阅或实际虚拟网卡链路。目标内核预检失败时保留旧进程，真正替换内核进程时已有网络连接仍可能短暂中断。回退源码需按依赖关系先回退 BL-20261220-31，再回退 BL-20261220-30。

## 回退

通过 `git log --grep='BL-20261220-32'` 定位提交，用 `git revert` 生成回退提交。保留原发布标签与安装包。
