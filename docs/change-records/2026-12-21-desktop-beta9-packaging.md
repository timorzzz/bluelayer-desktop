# 构建桌面 beta.9 五份真机测试安装包

- 记录编号 BL-20261221-38
- 北京时间 2026-12-21 13:57:26 +08:00
- 桌面版本 1.0.7-beta.9
- 基线 `ef80183569783fc2fcab28dab447b3c9f2a049bd`

## 原因与范围

在独立的 `packaging/desktop-1.0.7-beta.9` 分支复用上次验证的构建流程，准备 Windows x64 普通版及内置 WebView2 版、macOS Apple 芯片及 Intel 版、Ubuntu 22.04 amd64 安装包。增加 `.github/workflows/desktop-beta9.yml`、`packaging/beta9/` 下的构建工具及测试和本记录。WebKit 测试为无待确认订单的会话返回空列表。客户端源码、UI、登录、支付和线路逻辑不变。

使用经 SHA-256 验证的 beta.5 内核、地理数据和 Windows 打包依赖，按当前源码重新编译桌面程序和三份服务程序。构建工作流只读仓库，发布另行验证和执行。

## 验证

已核对四处版本号及[三端四个环境的验证结果](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50663629336)，验证提交与源码基线仅相差两份文档。工作流 YAML、Python 语法树解析和 `bash -n` 均通过。构建、安装及发布结果在后续记录中补记。

## 回退

用 `git log --grep='BL-20261221-38'` 定位提交，以 `git revert` 回退本次变更，保留历史发布和标签。
