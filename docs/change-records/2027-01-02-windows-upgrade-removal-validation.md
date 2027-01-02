# 记录 Windows 升级与服务卸载的实测结果

- 记录编号 BL-20270102-74
- 北京时间 2027-01-02 16:21:57 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12 后续（源码，未打包）
- 基线 11c08b833fd83ada8a27444711579de7bb258432

## 目的与范围

补充 BL-20270102-73 的验证结果。仅新增本记录并更新 docs/change-records/README.md，不改桌面程序和发行文件。

## 复现及验证

- [直接覆盖的 11 个用例](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53270078837)和[先卸载的 7 个用例](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53270330200)均得到预期结果。普通与内置 WebView2 都在旧版曾注册、先卸载且缺少识别文件对时复现 1060。提取修订版 NSIS 函数构建的测试驱动可恢复该场景，禁用、清空和主动删除的对照组保持关闭。
- [Windows 服务回归](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53270753612) 7 个任务均通过。Windows 上执行 31 项前端与安装器测试、类型检查和 28 项桌面 Rust 测试。四个旧版文件组合均通过实际服务启停、稳定与 Alpha 双内核网卡、SOCKS、配置同步及释放，已停止的服务不会误判为移除。两种 NSIS 配置预处理通过。
- [卸载助手对照](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53270753612/job/164970588989)用只读查询句柄在服务停止后继续占用约 800 毫秒。原 beta.12 助手在句柄释放前返回 1 并报告仍已注册，释放后实查 1060。新助手在句柄释放后返回 0。两次最终均为 1060 且 RestoreService=0。新助手正常移除和重复移除均通过。
- [主分支验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53271498581)通过 node --test scripts/tests/*.test.mjs 的 199 项及 pnpm run typecheck，跳过 0 项。

## 仍需真机确认

托管 Windows 环境使用管理员权限，未操作用户设备，未打包新客户端。向导交互、普通账户的提权提示、跨账户升级待用户真机确认。已处于 1060 且标记为不恢复的机器不会被自动重新安装。旧卸载器未留标记且安装账户没有原资料目录时也不自动恢复，可用设置页扳手手动安装。

## 回退

通过 git log --grep='BL-20270102-74' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
