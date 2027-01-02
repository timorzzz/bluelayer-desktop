# 验收 beta.13 的 Ubuntu 安装包

- 记录编号 BL-20270102-77
- 北京时间 2027-01-02 16:42:23 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.13（未发布）
- 基线 1e1d004c1a1a8e1aa3b730524eec6345acb5ef3d

## 范围和验证

使用[原生构建记录](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53272427614)中已成功构建的 Ubuntu 成品。安装和检查 DEB 的服务注册及 IPC 响应，覆盖同版重装、完整卸载与 beta.12 的三种初始服务状态。升级脚本已通过本地 8 种模拟情形。

.github/workflows/ubuntu-acceptance-beta13.yml 及所用 Shell 语法检查通过。4 项成品验收在独立的 GitHub 托管虚拟机执行。每次先校验安装文件，运行结果在预发布记录汇总。

## 回退

通过 git log --grep='BL-20270102-77' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
