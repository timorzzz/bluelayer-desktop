# 补充 Ubuntu 安装脚本需要的桌面菜单工具

记录编号 `BL-20261220-06`，北京时间 `2026-12-20 01:48:58 +08:00`。应用版本 `1.0.7-beta.5`，基线 `ddc9a9e7ad32ac39bccf554802b56e5c03575510`。

## 原因与范围

[首次安装检查](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50516490439/job/155880638946)中，Ubuntu 22.04 的精简容器和桌面测试环境均完成安装，桌面能显示 800×580 主窗口，但 postinst 在刷新菜单时找不到 update-desktop-database。仅对尚未发布的 beta.5 amd64 DEB 补充 desktop-file-utils 安装依赖。应用版本和已编译的二进制文件不变。

新增 `.github/workflows/ubuntu-beta5-deps.yml` 和本索引记录。打包分支使用原始构建产物，经 SHA-256 校验后只修改 control 的 Depends 字段。重新打包后比较内容与权限，复测精简环境安装、桌面启动和菜单数据库更新，通过后才保存到新运行的同名产物。Windows 和 macOS 不触发重新构建。

## 验证

原始包确认主程序最高依赖 GLIBC_2.35，服务程序为 GLIBC_2.34。新工作流已通过 js-yaml 解析，三个脚本步骤通过 `bash -n`。重新打包和安装测试结果待本次推送后检查。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-06"` 定位提交，执行 `git revert <提交号>`。回退源码不会改动已发布的安装包，不改写共享历史。
