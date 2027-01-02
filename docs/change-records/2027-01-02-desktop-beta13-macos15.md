# 在 macOS 15 上并行核对两份 DMG 的服务升级

- 记录编号 BL-20270102-80
- 北京时间 2027-01-02 17:08:14 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.13（未发布）
- 基线 e6216244fe07d58df890920924cf3548f25da0df

## 范围和验证

[macOS 服务验收](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53275634829)的 Intel 任务已通过，Apple 芯片任务仍在排队。本次将 macos-acceptance-beta13.yml 的 Apple 芯片测试机调整为项目已有的 macos-15 标签，验证 macOS 15 的两套架构。原生构建和启动测试已在 macOS 26 Apple 芯片和 macOS 15 Intel 上通过。

保留相同的构建提交、成品哈希、升级路径和所有断言。工作流 YAML 和脚本语法检查通过。未修改服务程序或重新构建安装包，成品服务验证待运行。

## 回退

通过 git log --grep='BL-20270102-80' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
