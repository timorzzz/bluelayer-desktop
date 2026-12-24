# 桌面代理端口重启回归结果

- 记录编号 BL-20261225-42，时间 2026-12-25 01:19:02 +08:00（Asia/Shanghai）
- 版本 1.0.7-beta.10，基线及受测提交 [d6c4d3d](https://github.com/timorzzz/bluelayer-desktop/commit/d6c4d3ddad3c3efe1eb02d197a6f49c9ad1a281d)
- 对应修复 [BL-20261225-41](2026-12-25-desktop-beta10-ports.md)
- 本次补录验证结果，仅修改此文档和变更记录索引，未改动应用、构建脚本或发布文件。

## 验证结果

[四个目标的 GitHub Actions 任务](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51629769819) 全部成功。各目标均运行 `pnpm run typecheck`、`node --test scripts/tests/*.test.mjs`、`bash packaging/check-target.sh "$BLUELAYER_BUILD_TARGET"` 和 `verify-beta6.yml` 中的原生测试。下表的 46 项为最后一组桌面 Rust 测试，包含新增端口测试及真实内核启动测试。

| 目标与日志 | 前端测试 | 桌面 Rust 测试 | 7897 本地握手 |
| --- | --- | --- | --- |
| [x86_64-unknown-linux-gnu](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51629769819/job/159585932214) | 149 通过 | 46 通过 | 正式版和 Alpha 各两次通过 |
| [x86_64-pc-windows-msvc](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51629769819/job/159585932499) | 149 通过 | 46 通过 | 正式版和 Alpha 各两次通过 |
| [x86_64-apple-darwin](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51629769819/job/159585932531) | 149 通过 | 46 通过 | 正式版和 Alpha 各两次通过 |
| [aarch64-apple-darwin](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51629769819/job/159585932537) | 149 通过 | 46 通过 | 正式版和 Alpha 各两次通过 |

- `saved_ports_survive_repeated_loads_and_profile_overrides` 检查新安装混合端口为 17897。依次保存 7897、24010、17897、65535，分别重新加载两次，验证读取未改变文件内容、退出写回后的值以及运行配置中的端口。也检查各平台支持的独立端口。
- `real_core_confirms_startup_hot_reload_and_clear` 中的 `verify_saved_mixed_port` 使用临时偏好文件及合成配置。每次重新加载后将保存的 7897 覆盖到初始值为 17897 的配置上，通过标准输入启动新的 Mihomo 进程，核对 IPC 运行配置并对 127.0.0.1 的 7897 端口发起 SOCKS5 握手。四个目标、两种内核各两次，合计 16 次通过。
- 已将受测提交快进合入 `main`。[主分支复核](https://github.com/timorzzz/bluelayer-desktop/actions/runs/51632858647) 通过。
- 未生成安装包，未在用户机器上进行完整桌面应用退出与重启、系统代理或实际外网访问测试。旧版已经覆盖的端口需在升级后重新保存一次。

## 回退

如需撤回本记录，使用 `git log --grep='Change-Record: BL-20261225-42'` 定位提交后执行 `git revert`。源码回退见 BL-20261225-41。
