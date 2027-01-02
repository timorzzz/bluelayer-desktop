# 修复 Windows 旧版升级与虚拟网卡服务卸载状态

- 记录编号 BL-20270102-73
- 北京时间 2027-01-02 16:13:00 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12 后续（源码，未打包）
- 基线 e119d2dcfed8ddd737cabe00be3e90ab9417fa67

## 原因与行为

- 用户从 beta.10 或更早版本升级后，重启仍能使用虚拟网卡，系统查询服务返回 1060。管理员可以使用独立内核，不能据此认定后台服务已注册。管理员没有服务时展示安装扳手，启用网卡时先提醒安装将重启内核。开关变化与配置事件同步刷新注册和运行状态。IPC 已就绪或内核已由服务承载时，旧的未注册缓存不再阻止重新检查。确认卸载后再查注册，缺失或无法确认时不关闭网卡。
- Windows 两个安装包共用的 NSIS 升级向导默认先执行旧卸载器。旧卸载器会直接移除服务，未留下可识别文件对时新安装器可能不恢复。仅在升级并选择先卸载时先读取服务启动类型，安装阶段仅在没有新式偏好时补充恢复标记。保留禁用、主动删除及清空资料选择，不从用户目录运行服务文件。已经丢失注册并记录不恢复的电脑通过设置手动安装。
- 用户另报告服务助手退出码 1，26 毫秒后查询服务返回 1060。Windows 标记删除后可能仍有其他查询句柄。助手释放手中句柄后进行最长 15 秒的只读复查，只有系统确认 1060 才结束等待。客户端兼容旧助手的退出码 1，最多另等 2 秒，须确认服务不存在且自动恢复已关。保留授权、权限、查询和其他退出码错误。不卸载共享 Wintun。

## 范围

Windows 普通版和内置 WebView2 版。涉及 src/components/shared/proxy-control-switches.tsx、src/hooks/use-service-uninstaller.ts、src/hooks/use-tun-mode.ts、src/pages/_layout/hooks/use-layout-events.ts、src-tauri/packages/windows/installer.nsi、src-tauri/src/core/service.rs、crates/clash-verge-service-ipc 的 Windows 查询、助手、测试与模块导出，scripts/tests 的前端、NSIS 及 Windows 卸载测试，.github/workflows/windows-service-recovery.yml 与 Changelog.md。没有修改 macOS 和 Linux 服务操作、发布版本或安装包。

## 验证

- [已发布版本直接覆盖](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53270078837) 11 项通过。[旧卸载器对照](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53270330200) 7 项通过。原安装包在构造的缺少当前用户旧文件对场景复现服务丢失。测试驱动编译上述 NSIS 函数后，两个版本都能恢复服务，禁用、清空及明确移除场景都未恢复。无法确定用户原机曾经走过哪条升级路径。
- 本地 node --test scripts/tests/*.test.mjs 通过 199 项。临时 jsdom 与真实 React Query 组件交互验证 7 个模拟场景通过。修改的 Rust 文件通过 rustfmt --edition 2024 --config skip_children=true --check，git diff --check 通过。
- 待 Windows CI 编译并验证真实的 SCM 延迟删除、恢复流程、双内核及桌面源码。用户真机安装向导、提权和 GUI 操作待验证。

## 回退

通过 git log --grep='BL-20270102-73' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
