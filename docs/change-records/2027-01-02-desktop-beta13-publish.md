# 核验五份成品并创建 beta.13 预发布

- 记录编号 BL-20270102-81
- 北京时间 2027-01-02 17:13:07 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.13（未发布）
- 基线 c9570705522c2a02d40b099d93069c42059cb9be

## 发布范围

标签 v1.0.7-beta.13 将指向主分支源码 370bcfabc81152a9b0551f649fb627fa5f0b6bc4。对照构建提交、验收提交和文件清单后，上传 Windows 两种 x64 安装包、macOS 双架构 DMG、Ubuntu amd64 DEB 和 SHA-256 清单。作为 GitHub 预发布，不替换已有版本。预发布后从公开地址回读校验。

## 已完成的验证

- [源码回归](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53272379100)的 213 项测试和类型检查通过。[原生构建](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53272427614)的 5 项任务均通过。
- [Windows 七项](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53275557656)通过。两种安装包从 beta.10 和 beta.12 升级，模拟延迟释放查询句柄，卸载助手在确认删除后返回 0。重装和两个内核的 TUN 检查通过。
- [Ubuntu 四项](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53273764430)通过，包括升级脚本保留服务运行或停止状态、无服务升级、重复卸载、同版覆盖和完整卸载。
- [macOS 两项](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53275634829)通过。两架构替换 beta.12 应用后由 beta.13 卸载旧服务，验证重复卸载和再次安装。
- 本阶段在 GitHub 托管环境执行，未操作用户电脑。macOS 安装包采用本地测试签名，未经 Apple 公证。系统权限对话框的手工操作仍待真机反馈。上线后如需撤回，先在发布页标明问题并停止分发，再使用新标签修复，避免覆盖旧包。

## 回退

通过 git log --grep='BL-20270102-81' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
