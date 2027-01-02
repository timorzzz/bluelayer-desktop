# 复现旧卸载器移除服务并检查升级时保留状态

- 记录编号 BL-20270102-72
- 北京时间 2027-01-02 16:08:54 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12 后续（源码，未打包）
- 基线 e119d2dcfed8ddd737cabe00be3e90ab9417fa67

## 目的与范围

[现有安装包直接覆盖的 11 项检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53270078837)通过。向导默认的先卸载路径另需核查。

仅在验证分支使用 .github/workflows/windows-legacy-upgrade-check.yml、scripts/tests/nsis-upgrade-test.ps1、scripts/tests/windows-legacy-uninstall.ps1 并测试共享 installer.nsi 中的候选修改。用临时 Windows 虚拟机和通过发行清单校验的 beta.10 及 beta.12 双版安装包，构造旧服务已注册但当前资料下没有历史文件对的情形。原版直接卸载后重装。对照组只编译 NSIS 模板内新增的两个函数以及测试入口，在旧卸载前后分别调用，再以原有安装包执行恢复。另模拟用户清空资料、明确移除及系统禁用。没有发布新安装包。

## 验证

已做 git diff --cached --check。Windows 对照结果待 Actions，测试不操作用户设备，不验证图形界面。

## 回退

通过 git log --grep='BL-20270102-72' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
