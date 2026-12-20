# 轻量模式唤醒直接恢复首页和内存线路

记录编号 BL-20261220-21，北京时间 2026-12-20 15:43:38 +08:00。应用版本 1.0.7-beta.7，基线 d46697bcaf315f7ac5e5add35565f720434f965d。

## 原因

轻量模式会销毁主窗口，但后台进程中仍保留线路。重新创建的前端原来会走普通启动流程，再次向面板验证账号并显示登录提示。短时间内没有读到内核线路时，还可能重新下载并应用订阅。

## 修改范围

- Windows、macOS 和 Ubuntu 共用同一实现。在 `src-tauri/src/module/lightweight_session.rs` 中保留一次性恢复标记。`cmd/managed.rs` 在内存订阅激活成功时绑定会话和订阅的摘要，清理订阅时作废。进程退出后标记自然失效。新增命令在 `lib.rs`、`module/mod.rs` 注册。
- `module/lightweight.rs` 和 `utils/window_manager.rs` 仅在主窗口销毁成功后设置标记。`utils/resolve/window.rs` 让新窗口回到首页，传给启动画面的提示只控制显示。
- `src/index.html`、`src/main.tsx`、`src/pages/home.tsx` 在渲染前完成会话恢复，语言初始化出错时也等待恢复。线路读取期间先显示首页，连接按钮沿用原有的操作限制。
- `src/services/bluelayer.ts`、`src/services/cmds.ts` 和 `src/utils/bluelayer-diagnostics.ts` 核对加密会话、有效期、套餐、订阅摘要与后台内存状态。匹配时跳过启动登录和订阅获取。临时读不到代理列表时只重试本地读取，切换账号、退出或刷新时停止旧任务。未新增订阅或运行配置文件。
- 正常退出后重新启动、旧会话迁移、账号切换、会话或套餐失效、内存线路确实丢失均保留正常校验或恢复路径。手动同步与原 24 小时刷新时间不变。休眠期间到期的同步在恢复后执行。服务端新发生的套餐变更会在下次正常同步或完整启动时核对。
- `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`Cargo.lock` 和 `Changelog.md` 更新至 beta.7。新增前端和原生回归测试，复用 `.github/workflows/verify-beta6.yml` 对 beta.7 开发分支执行源码检查并加入新模块测试。未触发打包工作流。

## 本地验证

- `node --test scripts/tests/*.test.mjs` 通过 121 项，含 `scripts/tests/bluelayer-session.test.mjs` 中新增的 7 项。覆盖重复唤醒、慢响应、定时和手动同步、身份和订阅不匹配、旧会话迁移、线路丢失和退出竞态。
- `tsc --noEmit` 通过。使用原始 tsconfig、项目全量前端源码和锁定的插件类型声明。直接依赖采用锁定版本，间接依赖由 npm 解析。
- 本地临时测试用 jsdom 和 React 服务端渲染运行 12 项入口与首页检查，含加载遮罩、预加载异常回退、线路未准备好与按钮状态。外部接口由测试替身提供。
- 使用 beta.6 Ubuntu 的稳定版、Alpha 版真实 Mihomo 内核与本机 IPC，模拟面板、原生窗口生命周期及前端重建。每个内核连续唤醒 10 次，登录、用户信息校验、订阅下载均为 0 次。另模拟 1.4 秒本地读取故障，恢复后能读出线路。手动同步、触发原定时回调、完整重启各重新获取一次订阅。
- Rust 1.91.0 单独执行 `rustc --test` 的会话模块测试，3 项通过。`rustc --test --emit=metadata` 针对 Windows x64、Linux x64、macOS Intel 和 Apple Silicon 均通过。使用 Tauri 2.10.3 对新增命令、参数和窗口相关代码执行 Windows x64 定向 `cargo check --tests`，非目标依赖用测试替身。改动的 Rust 源码通过 rustfmt，差异通过 git diff --check。
- 本记录仅涵盖本地验证，尚未验证三端完整原生应用及真实托盘交互。没有打包或更新发布文件。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-21"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
