# 内核重启与热更新保留手选线路

记录编号 `BL-20261220-11`，北京时间 `2026-12-20 03:59:17 +08:00`。应用版本 `1.0.7-beta.6`，基线 `4d82ccef6cb2b2b6ab9132a8cd15f4c56252fd9d`。

## 原因与范围

禁止内核把选择写入磁盘后，独立的冷启动摘要只在重新下载订阅时生效。复查发现，改端口触发重启和虚拟网卡切换触发配置重载时，手动选择可能回到分组第一项。三端共同修正，不调整界面、线路顺序及默认分组。

- src-tauri/src/core/manager 的 choices、config、lifecycle 和 mod 在同一内核操作内记住实际 Selector 选择，包含 GLOBAL 和托盘操作。完成重载、重启或回滚后仅重放仍存在的成员并确认状态。退出登录不重放，账户切换不复用上一份快照。
- src/services/bluelayer.ts 只在需要恢复时匹配摘要，避免同一会话刷新覆盖最新原生选择。src-tauri/src/cmd/app.rs 对订阅传输和重定向限定 HTTPS，逐块执行已有 8 MiB 限制，异常状态不缓存响应正文。其他面板请求保持原方式。
- 更新 Changelog.md、scripts/tests 下的会话和真实路由用例、src-tauri/src/feat/clash_mode.rs 与 manager 的原生测试。真实路由用例禁用内核选项缓存，检查隔离工作目录未出现 YAML、测试节点名或组名，双内核用例核实切换端口、模式、替换线路和登出清空。

## 验证

本地 `node --test scripts/tests/*.test.mjs` 114 项通过，`git diff --check` 通过。基线提交的 macOS 原生工作流通过，Windows 和 Ubuntu 仍在执行。本次新增的真实重启恢复及确认测试待三端工作流执行，未打包、未发布。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-11"` 定位提交，执行 `git revert <提交号>`，不改写共享历史。回退后旧版需要重新同步已清理的订阅。
