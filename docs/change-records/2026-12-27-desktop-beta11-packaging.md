# 构建 Windows 双版本、macOS 双架构和 Ubuntu 22.04 安装包

- 记录编号 BL-20261227-56
- 北京时间 2026-12-27 22:33:27 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `60a4a4fb1f1e736ee98375df292a40b747868a69`

## 目的及范围

按已通过验证的主分支制作五个 1.0.7-beta.11 测试包。仅在包装分支增加 .github/workflows/desktop-beta11.yml 和 packaging/beta11 构建及验收脚本，保留应用及服务源码。以 beta.10 的流程为基准，Apple 芯片使用已成功构建的 macos-26 运行器，Intel 继续使用 macos-15-intel。Windows 不再需要旧的 SimpleSC 插件。

普通版使用 WebView2 引导安装，固定版附带已校验签名的 x64 WebView2 运行时。核心和资源沿用已核对的 beta.5 包，客户端和三个服务组件从当前源码构建。macOS 使用本机测试签名，Ubuntu 在 22.04 上构建并检查 ELF 依赖。此工作流只产出供核验的构建文件。

## 验证

已核实主分支基线、版本和上版发布文件。工作流 YAML、Python 语法和两个 shell 脚本的 bash -n 检查通过。实际构建与成品验证结果将另行记录。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-56"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
