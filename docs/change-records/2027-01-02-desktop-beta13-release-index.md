# 更新 beta.13 预发布入口与校验清单

- 记录编号 BL-20270102-82
- 北京时间 2027-01-02 17:15:36 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.13（已预发布）
- 基线 370bcfabc81152a9b0551f649fb627fa5f0b6bc4

## 发布与改动

[GitHub 预发布](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.13)已上线，源码标签指向 370bcfabc81152a9b0551f649fb627fa5f0b6bc4。README.md 更新三端下载入口和 Ubuntu 跨旧版升级提示，docs/SHA256SUMS-1.0.7-beta.13.txt 保存发布清单。未替换旧包或更改应用代码。

## 验证结果

- [主分支回归](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53272379100)通过 213 项测试和类型检查。[构建与启动](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53272427614)通过全部 5 个任务。Ubuntu 22.04 可见主窗口，macOS 两个架构均完成原生启动，Windows 固定运行时和安装包内容通过校验。
- [Windows](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53275557656)通过 7 项。普通版和内置版分别从 beta.10、beta.12 覆盖升级。延迟释放查询句柄时卸载助手均在确认删除后返回 0。两个内核均通过 TUN 启动、SOCKS 响应、同步和释放检查。主动卸载后重装保持未启用。
- [macOS](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53275634829)通过 2 项。macOS 26 Apple 芯片与 macOS 15 Intel 用 beta.12 安装服务，替换应用后用 beta.13 清理，复测已停止、运行中、重复移除及重装。额外的 [macOS 15 验证](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53276388221)独立运行。
- [Ubuntu](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53273764430)通过 4 项。首次从 beta.12 使用脚本升级分别验证启用运行、启用停止和未安装三种初态，另测重复卸载、同版覆盖和完整移除。普通 apt 覆盖旧版仍会调用旧版卸载脚本。
- [预发布](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53276910679)从公开下载地址回读五个安装包和清单，sha256sum -c 全部匹配。发布清单的 SHA-256 为 b3375b7d501f89c93f274eab58583f40d7fd52e6290dceded08c1bd242027173。
- 验证使用 GitHub 托管测试机。未在用户电脑上确认系统授权弹窗、历史残留或实际线路。macOS 为本地测试签名，未经 Apple 公证。

## 回退

通过 git log --grep='BL-20270102-82' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
