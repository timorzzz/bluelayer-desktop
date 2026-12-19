# 修正网页加载初始状态的语法

记录编号 `BL-20261220-03`，北京时间 `2026-12-20 01:12:44 +08:00`。应用版本 `1.0.7-beta.4`，基线 `6804e7cb6deedf221adf5c4221d6f116864edab4`。适用于 Windows、Ubuntu、macOS 的共用前端。

## 原因及范围

[首次检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50515623662)的 102 项测试通过，随后完整类型检查在 `src/services/bluelayer.ts` 第 158 行报告 TS1005。测试的单文件转译可以在语法错误后继续生成代码。将默认状态对象内的分号更正为逗号，同步 `docs/change-records/README.md`。加载提示和网页行为保持不变。

## 验证和回滚

使用 TypeScript 6.0.2 的 `transpileModule` 开启 `reportDiagnostics` 检查上一提交更改的四个前端文件，均无语法诊断。重新执行 `node --test scripts/tests/*.test.mjs`，102 项通过。执行 `git diff --check` 通过。完整类型检查由推送后的仓库工作流执行，未打包或进行原生实机测试。

可用 `git log --fixed-strings --grep="Change-Record: BL-20261220-03"` 定位并执行 `git revert <提交号>`。单独撤销将恢复语法错误。如需回退整个网页加载功能，按从新到旧的顺序同时回退本提交和 `BL-20261220-02`。
