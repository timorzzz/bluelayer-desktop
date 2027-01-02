# 三端首页严格校验双目标 HTTPS 延迟

- 记录编号 BL-20270102-64
- 北京时间 2027-01-02 14:46:57 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12（未发布）
- 基线 f8bef4f57a6488d6d95779b2c941e3510b6c75ce

## 原因与修改

旧版可能把被重定向或返回错误页的正延迟当成成功。刷新后可能取到旧分组，加载等待也占用测速并发。

- Windows 两种安装模式、macOS 双架构和 Ubuntu 共用首页、use-home-routes、route-latency 和 core_snapshot 命令。通过 bluelayer-core-snapshot 的本地 IPC 请求固定 HTTPS 目标，验证 expected=204 对应的新记录。支持单个提供商节点。
- 每条依次测试 Cloudflare 和 Google，首次两次中有失败就补测最先失败的目标一次。保留最低有效毫秒数。上限 10 个并发任务，帧更新与调度解耦。
- 修复刷新快照、按钮竞争、旧任务污染、订阅缓存隔离和无响应提示。保留现有分组优先级、选择、统一延迟设置和界面布局。
- 同步四处版本号、说明文档和测试。verify-beta6.yml 使用 prepare-beta6-tests.sh 校验并提取既有 beta.11 资源，新增回环 HTTPS 实核验证，不生成安装包。

## 验证

- 本地 node --test scripts/tests/*.test.mjs 通过 188 项。模拟 45 条线路，30 条成功和 15 条全失败，峰值 10，共 105 个样本，暂停动画帧仍能完成队列。
- node --check scripts/tests/strict-delay-smoke.mjs、bash -n scripts/prepare-beta6-tests.sh、修改的 Rust 源码 rustfmt --check 和 git diff --check 通过。
- 类型检查、原生回归、稳定与 Alpha 双内核的 HTTPS 回环验证待跨平台工作流执行。尚未使用真实订阅或打包。

## 回退

通过 git log --grep='BL-20270102-64' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
