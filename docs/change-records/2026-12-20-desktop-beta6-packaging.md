# 构建并检查桌面 beta.6 五份安装包

记录编号 BL-20261220-16，北京时间 2026-12-20 13:00:39 +08:00。应用版本 1.0.7-beta.6，基线 5823aad2de96a189731b83d9f20c8f4ae4f974a2。

## 原因和范围

供真机验证。打包分支新增 .github/workflows/desktop-beta6.yml 和 packaging/beta6/ 中的 Windows、Unix 资源准备、固定运行库安装钩子和测试脚本。Windows x64 普通版、固定 WebView2 版，macOS ARM64 和 Intel，以及 Ubuntu 22.04 amd64 均使用已验证的主分支客户端。服务及其安装、卸载程序随本版重新编译，内核、地理数据等从已核对 SHA-256 的 beta.5 包提取。仅构建和验证，不在此步骤发布。应用源码和界面不变。

## 验证

本地 js-yaml 解析工作流、bash -n 检查命令段和脚本、Python AST 解析 WebKit 测试均通过。原生编译、内核标准输入、服务、安装及启动检查待 Actions 运行。macOS 使用本地临时签名，WebKit 使用模拟面板及 IPC 和包内真实内核，不能代表真实账号联网或全平台升级测试。

## 回滚

用 git log --fixed-strings --grep="Change-Record: BL-20261220-16" 定位提交，执行 git revert <提交号>，不改写共享历史。不移除已发布文件。
