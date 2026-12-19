# 在 Windows 测试程序最后一次链接后检查清单

记录编号 `BL-20261220-14`，北京时间 `2026-12-20 04:30:02 +08:00`。应用版本 `1.0.7-beta.6`，基线 `c56d17439459a5cace129222841dff79a47f9965`。

## 原因与范围

[上一轮三端验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50534106214)中，Ubuntu 和 macOS 全部通过。Windows 首次检查明确复现 0xc0000139，嵌入 Tauri 公共控件清单后测试列表可读取。随后 Cargo 重新链接，覆盖该程序，再次启动失败。

- 更新 packaging/check-target.sh、scripts/windows-test-manifest.mjs 和 .github/workflows/verify-beta6.yml。只给 Windows 桌面库测试指定 Cargo runner，每次重链接后对实际即将运行的测试程序做原有启动探测，再透传本次测试参数和失败状态。
- 固定允许操作的目录及测试文件名，按脚本所在路径解析工作区，适应 Cargo 使用包目录作为运行目录的情况。没有修改生产二进制、内核或打包参数。

## 验证

`bash -n packaging/check-target.sh`、`node --check scripts/windows-test-manifest.mjs`、`git diff --check` 通过。路由测试 10 项通过。Windows 后续实测待三端工作流运行。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-14"` 定位提交，执行 `git revert <提交号>`，不改写共享历史。回退后旧版需要重新同步已清理的订阅。
