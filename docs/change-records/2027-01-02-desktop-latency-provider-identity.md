# 避免跨提供商同名线路误用延迟

- 记录编号 BL-20270102-65
- 北京时间 2027-01-02 14:51:53 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12（未发布）
- 基线 2147f668841a0b460e53d334d9b6f28bb886259d

## 原因与修改

分组快照只含成员名称。不同提供商的线路同名且均无顶层记录时，原有元数据合并顺序不能确定应该测试谁。

Windows、macOS、Ubuntu 的 src/services/cmds.ts 保留原分组与展示记录，单独标记归属不明的名称。src/hooks/use-home-routes.ts 保留这些线路供用户选择，延迟显示 `--` 并排除在本次测速统计外。顶层记录和唯一提供商仍按原计划测试。更新首页测试、Changelog.md 和 docs/desktop-latency.md。没有调整内核、UI 布局或打包配置。

## 验证

- 本地 node --test scripts/tests/*.test.mjs 通过 189 项。新增用例从模拟快照运行 calcuProxies，验证同名冲突、顶层优先、Inline 唯一归属和旧缓存隔离。git diff --check 通过。
- [上一提交的工作流](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53262177584)已在 Windows、Ubuntu 和两种 macOS 上通过前端、原生控制器及双内核严格 HTTPS 测试步骤。完整回归以本次提交的验证结果为准。未生成安装包。

## 回退

通过 git log --grep='BL-20270102-65' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
