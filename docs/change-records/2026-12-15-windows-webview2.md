# Windows x64 内置 WebView2 安装包

记录编号 `BL-20261215-WEBVIEW2`，北京时间 `2026-12-15 13:06:17 +08:00`，版本 `1.0.7-beta.4`，基线 `a4aaaf8bc0f52756a8dfbf883425bb932f32579c`。

标准安装包使用在线引导程序。为需要自带运行时的 Windows 用户补充独立的 NSIS 安装包。专用打包分支中的 `.github/workflows/webview2-beta4.yml` 调用 `packaging/webview2-beta4.ps1` 和 `packaging/webview2-beta4.nsh`。校验标准版 SHA-256，复用其中的核心、服务、资源与 SimpleSC 插件。在构建目录中仅替换 Windows 的 WebView2 配置、增加运行时目录读取执行权限的安装钩子。保留现有 Windows 权限、升级和应用配置。运行时版本沿用项目 x64 配置。

已核对发布标签、Windows 标准包 SHA-256 及 Tauri 配置。Windows 打包和解压验证结果以该提交的 Actions 日志为准。验收步骤包括检查 Microsoft 签名、版本、AMD64 架构和安装包内文件哈希。安装后在无系统 WebView2 的电脑上启动仍需单独验证。

回退时只需从当前版本撤下新增的 `_x64_fixed_webview2-setup.exe` 和它的 `.sha256` 文件。代码使用 git revert 撤销本次打包提交。
