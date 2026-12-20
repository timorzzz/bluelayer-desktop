# 桌面网页与套餐同步验证结果

- 记录编号 BL-20261221-37
- 北京时间 2026-12-21 02:53:00 +08:00
- 版本 1.0.7-beta.9
- 基线 `8efe2c3bbca3efab0df75d7cc4ecd27d338bee1e`

## 验证范围

补记 BL-20261221-36 的三端验证。主分支以快进方式同步至 [已验证的源码](https://github.com/timorzzz/bluelayer-desktop/commit/8efe2c3bbca3efab0df75d7cc4ecd27d338bee1e)。以下统计每个目标独立执行的前端回归和最后一组 Rust 桌面测试，单独执行的服务、路由和 IPC 测试另计。

| 平台 | 前端用例 | 桌面专项 | 类型检查 |
| --- | --- | --- | --- |
| [Windows Server 2022 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50663629336/job/156331714479) | 147 通过 | 45 通过 | 通过 |
| [Ubuntu 22.04 amd64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50663629336/job/156331714691) | 147 通过 | 45 通过 | 通过 |
| [macOS 15 Apple 芯片](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50663629336/job/156331714633) | 147 通过 | 45 通过 | 通过 |
| [macOS 15 Intel 重跑](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50663629336/job/156336129430) | 147 通过 | 45 通过 | 通过 |

- [平台工作流](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50663629336) 执行了 `pnpm run typecheck`、`node --test scripts/tests/*.test.mjs`、`bash packaging/check-target.sh "$BLUELAYER_BUILD_TARGET"` 和 `cargo test --locked` 专项测试。已从四份日志核对公开页面加载、回执类型和订单匹配、会话及窗口的一次性确认用例。
- Intel Mac [首次执行](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50663629336/job/156331714781) 通过网页和回执测试，桌面专项中 44 项通过，1 项未通过。原有 `real_core_confirms_startup_hot_reload_and_clear` 等待 Alpha 内核热重载确认超时。仅重跑此目标，未调整源码、超时时间或测试条件，重跑通过。首次超时原因未确定。
- 在本地临时 HTTPS 服务上用 jsdom 和实际 XHR、fetch 请求验证 Rust 生成的监听脚本。模拟网页发出 6 次请求，监听器没有额外发起交易，原响应可读取，页面标题已恢复。以 React 组件、实际会话逻辑和模拟原生命令串联测试无套餐页、延迟到账、主动进入购买页、首次开通和线路生效。
- [主分支检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50665776404) 再次执行前端测试和类型检查，通过。

## 限制和回滚

没有调用真实充值或购买接口，没有验证真实支付渠道和桌面 WebView 的联动。未打包或发布新安装包。此提交仅增加验证记录和更新索引。可按 `Change-Record: BL-20261221-37` 查找提交并用 `git revert` 回退文档。若需回退功能，另行回退 BL-20261221-36。
