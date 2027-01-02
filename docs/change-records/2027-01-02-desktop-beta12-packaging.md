# 构建桌面 beta.12 五份测试包

- 记录编号 BL-20270102-67
- 北京时间 2027-01-02 15:18:29 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12（未发布）
- 基线 82288a3eb387c045db7a18af9d32ca4857d1bd3c

## 目的与范围

在独立分支 packaging/desktop-1.0.7-beta.12 复用上一版构建流程，保持主分支应用和配置不变。以 04584c2fcfb08d14c5a2a4407c7194e56dbff7d3 的构建脚本为基准，适配版本号及路径。只增加 .github/workflows/desktop-beta12.yml 与 packaging/beta12 下的打包和验收脚本及本记录。

- Windows x64 标准 NSIS 与固定 WebView2 133.0.3065.92 NSIS，校验运行时签名和实际渲染进程。
- macOS Intel 和 Apple 芯片分别原生编译，使用本地测试签名。Ubuntu amd64 使用 22.04 构建及安装检查。
- 校验既有 beta.5 资源来源，以本次代码重建服务与客户端，使用 strict-delay-smoke.mjs 验证实际打包内核。该工作流只上传内部构建产物，不直接创建 Release。

## 验证

[四项源码验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53262650168)和[主分支检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53264946323)均通过。已核对 package.json、Cargo.lock、src-tauri/Cargo.toml 和 tauri.conf.json 的版本一致，PyYAML、Python AST、两份 Bash 脚本 bash -n 检查通过。实际打包结果待本次 Actions 执行。

## 回退

通过 git log --grep='BL-20270102-67' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
