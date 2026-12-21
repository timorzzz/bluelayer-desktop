# 发布桌面 beta.9 五份真机测试安装包

- 记录编号 BL-20261221-40
- 北京时间 2026-12-21 14:31:43 +08:00
- 桌面版本 1.0.7-beta.9
- 基线 `ef80183569783fc2fcab28dab447b3c9f2a049bd`

## 目的与范围

已向 GitHub Releases 发布 [v1.0.7-beta.9](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.9)，标签指向上述桌面源码基线，保留之前的安装包和稳定版本。本次提交仅更新 README、`docs/SHA256SUMS-1.0.7-beta.9.txt` 和变更记录及索引。

- [构建工作流](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50739214906) 及 [BL-20261221-38](https://github.com/timorzzz/bluelayer-desktop/blob/cf5f0925a479db18548d4bbea2cd93d8eeb72b51/docs/change-records/2026-12-21-desktop-beta9-packaging.md)
- [发布工作流](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50743363248) 及 [BL-20261221-39](https://github.com/timorzzz/bluelayer-desktop/blob/a2a9dde3e1eaf2a246c05bffe1f122b751b2aff5/docs/change-records/2026-12-21-desktop-beta9-publication.md)

## 验证结果

- 四个构建目标各通过 `pnpm run typecheck`、`node --test scripts/tests/*.test.mjs` 的 147 项前端测试和内核、服务测试。
- Windows x64 两包分别静默安装并检查进程和版本，均为 1.0.7-beta.9。普通版使用系统 WebView2，内置版实际运行安装目录中的 Microsoft WebView2 133.0.3065.92 浏览器和渲染进程。固定运行库签名与 168 个文件逐一比对通过。
- macOS Apple 芯片和 Intel 两个原生环境均通过 DMG 挂载、架构、签名、启动窗口及 WebKit 模拟面板回归。应用为本地测试签名，未做 Apple 公证。
- Ubuntu 22.04 amd64 通过干净容器安装、依赖检查和桌面用户启动验证。主程序最高 GLIBC 需求为 2.35，前端初始化后可见 800 × 580 窗口。
- 发布时验证构建来源、文件名和摘要。五份安装包及清单从公开地址重新下载，`sha256sum -c` 和清单逐字节比对均通过。另经 GitHub 复核标签目标、预发布状态、六份附件上传状态、链接、大小和 SHA-256。
- 本次使用模拟面板和支付回执，未执行真实充值和购买。建议测试登录前两个网页入口、充值到账提示、购买或续费后的套餐信息和线路。

## 回退

用 `git log --grep='BL-20261221-40'` 定位提交，以 `git revert` 回退本次变更，保留历史发布和标签。
