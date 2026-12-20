# 构建五份桌面 beta.7 真机测试包

记录编号 BL-20261220-27，北京时间 2026-12-20 16:20:41 +08:00。应用版本 1.0.7-beta.7，基线 1508415c1386d2b8df0298b7eb5ab6361b8fface。

## 目的和范围

以已通过三端验证的 beta.7 为基线，在独立打包分支添加 `.github/workflows/desktop-beta7.yml` 与 `packaging/beta7/`。应用与服务源代码不变。构建 Windows x64 普通版和内置 WebView2 版、Apple Silicon 与 Intel 两份 macOS DMG、Ubuntu 22.04 amd64 DEB。

延续 beta.6 的资源来源并核对 beta.5 的 SHA-256。复用 Mihomo 双内核、地理数据及安装工具，应用和三个服务程序使用本版源码重新编译。内置 WebView2 版本为 133.0.3065.92 x64。两份 DMG 使用本地测试签名。Ubuntu 在 Jammy 中核查 glibc、依赖和干净系统安装。新增 WebKit 快捷键检查，并在 Intel Mac 加入轻量模式会话回归。

## 验证

已对照原打包分支文件哈希，解析 YAML，运行 `bash -n`、Python 语法检查与 `git diff --cached --check`。基线 [三端验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50600432908) 已通过。安装包检查和发布结果待构建完成后记录。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-27"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
