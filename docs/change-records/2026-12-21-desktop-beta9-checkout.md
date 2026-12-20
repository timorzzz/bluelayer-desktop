# 桌面网页加载、充值到账与套餐同步

- 记录编号 BL-20261221-36
- 北京时间 2026-12-21 02:31:11 +08:00
- 版本 1.0.7-beta.9
- 基线 `7ace23f59eb32a80e8dae60493d0cb7239c7537e`

## 原因与范围

Windows、macOS 和 Ubuntu 共用的登录页公开表单会直接弹出空窗口。已登录用户完成支付后仍需自行返回和刷新。此轮仅修改桌面源码和验证流程，保留已发布的 beta.8 安装包。

## 改动

- `src/services/bluelayer.ts`、`src/services/cmds.ts`、`src/utils/panel-checkout.ts` 及 `src/components/bluelayer` 的登录门页和网页弹窗共用加载、失败与重试状态。公开页面不传入会话。无套餐用户可直接充值。
- `src-tauri/src/cmd/panel.rs`、`panel/checkout.rs`、`checkout-observer.js` 和 `src-tauri/src/lib.rs` 只在登录面板同源 HTTPS 收银页接入回执监听，不给网页新增客户端命令权限。窗口标识、登录摘要、开窗前的余额与套餐基线、订单状态只存于进程内。回执最多跟踪 30 分钟，主窗口重建后可继续核对。用户换号或退出后旧回执失效。
- 订单创建后只查询支付状态，确认已支付后还要确认同一用户余额增加。充值码成功也需核对余额。充值只更新余额，用户自主决定是否打开购买页。购买成功回执需再核对同一用户的有效套餐变化，重复购买同一套餐时等待至少 30 秒再核对扣款。复用现有内存线路刷新，失败后可手动重试。
- `package.json`、`Cargo.lock`、`src-tauri/Cargo.toml` 和 `src-tauri/tauri.conf.json` 同步版本。更新 README、Changelog、`scripts/tests` 的会话、网络与网页监听测试和 `.github/workflows/verify-beta6.yml` 的分支及测试过滤器。

## 验证

- `node --test scripts/tests/*.test.mjs` 147/147 通过，覆盖延迟到账、已取消订单、重复回调、换号、轻量唤醒、首次开通、续费和线路同步失败。
- 本地隔离测试以 `cargo test --offline` 验证网页加载与回执判断，8 项通过，另加临时的登记清理及序列化用例后共 10 项通过。对相同模块用 `cargo check --offline --tests --target x86_64-pc-windows-msvc` 检查 Tauri 接口及命令注册通过。使用模拟 XHR 验证 Rust 生成的脚本。
- React 模拟界面验证了加载顺序、充值引导、取消与重试。本地为部分源码镜像，缺少完整前端依赖，完整类型检查和各平台原生测试交由 CI。未在真实 WebView 上付款、未打包。

## 回滚

以 `Change-Record: BL-20261221-36` 查找提交，用 `git revert` 回退本次变更，保留后续无关改动。无持久化订单格式迁移。
