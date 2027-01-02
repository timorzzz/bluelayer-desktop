# 记录桌面延迟测试流程和 Windows 服务卸载验证结果

- 记录编号 BL-20270102-63
- 北京时间 2027-01-02 14:24:35 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11 后续源码（未发布）
- 基线 `6541073296f2c68091f9bf46a589ec03520fea2b`

## 范围

在 README.md 增加开发中功能说明和 docs/desktop-latency.md 入口。记录首页闪电、刷新、内核测试、计时、统计与可能误判。只改文档，桌面端版本和发布文件不变。

## 核对结果

- [Windows 服务验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53259056479)的 6 个作业均通过。Windows Server 2022 运行器模拟 beta.9 和 beta.10 普通及内置 WebView2 共四组旧版环境，编译新服务和助手，验证服务运行与停止时可识别、显式移除后不可见于 SCM、下次升级不自动注册、手动启用，以及双内核的真实测试网卡、SOCKS 响应与停核。另通过 NSIS 预处理、桌面类型检查及 28 项原生测试。
- [主分支检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53259760473)通过 `node --test scripts/tests/*.test.mjs` 的 170 项和 `pnpm run typecheck`。本地还用 jsdom、实际 React 组件和模拟系统命令检查了取消、卸载及重装后图标状态。未制作新安装包，普通用户从桌面点击后完成 UAC 和接管的全流程仍需真机验证。
- [延迟测试](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53259307093)的五个作业均通过。独立验证分支 [BL-20270102-62](https://github.com/timorzzz/bluelayer-desktop/tree/cd550e604b5cc9b7e336d4612fd1c01b9d06d65e) 使用已发布的五份 beta.11 包和本机模拟目标，核对 80 个场景。未对用户真实节点做测速。
- 本地用实际调度函数配合虚拟时钟模拟 45 条线路。另用首页处理函数和实际路由 Hook 模拟刷新时换线、刷新中点击闪电，复现使用旧列表、返回值被误判两项现象。文档区分了源代码行为、内核回环实测和前端模拟。未修改测速逻辑。

## 回退

通过 `git log --grep="Change-Record: BL-20270102-63"` 定位提交，使用 `git revert` 回退，保留其他改动及已发布标签。
