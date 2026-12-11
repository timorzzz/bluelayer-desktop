# 在 Mac 构建 Bluelayer 内测版

此包包含 beta.4 源码。智能代理的默认分组与同版本 Windows 和 Linux 客户端共用一份实现。

## 构建 DMG

1. 在 Mac 上准备 Xcode 命令行工具、Node.js 24、pnpm 10.32.1（或 Corepack）和 rustup。项目的 Rust 工具链固定为 1.91.0。首次构建需要联网获取锁定的项目依赖和预构建资源。
2. 完整解压后，在终端进入包含 `Build-macOS.command` 的目录，运行 `./Build-macOS.command`。
3. 构建脚本识别本机架构，运行选组回归测试，并检查随包服务程序的架构。成功后显示 DMG 路径和 SHA-256。Apple 芯片 Mac 请使用原生终端构建 ARM64 版，Intel Mac 生成 x64 版。

DMG 位于 `target/<目标架构>/release/bundle/dmg/`。项目使用系统 WebView。最终安装、系统授权与界面验收需要在对应的 macOS 桌面完成。源码包本身不能作为应用安装。

## 复测默认分组

首次登录后，进入智能代理。上栏应为「🔰国外流量」，下栏应为该组当前的实际节点。切换节点后退出客户端，再次打开应恢复同一订阅。手动更换分组后，重新打开应保留该选择。
