# Linux 与 macOS 智能代理默认分组复核

记录编号 `BL-20261210-02`，北京时间 `2026-12-10 00:40:27 +08:00`，应用版本 `1.0.7-beta.4`，本地基线 `9ae44f1`。用户已实机确认 Windows beta.4 修复首次登录分组。复核对象为同一仓库支持的 Linux x64、macOS Apple 芯片和 Intel 桌面端。

## 原因与处理

三端通过同一个路由进入 `src/pages/home.tsx`，由 `useHomeRoutes` 和 `chooseSmartRouteGroup` 选组。旧版会优先显示 MATCH 规则指向的「其他流量」，其选中成员可能是「🔰国外流量」这个分组。beta.4 的共享实现已修复该问题。带有 macOS 或 Linux 平台标识的 beta.3 前端均复现了旧行为。本次沿用已在 Windows 验收的运行时代码与版本号。

本地发布、自动构建、开发构建及前端检查流程加入已有的默认分组测试，涉及 `.github/workflows/release.yml`、`autobuild.yml`、`dev.yml` 和 `frontend-check.yml`。新增 `Build-macOS.command` 和 `docs/macos-local-build.md` 供两种 Mac 架构本地生成 DMG。

构建复核中也复现了 Unix 资源预处理在含空格的目录中 chmod 失败却记录成功的问题。`scripts/prebuild.mjs` 使用文件系统 API 设置执行权限，在已缓存文件丢失执行位时重新设置。普通带空格路径、缓存命中后恢复执行位的用例通过。此变更仅用于构建。

## 验证结果

- `node --test scripts/tests/*.test.mjs` 共 91 项全部通过。在 Linux WebKitGTK 的 JavaScriptCore 2.54.3 另行运行了 4 项默认选组测试。
- 使用生产前端、隔离的账号与命令桥，以及真实 Linux Mihomo。在 Linux 上分别用 Chromium 和无界面的 WebKit 运行 Linux 与 macOS 平台场景。其中 macOS 前端编译使用与 Mac 构建一致的 `OS_PLATFORM=darwin`。beta.4 首次登录显示「🔰国外流量」和真实节点，点选日本节点后直接读取内核确认；模拟旧订阅缓存、手选组、重开页面、重启内核自动登录、全局切回智能代理均通过。另测不含图标与含空格的订阅组名。macOS 场景不等于在 Apple 芯片或 Intel Mac 上运行 WKWebView 或系统服务。
- 使用 Rust 1.91.0 构建 Linux x86_64 Release，打出 DEB 与 RPM。逐包检查架构、版本、桌面入口、两份内核、三个服务程序和规则数据。将解包主程序与编译 ELF 按各自打包标记比对，校验其中的前端入口与实际测试构建一致。解包的 Mihomo 可在本机运行。本次本地构建包需要 glibc 2.39 或更高；DEB 与 RPM 的依赖元数据显式标明此下限。未在各发行版执行系统级安装。
- macOS 本地脚本通过 `bash -n`，并以模拟工具分别验证两种目标的参数传递、测试步骤、架构检查和 DMG 验证路径。当前没有原生 macOS 构建机，未生成或实机验证 DMG。

## 回滚

以 `Change-Record: BL-20261210-02` 定位本地提交，可用 `git revert <提交号>` 撤销本轮构建与测试调整。上一轮选组修复在独立提交 `9ae44f1`。GitHub 仓库未推送变更。
