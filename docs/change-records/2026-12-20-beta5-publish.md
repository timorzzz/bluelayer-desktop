# 校验 Windows 普通版并发布 beta.5 桌面预发布包

记录编号 `BL-20261220-08`，北京时间 `2026-12-20 02:10:05 +08:00`。应用版本 `1.0.7-beta.5`，基线 `d80fdd2f6bf6bbc97b497ebcdd52ae55117cd69f`。

## 原因与范围

在私有桌面仓库集中交付五个安装包和对应校验文件。新增 `.github/workflows/publish-beta5.yml` 和变更记录索引。仅在本打包分支的发布工作流文件更新时触发。先在独立 Windows 环境中安装并启动普通版，检查系统 WebView2 和主程序响应，再核对各构建源码与锁文件、构建结果和安装包哈希。目标标签 `v1.0.7-beta.5` 对应 `main` 源码 `db0b4b2d766f97e8be34d2a5251b984ed226fe87`，设置为预发布，不替换旧版。发布后从 Releases 重新下载，核对五包和 SHA-256 清单、远端资产及标签。

## 验证

- [原生构建](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50516490439)所有任务通过。Windows 普通版和内置版均检查内核，内置版的 168 个运行时文件、微软签名和安装后运行的浏览器及渲染进程校验通过。macOS 两个 DMG 均通过挂载、签名、架构和启动等检查。
- [最终 Ubuntu 包](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50519850536)完整数据区与原构建一致，添加的菜单依赖在两个环境均已安装。精简容器安装检查和桌面启动通过，主窗口 800×580。
- 发布流程通过 js-yaml、`bash -n` 及本地模拟。正常样例成功，错误源码、已有标签、公开仓库、错误构建哈希、下载内容不同、远端摘要不同六类样例均被识别。普通版实装和实际发布结果待本次运行核验。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-08"` 定位提交，执行 `git revert <提交号>`。回退源码不会改动已发布的安装包，不改写共享历史。
