# 关闭桌面端开发者工具和控制台快捷键

记录编号 BL-20261220-24，北京时间 2026-12-20 16:09:13 +08:00。应用版本 1.0.7-beta.7，基线 c47a302bec9b80751a12bc18991640a5146f362b。

## 原因

桌面应用默认启用了 Tauri 的 `devtools` 特性，还注册了可以切换开发者工具的自定义命令。原来的页面快捷键处理没有拦截 F12。启动配置、轻量模式重建和外部网页分别创建窗口，仅在某个页面处理按键无法覆盖所有入口。

## 修改范围

- Windows、macOS 和 Ubuntu 共用 `src-tauri/Cargo.toml`。取消默认的 Tauri 开发者工具特性，将调试插件限制为显式选择 `tauri-dev` 才引入，仍仅在相应调试构建中注册。
- 在 `src-tauri/tauri.conf.json` 及 Windows、Linux、macOS 三份平台配置中禁用主窗口开发者工具。在 `src-tauri/src/utils/resolve/window.rs`、`cmd/panel.rs` 和 `core/updater.rs` 禁用重建主窗口、所有面板网页和更新提示窗口的开发者工具。
- `src-tauri/capabilities/migrated.json` 显式拒绝内置切换命令。`src-tauri/src/cmd/app.rs`、`src-tauri/src/lib.rs` 和 `src/services/cmds.ts` 移除自定义切换命令、注册与调用封装。
- `src/utils/disable-webview-shortcuts.ts` 在捕获阶段拦截 F12、Ctrl+Shift+I/J/C 和 Command+Option+I/J/C。保留原有非调试快捷键处理。未禁用普通右键菜单，未修改账号、订阅、代理和轻量模式逻辑。版本保持 beta.7。
- 更新 `Changelog.md`，在 `scripts/tests/desktop-devtools.test.mjs` 添加配置、命令与按键回归测试，在 `scripts/tests/platform-service-check.mjs` 检查各目标实际解析的 Cargo 依赖和特性，防止间接依赖重新开启调试。

## 本地验证

- `node --test scripts/tests/*.test.mjs` 通过 125 项，含本次新增的 4 项。`tsc --noEmit` 全项目检查通过。对修改的 Rust 文件执行 rustfmt 检查及 `git diff --check` 通过。
- 使用 jsdom 加载 Tauri 2.10.3 原始调试快捷键监听器，模拟 Windows、Linux 和 macOS，每个平台重复 10 轮。确认调试组合键不能向该监听器传递，复制、粘贴及右键事件正常，解除监听后对照测试可触发原监听器。
- 在本地 Tauri 2.10.3 定向 Windows x64 测试工程中移除 `devtools` 后，窗口相关代码的 `cargo check --offline --locked --tests` 通过。对带开关和不带开关的两份依赖图分别检查，正确拒绝前者并通过后者。
- 以上仅为本地源码检查，完整三端运行器结果另记。未生成安装包，实际桌面上的系统快捷键与右键菜单仍需真机复核。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-24"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
