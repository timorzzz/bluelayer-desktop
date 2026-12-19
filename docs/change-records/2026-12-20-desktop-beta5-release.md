# 发布 1.0.7-beta.5 五个桌面安装包及校验清单

记录编号 `BL-20261220-09`，北京时间 `2026-12-20 02:12:03 +08:00`。应用版本 `1.0.7-beta.5`，基线 `db0b4b2d766f97e8be34d2a5251b984ed226fe87`。

## 范围与原因

本次交付包含个人中心代理端口跟随设置，以及四个网页入口的登录状态处理和加载提示。更新仓库首页 `README.md` 的下载说明，保留上一版链接，补充 `docs/SHA256SUMS-1.0.7-beta.5.txt` 和本记录索引。五个文件已放入[私有预发布页](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.5)，标签指向上述客户端源码提交。本次文档提交不改变安装包或标签。

## 构建与检查结果

- [源码检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50516301727)通过，包含 102 项前端回归测试和类型检查。
- [打包分支记录 BL-20261220-05 至 08](https://github.com/timorzzz/bluelayer-desktop/tree/1ec0e78d48dc5533221c5db8fd11c51fc3efb6b8/docs/change-records)记录了构建、补充 Ubuntu 依赖和发布流程。沿用 beta.4 的内核和运行资源，使用 beta.5 源码重新编译桌面客户端。[四个原生构建环境](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50516490439)均完成回归检查和打包。两个 macOS DMG 通过挂载、签名、架构、启动和 WebKit 测试。签名仅供本地测试，未经 Apple 公证。
- Ubuntu 主程序的 glibc 要求为 2.35。为 postinst 补充 desktop-file-utils 后，完整数据区 SHA-256 未变。[Ubuntu 最终包复测](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50519850536)确认 22.04 精简环境和桌面环境均正常安装，主窗口可见，菜单更新工具已安装。
- Windows x64 两个安装包分别在独立环境静默安装并启动。普通版使用系统 WebView2。内置版核验了微软签名、168 个运行时文件和安装目录中的 WebView2 133.0.3065.92 浏览器与渲染进程。未在 Windows 7 上实机验收。
- [发布与下载验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50521763566)核对构建和源码，发布后重新下载并对五个安装包执行 `sha256sum -c`，全部通过。本仓库清单与发布页文件 SHA-256 一致。未执行真实支付。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-09"` 定位提交，执行 `git revert <提交号>`。回退源码不会改动已发布的安装包，不改写共享历史。
