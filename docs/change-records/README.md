# Bluelayer 变更记录

本目录保存开发记录，`Changelog.md` 保存面向用户的更新说明，Git 保存每次提交的完整代码差异。三者一起用于定位问题和回溯改动。

时间统一使用北京时间 `Asia/Shanghai`（UTC+08:00）。记录从 2026-11-15 开始建立；较早时间来自 Git 的实际提交时间。

## 当前记录

| 记录时间 | 记录编号 | 应用版本 | 改动与详细记录 |
| --- | --- | --- | --- |
| 2026-12-13 03:06:52 +08:00 | BL-20261213-ANDROID-HEAP | 手机 0.2.6 / TV 0.2.4 | [四架构 APK 的构建内存](2026-12-13-android-packaging-memory.md) |
| 2026-12-13 03:03:08 +08:00 | BL-20261213-ANDROID-LOOPBACK | 手机 0.2.6 / TV 0.2.4 | [发布构建的回环域名规则](2026-12-13-android-loopback-lint.md) |
| 2026-12-13 02:59:30 +08:00 | BL-20261213-ANDROID-CI | 手机 0.2.6 / TV 0.2.4 | [Android 构建测试的模块与刷新等待](2026-12-13-android-ci-tests.md) |
| 2026-12-13 02:57:42 +08:00 | BL-20261213-ANDROID | 手机 0.2.6 / TV 0.2.4 | [Android 基线及自动构建](2026-12-13-android-baselines.md) |
| 2026-12-11 20:07:41 +08:00 | BL-20261211-DESKTOP | 1.0.7-beta.4 | [桌面客户端独立维护仓库](2026-12-11-desktop-repository.md) |
| 2026-12-10 00:40:27 +08:00 | BL-20261210-02 | 1.0.7-beta.4 | [Linux 与 macOS 智能代理默认分组复核](2026-12-10-unix-smart-route-check.md) |
| 2026-12-10 00:18:24 +08:00 | BL-20261210-01 | 1.0.7-beta.4 | [智能代理默认线路分组](2026-12-10-smart-route-default.md) |
| 2026-12-09 23:55:10 +08:00 | BL-20261209-03 | 1.0.7-beta.3 | [Windows 自动登录线路恢复及公告链接](2026-12-09-windows-routes-and-announcements.md) |
| 2026-12-09 23:35:37 +08:00 | BL-20261209-02 | 1.0.7-beta.2 | [修复 Windows 开启虚拟网卡会关闭系统代理](2026-12-09-windows-tun-proxy.md) |
| 2026-12-09 23:01:02 +08:00 | BL-20261209-01 | 1.0.7-beta.1 | [会话、代理状态与订阅回归](2026-12-09-local-desktop-beta.md) |
| 2026-11-18 13:46:04 +08:00 | BL-20261118-02 | 1.0.6 | [修正模式测试默认使用 runner 架构导致 macOS sidecar 资源缺失](2026-11-18-mode-test-package-target.md) |
| 2026-11-18 12:49:32 +08:00 | BL-20261118-01 | 1.0.6 | [修复全局出口、模式状态同步及切回规则无法恢复，增加真实流量回归](2026-11-18-proxy-mode-routing-recovery.md) |
| 2026-11-17 11:11:09 +08:00 | BL-20261117-05 | 1.0.6 | [对照官方最新稳定版与开发版 macOS 服务安装实现](2026-11-17-upstream-macos-service-review.md) |
| 2026-11-17 11:04:05 +08:00 | BL-20261117-04 | 1.0.6 | [限定 macOS 修复 IPC 绑定 unsupported，保留 Windows/Linux 行为](2026-11-17-macos-ipc-listener-mode.md) |
| 2026-11-17 01:34:16 +08:00 | BL-20261117-03 | 1.0.6 | [修正应用侧 Unix 编译错误，限定 TUN 修改范围并补充类型检查](2026-11-17-unix-service-compile-fix.md) |
| 2026-11-17 01:13:12 +08:00 | BL-20261117-02 | 1.0.6 | [服务启动就绪修复与三端脱敏失败诊断](2026-11-17-service-startup-diagnostics.md) |
| 2026-11-17 00:07:30 +08:00 | BL-20261117-01 | 1.0.6 | [服务架构修复的三端兼容性复核与验证范围](2026-11-17-cross-platform-service-audit.md) |
| 2026-11-16 23:51:13 +08:00 | BL-20261116-03 | 1.0.6 | [修复 Intel macOS 服务资源架构混装及安装失败](2026-11-16-macos-service-target.md) |
| 2026-11-16 01:16:16 +08:00 | BL-20261116-02 | 1.0.6 | [修正三端真实内核测试的启动就绪误判](2026-11-16-core-smoke-readiness.md) |
| 2026-11-16 00:51:53 +08:00 | BL-20261116-01 | 1.0.6 | [启动登录服务检测、网络提示与恢复重试](2026-11-16-login-network-preflight.md) |
| 2026-11-15 23:34:42 +08:00（23:52:56 补充） | BL-20261115-03 | 1.0.6 | [内核线路读取兼容、脱敏诊断与三端打包测试](2026-11-15-core-snapshot-compatibility.md) |
| 2026-11-15 22:49:31 +08:00 | BL-20261115-02 | 1.0.6 | [订阅激活、线路就绪与脱敏日志；对比正常版本 a83dc92](2026-11-15-profile-activation-diagnostics.md) |
| 2026-11-15 21:52:35 +08:00 | BL-20261115-01 | 1.0.6 | [修复登录错误乱码，建立变更归档](2026-11-15-login-error-encoding.md) |

本次对应的提交可通过唯一编号查询：

```powershell
git log --all --fixed-strings --grep="Change-Record: BL-20261115-01" --format="%h %aI %s"
```

## 已有历史基线

下列为 2026-11-15 从 Git 历史补录的近期基线摘要，不表示本次重新修改或重新验证了这些历史功能。更早的全部变更保留在 Git 历史中。

| 原提交时间 | 提交 | 变更摘要 |
| --- | --- | --- |
| 2026-05-18 11:33:55 +08:00 | `2545970` | 隔离当前进程的代理环境变量；面板请求直连优先，失败后可尝试已启用的系统代理。 |
| 2026-05-09 00:37:34 +08:00 | `2c9e2e3` | 修复 Unix 服务 IPC 路径被移动后仍被日志引用导致的 Rust 编译错误。 |
| 2026-05-09 00:27:51 +08:00 | `0618b47` | 修复严格 Clippy 检查，并调整服务、托盘和窗口等相关代码。 |
| 2026-05-09 00:19:46 +08:00 | `71dadc8` | 隔离 Bluelayer 与原版 Clash Verge 的服务、IPC、端口和运行时配置。 |
| 2026-05-06 17:16:43 +08:00 | `96147c4` | 恢复托盘状态图标提示。 |

## 查找与对比

在项目根目录执行：

```powershell
# 查看完整提交历史与北京时间偏移。
git log --all --format="%h %aI %s"

# 按关键字查找开发记录。
rg -n "乱码|登录|代理|托盘" docs/change-records Changelog.md

# 查看一条历史提交的说明及完整差异。
git show 2545970

# 从本次记录查出对应提交，再比较改动。
$changeCommit = git log main --fixed-strings --grep="Change-Record: BL-20261115-01" --format="%H" -1
git show --stat $changeCommit
git diff 2545970 $changeCommit -- src/services/bluelayer.ts src/utils/bluelayer-payload.ts
```

## 回溯与回退

先检查 `git status` 并妥善保存本地未提交改动。需要检查旧版时，在独立目录检出历史代码：

```powershell
git worktree add --detach ../bluelayer-inspect-2545970 2545970
```

需要撤销已发布的某次修改时，先从记录找到提交，再创建反向提交：

```powershell
$changeCommit = git log main --fixed-strings --grep="Change-Record: BL-20261115-01" --format="%H" -1
git revert $changeCommit
```

回退后应重新验证、增加回退记录并提交推送。若后续代码依赖该修改，先处理依赖和冲突；不要直接强制覆盖远端历史。

## 后续维护

后续每批修改新增一条带时间的记录，写清问题、修改范围、验证结果、基线提交和回退方式，并在提交正文中加入 `Change-Record: 记录编号`。提交后可按编号检索到真实提交哈希；构建和安装包验证结果在完成后补充，避免把静态检查写成三端实测通过。
