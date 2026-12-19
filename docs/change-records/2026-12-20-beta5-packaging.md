# 桌面版 beta.5 五个安装包的构建与校验

记录编号 `BL-20261220-05`，北京时间 `2026-12-20 01:19:21 +08:00`。应用版本 `1.0.7-beta.5`，基线 `db0b4b2d766f97e8be34d2a5251b984ed226fe87`。

## 范围与原因

维护者需要 Windows x64 普通版和内置 WebView2 版、macOS 双架构 DMG、Ubuntu 22.04 amd64 DEB。使用独立的 `packaging/desktop-1.0.7-beta.5` 分支触发 `.github/workflows/desktop-beta5.yml`。分支仅补充打包材料与记录，应用代码和锁文件与上述基线一致。

- `packaging/beta5/prepare-unix.sh` 按各自校验值从已验收的 beta.4 包提取原有内核、服务和规则资源，以免上游动态下载导致内核版本变化。客户端主程序由 beta.5 源码重新编译。两个 macOS 架构分别构建并使用本地测试签名。Ubuntu 仍使用 22.04 环境并核对 glibc 和实际 ELF 依赖。
- `packaging/beta5/windows.ps1` 校验并复用原版内核、服务、NSIS 插件及微软固定运行时。普通包保留嵌入的在线引导程序，内置版单独配置并重新构建，验证微软签名、架构、文件哈希。`packaging/beta5/fixed.nsh` 设置运行时目录读取权限，`packaging/beta5/smoke-windows.ps1` 验证内置版的静默安装和渲染进程路径。固定运行时为 133.0.3065.92 x64。
- 同步本目录索引。不改动常规手动打包工作流。安装包与校验清单由本次运行生成。

## 验证

本地通过 js-yaml 解析构建工作流，对 Bash 步骤和 Unix 资源脚本执行 `bash -n`。基线 [GitHub 检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50516301727) 成功。本记录创建时尚未执行原生构建。构建、安装和启动检查的结果以实际运行日志为准。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-05"` 定位提交，执行 `git revert <提交号>`。回退源码不会改动已发布的安装包，不改写共享历史。
