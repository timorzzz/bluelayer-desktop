# 桌面版 1.0.7-beta.5 版本升级

记录编号 `BL-20261220-04`，北京时间 `2026-12-20 01:17:17 +08:00`。应用版本 `1.0.7-beta.5`，基线 `e31ce165a0e71ca4cb58521ba6dd3ed39dccade5`。

## 原因与范围

按维护者要求将个人中心端口显示（BL-20261220-01）和网页加载提示（BL-20261220-02、BL-20261220-03）合并为内测版本。同步 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`Cargo.lock` 中的应用版本及 `Changelog.md`、本目录索引。没有额外修改连接、账户或代理配置，也未更新依赖。

计划生成 Windows x64 普通 NSIS 和内置 WebView2 的 NSIS、macOS arm64 和 x86_64 DMG、Ubuntu 22.04 amd64 DEB。构建使用独立的 `packaging/desktop-1.0.7-beta.5` 分支，保留 beta.4 的标签和发布文件。

## 验证

以 Python 的 JSON、TOML 解析器核对各处版本及锁文件中的主包，均为 1.0.7-beta.5。`node --test scripts/tests/*.test.mjs` 通过 102 项，`git diff --check` 通过。本记录仅表示版本准备完成，打包与安装检查以对应 GitHub Actions 的实际结果为准。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-04"` 定位提交，执行 `git revert <提交号>`。回退源码不会改动已发布的安装包，不改写共享历史。
