# 核验 Windows 普通版并发布桌面 beta.7 测试包

记录编号 BL-20261220-28，北京时间 2026-12-20 16:53:36 +08:00。应用版本 1.0.7-beta.7，基线 cf2d3f0a8b2ba0cb7692926641c3cec3026a4608。

## 范围

通过 `.github/workflows/publish-beta7.yml` 在 Windows 2025 运行器安装 Windows x64 普通版，确认系统 WebView2 进程和程序响应。验证通过后向当前公开仓库发布五个供真机测试的安装包与一份 SHA-256 清单，版本标签 `v1.0.7-beta.7` 指向已验证的应用源码 `1508415c1386d2b8df0298b7eb5ab6361b8fface`。保留已有标签、发布和安装包，未更改应用源码。

## 发布前检查

[打包任务 50601276045](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50601276045) 全部通过。Windows 的两个安装包均已解包比对，内置 WebView2 版通过运行库版本、签名和实际安装启动检查。两份 macOS DMG 在对应架构挂载，验证本地签名、启动和 WebKit 测试。Ubuntu 22.04 验证 glibc 依赖、容器安装和桌面启动。

已检查 YAML、`bash -n` 和 `git diff --cached --check`。使用五个模拟输入在本地验证文件选择、生成校验清单及回读比对流程。正式发布将再次核对源码、打包任务和每个输入文件的校验值。Windows 普通版安装测试和公开下载结果在运行后另记。

## 回滚

用 `git log --fixed-strings --grep="Change-Record: BL-20261220-28"` 定位提交，执行 `git revert <提交号>`。不改写共享历史，保留已有发布文件。
