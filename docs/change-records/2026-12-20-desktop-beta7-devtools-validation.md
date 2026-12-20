# 桌面开发者工具关闭后的三端验证结果

记录编号 BL-20261220-26，北京时间 2026-12-20 16:18:01 +08:00。应用版本 1.0.7-beta.7，基线 7ce78b49c557aeb754a3020ef673b5a7e5544544。

## 验证范围

补充 BL-20261220-24 和 BL-20261220-25。应用修改来自 `5c9150dfb71374bcdf13b2dd1af238ad9a54fb2b`。后续只增加了手动触发验证的入口和对应文档。首次推送的任务延迟出现，随后由同一开发分支的新任务自动替代。以下检查均针对基线代码完成。本次只新增验证记录并更新 `docs/change-records/README.md`。

## 实际结果

[三端验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50600432908) 与 [main 检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50600903473) 通过。三端 `cargo tree --locked -p bluelayer --target "$target" --edges normal` 的默认依赖中，Tauri、Tauri Runtime、Tauri Runtime Wry、Wry 均未启用 `devtools` 特性，也没有引入 `tauri-plugin-devtools`。各任务日志均包含 `Desktop DevTools disabled`。

| 系统 | 前端测试 | 内存配置、面板与轻量模式 Rust 专项测试 | 真实内核通信、代理模式、流量与重启 |
| --- | --- | --- | --- |
| [Windows Server 2022 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50600432908/job/156133968664) | 125 通过 | 30 通过 | 通过 |
| [Ubuntu 22.04 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50600432908/job/156133968940) | 125 通过 | 30 通过 | 通过 |
| [macOS 15 Apple Silicon](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50600432908/job/156133969029) | 125 通过 | 30 通过 | 通过 |

三端和主分支均运行 `node --test scripts/tests/*.test.mjs`、`pnpm run typecheck`。快捷键测试模拟键盘事件，未在安装后的系统 WebView 中手动按键。未单独运行 Intel Mac。本轮没有打包，核实既有三个 Release 的 19 份文件均未变动。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-26"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
