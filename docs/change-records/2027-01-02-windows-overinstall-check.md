# 增加旧版直接覆盖安装的 Windows 回归检查

- 记录编号 BL-20270102-71
- 北京时间 2027-01-02 16:06:17 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12 后续（源码，未打包）
- 基线 e119d2dcfed8ddd737cabe00be3e90ab9417fa67

## 原因与范围

用户报告从 beta.10 或更早版本升级后，开关可用，重启后卸载图标仍灰，SCM 查询返回 1060。以往验收包含保留资料卸载再重装，另需验证直接覆盖。这是验证分支，仅新增 .github/workflows/windows-overinstall.yml、scripts/tests/windows-overinstall.ps1 和记录。没有构建新客户端或改动发行文件。

## 验证

在独立的 Windows 托管主机校验已发布安装包哈希，用 /S 安装旧版，按历史逻辑暂存并调用服务助手或保持从未安装，再用 beta.12 /S /UPDATE 覆盖。检查版本、安装目录、服务路径、文件哈希、恢复标记和用户资料。涵盖 beta.9 与 beta.10 的两个 Windows 包，以及 beta.11 普通包，后者也验证主动移除。此流程不覆盖交互式先卸载和桌面界面。

已检查测试矩阵及 git diff --cached --check，Windows 实际结果待验证。

## 回退

通过 git log --grep='BL-20270102-71' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
