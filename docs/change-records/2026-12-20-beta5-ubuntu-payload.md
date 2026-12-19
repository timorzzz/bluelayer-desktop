# 保留原 DEB 根目录时间并比较数据区完整哈希

记录编号 `BL-20261220-07`，北京时间 `2026-12-20 01:51:43 +08:00`。应用版本 `1.0.7-beta.5`，基线 `10e316aedd3641313db6df675b5683b8ffec3edc`。

## 原因与范围

[上次工作流](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50519585304)添加安装依赖后文件内容比较通过，但目录清单显示解包时创建 DEBIAN/ 改写了根目录时间，导致校验提前结束，未上传该产物。调整 `.github/workflows/ubuntu-beta5-deps.yml` 和本目录索引。仅 Ubuntu amd64 重新封装时从原始归档恢复根目录元数据，对解压后的完整数据区做 SHA-256 比对，保留安装和启动复测。

## 验证

本地使用 `dpkg-deb` 构造样例，修改 Depends 后通过 `tar --extract --no-recursion ./` 恢复根目录时间，前后数据区 `cmp` 和 SHA-256 相同。工作流通过 js-yaml 解析和 `bash -n`，实际安装包结果待运行。

## 回滚

使用 `git log --fixed-strings --grep="Change-Record: BL-20261220-07"` 定位提交，执行 `git revert <提交号>`。回退源码不会改动已发布的安装包，不改写共享历史。
