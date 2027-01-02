# 验收 beta.13 的 macOS 安装包

- 记录编号 BL-20270102-79
- 北京时间 2027-01-02 17:01:05 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.13（未发布）
- 基线 c91057e93c022382ab98e9b85d7c01868934d1f2

## 范围和验证

使用[原生构建记录](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53272427614)中已成功构建的 macOS 成品。两个原生架构分别用 beta.12 注册服务，替换应用后由 beta.13 卸载旧服务，验证重装、服务停止后的卸载和重复卸载。

.github/workflows/macos-acceptance-beta13.yml 及所用 Shell 语法检查通过。2 项成品验收在独立的 GitHub 托管虚拟机执行。每次先校验安装文件，运行结果在预发布记录汇总。

## 回退

通过 git log --grep='BL-20270102-79' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
