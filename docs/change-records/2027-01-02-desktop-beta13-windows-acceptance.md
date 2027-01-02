# 验收 beta.13 的 Windows 安装包

- 记录编号 BL-20270102-78
- 北京时间 2027-01-02 17:00:25 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.13（未发布）
- 基线 11cdfb5013a4cee49c2520853de3b61a40ff5717

## 范围和验证

使用[原生构建记录](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53272427614)中已成功构建的 Windows 成品。从 beta.10 和 beta.12 覆盖升级两种安装包，模拟服务查询句柄延迟释放。验证重新安装、保留配置、主动卸载、双内核和端口 7897。

.github/workflows/windows-acceptance-beta13.yml 及所用 Shell 语法检查通过。7 项成品验收在独立的 GitHub 托管虚拟机执行。每次先校验安装文件，运行结果在预发布记录汇总。

## 回退

通过 git log --grep='BL-20270102-78' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
