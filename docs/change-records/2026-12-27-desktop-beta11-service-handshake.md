# 独立校验 Windows 服务通信版本并隐藏维护窗口

- 记录编号 BL-20261227-54
- 北京时间 2026-12-27 22:22:05 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11
- 基线 `7c0fafce13095cd1acffb0c996066eee359cf8ee`

## 原因与调整

[首次 Windows 验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52121869103) 的 NSIS 预处理通过。独立构建服务时，复用完整客户端模块依赖仅在 client 特性下定义的 JsonConvert，产生 E0432 和 E0599。将助手的 IPC 校验限定为询问服务版本及响应码，在超时内等待就绪。桌面客户端保持原来的模块开关。

安装模板使用隐藏控制台的 nsExec 调用助手，设置等待上限并检查明确的成功返回值。未更改设置页和其他平台。涉及 crates/clash-verge-service-ipc/src 下的 lib.rs 与 windows_service.rs、Windows 安装模板及对应的两份测试。

## 验证

本地 rustfmt --check、git diff --check 与 node --test scripts/tests/windows-installer-recovery.test.mjs 均通过，8 项安装回归通过。Windows 独立构建及系统测试和 NSIS 预处理将重新执行。不打包。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-54"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
