# 保留重启前保存的代理端口

- 记录编号 BL-20261225-41
- 时间 2026-12-25 00:57:57 +08:00（Asia/Shanghai）
- 桌面源码 1.0.7-beta.10，基线 `1e1113d8148f6ad57357df3317c93e3587697f44`
- 涉及 Windows x64、macOS Apple 芯片和 Intel、Ubuntu amd64

## 现象与原因

Windows 用户反馈在 beta.9 中将混合代理端口从 17897 改为 7897，保存后生效，完全退出再打开时恢复为 17897。每次启动时，`IVerge::new` 都会按端口数字识别旧默认值并写回偏好。运行配置在订阅处理后优先采用这些偏好，因此端口随之改变。使用原版 Rust 迁移函数的隔离测试复现了这个问题，7890、24010 和 65535 等对照值保持不变。

## 修改范围

- `src-tauri/src/config/verge.rs` 删除按数字改写用户偏好的迁移，保留初次安装的 17895 至 17899 默认值及原有首页兼容处理。旧版已经覆盖的偏好无法据此还原，用户需在升级后重新保存一次。
- `src-tauri/src/config/config.rs` 将偏好作为运行时端口同步函数的参数，保留原有开关与覆盖顺序。增加临时偏好文件的保存、重复加载、退出写回及订阅端口覆盖回归用例。
- `src-tauri/src/core/manager/config.rs` 在现有真实内核测试中增加重复启动、运行配置确认和本机 7897 的 SOCKS5 握手。仅保存合成偏好，运行配置仍通过标准输入传入。
- `src/utils/account-ports.ts`、`src/components/setting/{setting-clash.tsx,setting-verge-advanced.tsx,mods/clash-port-viewer.tsx}` 和 `scripts/tests/account-ports.test.mjs` 统一设置页与弹窗在偏好缺失时的回退值，保留用户端口及原有冲突回退行为。
- `.github/workflows/verify-beta6.yml` 将验证扩展到 beta.10 开发分支和新增端口测试。同步 `package.json`、`Cargo.lock`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`README.md`、`Changelog.md` 和变更记录索引。本次不发布安装包。

## 本地验证

- `node --test scripts/tests/*.test.mjs` 通过 149 项，其中端口相关测试通过 6 项。
- 临时 React 与 jsdom 测试模拟三个平台的 Tauri 接口、配置和弹窗，39 项检查通过，包括 7897 保存、重建缓存、冲突恢复与独立端口开关。
- `rustfmt --edition 2024 --check` 检查三个变更的 Rust 文件通过，`git diff --check` 通过。
- 四个构建目标的类型检查、编译、偏好文件读写和真实内核测试等待 GitHub Actions。尚未在用户机器上重启桌面应用。

## 回退

通过 `git log --grep='Change-Record: BL-20261225-41'` 定位提交，再用 `git revert` 回退该提交。旧版启动时会重新执行端口迁移。回退前记下自定义值。
