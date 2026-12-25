# 构建桌面 beta.10 五份真机测试安装包

- 记录编号 BL-20261225-43
- 北京时间 2026-12-25 22:04:41 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.10
- 基线 `0dee07bb4082627503a1105b40bafd3921f3f38a`

## 原因与范围

为验证重启后保留自定义混合代理端口的修复，在独立分支 `packaging/desktop-1.0.7-beta.10` 新增 `.github/workflows/desktop-beta10.yml`、`packaging/beta10/`、本记录和索引行。沿用 beta.9 打包流程，目标为 Windows x64 普通版与内置 WebView2 版、macOS Apple 芯片与 Intel 版、Ubuntu 22.04 amd64。工作流使用只读权限，校验 beta.5 资源后，基于当前源码重新编译主程序与三个服务程序。发布另行执行。

## 验证

- [四个目标的源码测试](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51629769819)及[主分支复核](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51632858647)成功。受测提交 `d6c4d3ddad3c3efe1eb02d197a6f49c9ad1a281d` 与本次基线仅相差两份文档。
- 已核对 beta.9 脚本的 Git 对象摘要，检查新流程的 YAML、Python 语法树及 `bash -n`。使用 `dpkg --compare-versions` 确认 Ubuntu 版本号高于 beta.9。
- 实际编译、安装与发布结果在后续记录中补充。

## 回退

使用 `git log --grep="Change-Record: BL-20261225-43"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
