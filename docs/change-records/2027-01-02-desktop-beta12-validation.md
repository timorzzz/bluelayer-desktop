# 记录双内核延迟验证和三端回归结果

- 记录编号 BL-20270102-66
- 北京时间 2027-01-02 15:16:03 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12（未发布）
- 基线 c431e887fdf65267d1f0835b311c258efaaffa32

## 范围

Windows x64、macOS Intel、macOS Apple 芯片、Ubuntu 22.04 amd64 的 [beta.12 源码](https://github.com/timorzzz/bluelayer-desktop/commit/c431e887fdf65267d1f0835b311c258efaaffa32) 已同步 main。此记录只更新 docs/change-records 和索引，补全 BL-20270102-64 与 BL-20270102-65 的验证结果。

## 结果

[跨平台验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53262650168) 的四项任务全部成功。每项均执行 pnpm run typecheck、node --test scripts/tests/*.test.mjs、Rust 控制器与本地 IPC、服务探测、路由、内存配置及面板功能回归。使用校验 SHA-256 后的 beta.11 现有安装包提取内核。

| 运行器 | 前端测试 | 稳定内核 | Alpha 内核 | HTTPS 回环 |
| --- | --- | --- | --- | --- |
| [Windows 2022 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53262650168/job/164945047021) | 189/189 | v1.19.34 | 8800161 | 通过 |
| [macOS 15 Intel](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53262650168/job/164945047038) | 189/189 | v1.19.34 | 8800161 | 通过 |
| [macOS 15 Apple 芯片](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53262650168/job/164945046740) | 189/189 | v1.19.34 | 8800161 | 通过 |
| [Ubuntu 22.04 x64](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53262650168/job/164945047000) | 189/189 | v1.19.34 | 4b229ff | 通过 |

- scripts/tests/strict-delay-smoke.mjs 通过真实命名管道或 Unix 套接字测试 Selector 和 Inline 单节点。独立 HTTPS 服务验证了 HEAD、204、200、302、500、超时以及重复访问。Rust 的 strict_delay_loopback 在每个内核上单独执行，只有 204 通过。
- Ubuntu 验证机从公网对两个 generate_204 地址分别发送 HEAD，不跟随重定向。cp.cloudflare.com 和 www.google.com 均返回 204。此结果仅代表运行器当时的直连网络。
- 本地模拟 45 条线路的并发测试暂停了动画帧，30 条双测成功、15 条全失败，共发起 105 次调用，并发峰值 10。这里的数量是测试样本数，开启统一延迟时内核可对每个样本发两次 HEAD。
- [主分支复检](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53264946323) 通过前端测试和完整类型检查。

## 未覆盖

没有使用真实用户订阅，没有生成或安装 beta.12 安装包，没有做终端设备的交互验收。Windows 两种安装方式共用此次修改的逻辑。无法确定归属的同名提供商线路保留选择功能，不参与测试。

## 回退

通过 git log --grep='BL-20270102-66' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
