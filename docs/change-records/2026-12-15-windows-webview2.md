# Windows x64 内置 WebView2 安装包

记录编号 `BL-20261215-WEBVIEW2`，北京时间 `2026-12-15 13:06:17 +08:00`，版本 `1.0.7-beta.4`，基线 `a4aaaf8bc0f52756a8dfbf883425bb932f32579c`。

标准安装包使用在线引导程序。为需要自带运行时的 Windows 用户补充独立的 NSIS 安装包。专用打包分支中的 `.github/workflows/webview2-beta4.yml` 调用 `packaging/webview2-beta4.ps1` 和 `packaging/webview2-beta4.nsh`。校验标准版 SHA-256，复用其中的核心、服务、资源与 SimpleSC 插件。在构建目录中仅替换 Windows 的 WebView2 配置、增加运行时目录读取执行权限的安装钩子。保留现有 Windows 权限、升级和应用配置。运行时版本沿用项目 x64 配置。

已核对发布标签、Windows 标准包 SHA-256 及 Tauri 配置。Windows 打包和解压验证结果以该提交的 Actions 日志为准。验收步骤包括检查 Microsoft 签名、版本、AMD64 架构和安装包内文件哈希。安装后在无系统 WebView2 的电脑上启动仍需单独验证。

回退时只需从当前版本撤下新增的 `_x64_fixed_webview2-setup.exe` 和它的 `.sha256` 文件。代码使用 git revert 撤销本次打包提交。

## 2026-12-15 13:45:17 +08:00 打包验收

[Windows 构建与发布](https://github.com/timorzzz/bluelayer-desktop/actions/runs/49468376274)已完成。使用 pnpm tauri build 和 x86_64-pc-windows-msvc 目标生成 NSIS 包。解包后验证 168 个运行时文件、7 个资源文件和两份内核与输入的哈希一致，msedgewebview2.exe 与 msedge.dll 均通过微软签名和 x64 架构校验。原发布页增加了 Bluelayer_1.0.7-beta.4_x64_fixed_webview2-setup.exe 和独立校验文件。安装包 SHA-256 为 `dce7446b050f5008f66e6667c8ff5d9f436498e42ef2cf6ed4e040afeaadaf4c`。

为排除机器自带运行时掩盖打包问题，增加 `.github/workflows/verify-webview2-beta4.yml`，下载这一份发布附件并执行静默安装，核对主程序、浏览器和渲染进程的实际路径。该验证只在专用打包分支运行，测试结果以对应 Actions 日志为准。
