# 桌面 beta.7 三端源码验证通过

记录编号 BL-20261220-23，北京时间 2026-12-20 16:02:06 +08:00。应用版本 1.0.7-beta.7，基线 a0cb51d8ab719cb79d2c7836f660d38075c07103。

## 验证范围

补充 BL-20261220-22 的后续结果。仓库按所有者要求从私有改为公开，首次未能运行的两项源码检查均已在第二次执行时通过。本次仅新增验证记录并在 `docs/change-records/README.md` 中登记，未改动应用、构建流程和版本号。

- [三端源码验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50597958319/attempts/2) 使用应用源码 `a5191c4b689ac4c458c3806b08422e0e64bfe89e`。
- [主分支检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50598268743/attempts/2) 使用基线提交，应用代码相同。锁定依赖安装、`node --test scripts/tests/*.test.mjs` 与 `pnpm run typecheck` 均通过。

## GitHub Actions 实际结果

| 运行环境 | 前端测试 | 内存配置、面板及轻量模式相关的 Rust 测试 | 真实内核通信、代理模式、流量与重启 |
| --- | --- | --- | --- |
| [Windows Server 2022 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50597958319/job/156128362613) | 121 通过 | 30 通过 | 通过 |
| [Ubuntu 22.04 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50597958319/job/156128362534) | 121 通过 | 30 通过 | 通过 |
| [macOS 15 Apple Silicon](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50597958319/job/156128362393) | 121 通过 | 30 通过 | 通过 |

三端均执行了 `cargo test --locked --target "$BLUELAYER_BUILD_TARGET" -p bluelayer --no-default-features --lib -- memory core::manager::input::tests cmd::panel::tests module::lightweight_session::tests`。各端这组 30 项中都包含 3 项新增的会话测试。另通过稳定版与 Alpha 版内核的内存配置检查、服务检查及线路切换测试。此次检查不覆盖真实桌面托盘点击和真机界面观感。Intel Mac 仅完成前一条记录所述的本地目标检查。

两项工作流均未上传构建产物。核对原有 3 个 Release 共 19 份文件的资产编号、名称、大小和可用摘要，均未改变。没有生成或发布 beta.7 安装包。

普通 Git 提交回滚仅影响文档。仓库可见性是独立的 GitHub 设置，恢复为私有也无法收回已被第三方复制的内容。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-23"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
