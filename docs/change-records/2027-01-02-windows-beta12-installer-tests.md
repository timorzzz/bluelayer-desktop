# 验收 Windows 两份 beta.12 安装包

- 记录编号 BL-20270102-68
- 北京时间 2027-01-02 15:42:39 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12（未发布）
- 基线 3ad8ba3163d4f975946ce1b447d0cc654d0cd7cf

## 验收目的与范围

[构建任务](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53265303330)中的两份 x64 安装包已生成。在独立的 GitHub Windows 测试主机上，分别验证普通版、内置 WebView2 版的服务恢复及虚拟网卡。使用原始安装包和同一次构建的校验值。仅在打包分支添加 .github/workflows/windows-acceptance-beta12.yml、packaging/beta12/reinstall.ps1 与记录索引。

## 验证

- 核对构建提交和 Windows 作业状态，确认两个构建产物可用。PyYAML 和 Bash 语法检查通过。
- 本次运行将验证首次安装、保留数据卸载、改回默认目录重装、稳定和 Alpha 内核 TUN、移除服务后重装保持关闭。另核对系统 WebView2、端口 7897 和 SOCKS5 握手。
- 验收结果待运行结束。测试在隔离的托管 Windows 主机执行，不涉及真实用户账户。

## 回退

通过 git log --grep='BL-20270102-68' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
