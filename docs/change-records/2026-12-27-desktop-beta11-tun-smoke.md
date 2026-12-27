# 验证 Windows 双内核虚拟网卡启动与关闭

- 记录编号 BL-20261227-47
- 北京时间 2026-12-27 21:31:01 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.10
- 基线 `3099174d01ae0a82d855a35b3c5a31732fcc59b4`

## 背景与范围

Windows 用户反馈开启虚拟网卡后重载超时，两次重启并回退配置。增加 `.github/workflows/windows-tun.yml` 和 `scripts/tests/windows-tun-smoke.mjs`，在临时 Windows 环境中提取校验过的 beta.10 普通版两个内核，使用合成配置和独立命名管道验证开启与关闭。仅为测试地址段配置路由，不使用账号或用户订阅。未修改客户端和安装包。

## 验证

已通过 `node --check scripts/tests/windows-tun-smoke.mjs` 和工作流 YAML 解析。实际控制器、端口与网卡回读结果待 Windows 作业完成后记录。

## 回退

使用 `git log --grep="Change-Record: BL-20261227-47"` 定位提交，再执行 `git revert` 回退该提交，保留既有历史和标签。
