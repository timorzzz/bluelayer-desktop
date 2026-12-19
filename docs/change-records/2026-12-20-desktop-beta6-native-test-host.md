# 修正桌面原生测试环境与权限文件生成

记录编号 `BL-20261220-13`，北京时间 `2026-12-20 04:10:02 +08:00`。应用版本 `1.0.7-beta.6`，基线 `cbc5ae38052eb41d06e6bd94a7e2f149d0564d34`。

## 原因与范围

[首次验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50532316892)中 macOS 和 Ubuntu 通过。Windows 的内核、IPC 和服务测试通过，桌面库测试程序在进入测试前出现 0xc0000139。其测试可执行文件没有通过 Tauri 给正式应用添加的 Windows 公共控件清单。[后续验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50533670190)中 macOS、Ubuntu 复用依赖缓存后没有重新生成 Tauri 插件权限描述。

- packaging/check-target.sh 和 scripts/windows-test-manifest.mjs 检查 Cargo 返回的当前桌面库测试程序。只有启动探测返回指定错误时，才用 Windows SDK 和锁定 tauri-build 的公共控件清单修复该测试程序，复测启动后继续原有所有断言。其余故障正常报错。没有更改应用清单、桌面业务代码或系统组件。
- .github/workflows/verify-beta6.yml 在缓存恢复后重新生成仓库内和 Git 依赖的 Tauri 插件权限文件。保留测试依赖缓存，新的提交替代同分支的过期检查，避免重复运行。没有打包或发布步骤。

## 验证

已核对 Cargo.lock 与本地 tauri-build 2.5.6 的清单。脚本通过 `node --check`、`bash -n` 及工作流 YAML 解析，`node --test scripts/tests/mode-routing.test.mjs` 10 项通过。三端原生复验结果待本次提交后记录。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-13"` 定位提交，执行 `git revert <提交号>`，不改写共享历史。回退后旧版需要重新同步已清理的订阅。
