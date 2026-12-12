# Android 构建测试的模块与刷新等待

- 记录编号 `BL-20261213-ANDROID-CI`
- 北京时间 2026-12-13 02:59:30 +08:00
- 基线 `a5d38242648158e678ff686ade6bb8d372752288`
- 范围为 Android 手机 0.2.6、TV 0.2.4 的测试环境。

首次 [Actions 运行](https://github.com/timorzzz/bluelayer-desktop/actions/runs/49013241667) 已通过核心与 Gradle Wrapper 校验。桌面根目录将 JavaScript 声明为 ES 模块，Node 未能加载 Android 测试中的 CommonJS `require`。`android/package.json` 为该子项目声明 CommonJS，适配独立源码迁入桌面仓库后的目录结构。

浏览器回归中，进入钱包触发的账号读取和显式刷新偶尔并发，客户端会合并这两次请求。`android/tests/browser_flow.py` 改为等待上一笔请求结束，再观察显式刷新完成。修改范围均为测试工具。已运行 Node 账户、旗帜测试、Go 片库解析测试和 Chromium 下的网页回执、四种屏幕布局与账号流程回归。

回退时在 `android` 分支对包含本记录的提交运行 `git revert`。
