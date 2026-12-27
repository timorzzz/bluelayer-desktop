# 按补充日志核对 beta.9 的 Windows 内核

- 记录编号 BL-20261227-48
- 北京时间 2026-12-27 21:33:45 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.10
- 基线 `d652f52e8355941ad7793523d9773ec29d415942`

## 原因和改动

补充日志明确客户端版本为 beta.9。将 `.github/workflows/windows-tun.yml` 的下载和校验目标改为 beta.9，继续使用合成配置，不执行安装程序或发布操作。仅影响临时 Windows 验证环境。

## 验证

beta.10 的 [Windows 测试](https://github.com/timorzzz/bluelayer-desktop/actions/runs/52116134642) 中，两个内核分别开关两次，开启后系统网卡均为 Up，回读端口为 7897。权限为管理员，不能据此确认用户设备原因。已核对 beta.9 清单和安装包名称，工作流 YAML 解析通过。beta.9 执行结果待记录。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-48"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
