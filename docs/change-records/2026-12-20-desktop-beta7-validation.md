# 桌面 beta.7 本地验证与三端检查状态

记录编号 BL-20261220-22，北京时间 2026-12-20 15:47:19 +08:00。应用版本 1.0.7-beta.7，基线 a5191c4b689ac4c458c3806b08422e0e64bfe89e。

## 检查范围

补充记录 BL-20261220-21 的验证结果。仅新增本记录和更新 `docs/change-records/README.md`，不改动三端应用源码和发布文件。

## 补充验证

- 逐个核对 Git 数据对象。开发分支的 22 个变更文件与本地检查的内容相同，其他文件保持原样。
- 本地临时 Rust 测试从当前源码提取托盘轻量模式分支、进入与退出逻辑、销毁窗口、选择首页和初始脚本、领取恢复标记的实现，直接引用会话模块。用测试替身模拟系统窗口、后台配置、托盘刷新与定时器。运行 `rustc --edition=2024 --test lifecycle.rs -o lifecycle && ./lifecycle`，3 项模块测试与 1 项流程测试全部通过。流程覆盖 100 轮进入和退出、重复进入或退出、一次性领取、销毁失败、内存订阅丢失、退出账号及换号。另用 `rustc --test --emit=metadata` 检查该测试代码的 Windows x64、Linux x64、macOS Intel 和 Apple Silicon 目标，均通过。
- 复查 Windows x64 定向 Tauri 命令及窗口检查，`cargo check --offline --locked --target x86_64-pc-windows-msvc --tests` 通过。前端全仓类型检查和 121 项测试均使用最终应用代码。

## 尚未完成

[三端验证任务](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50597958319) 中 Windows、Ubuntu 和 macOS 均未分配运行机器，执行步骤均为零。GitHub 提示近期付款失败或支出上限受限。未调整账户支付或额度设置。恢复可用后可重跑该验证任务。三端完整应用的原生测试、实际系统托盘交互仍需验证。未打包。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-22"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
