# 发布桌面 beta.8 五份真机测试安装包

- 记录编号 BL-20261221-35
- 北京时间 2026-12-21 01:43:15 +08:00
- 桌面版本 1.0.7-beta.8
- 基线 `bb79adee59ea0f8d8b01dbb23e840a423a133685`

## 原因与范围

按真机测试要求发布 [v1.0.7-beta.8](https://github.com/timorzzz/bluelayer-desktop/releases/tag/v1.0.7-beta.8)。标签指向上述桌面源码基线，保持预发布标记，未覆盖旧版。此提交更新 README.md、docs/SHA256SUMS-1.0.7-beta.8.txt 与变更记录索引，不修改程序。

- [四个原生构建环境](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50654678201) 对应 [BL-20261221-33](https://github.com/timorzzz/bluelayer-desktop/blob/2376230393eb4afccaa549aad324d39c8a27c775/docs/change-records/2026-12-21-desktop-beta8-packaging.md)。
- [普通版验证与发布](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50658193798) 对应 [BL-20261221-34](https://github.com/timorzzz/bluelayer-desktop/blob/3bf7fc711ff11c83dae7790edb3ccc130459cdf9/docs/change-records/2026-12-21-desktop-beta8-publication.md)。

## 验证结果

- Windows x64 普通版安装后产品版本为 1.0.7-beta.8，调用系统 WebView2 并保持响应。内置版实际从安装目录启动浏览器与渲染进程，Microsoft WebView2 133.0.3065.92 x64 签名和 168 个运行库文件比对通过。
- macOS Apple 芯片、Intel 版均通过镜像挂载、架构校验、签名检查、启动窗口及 WebKit 模拟面板测试。应用使用本地测试签名，未做 Apple 公证。
- Ubuntu 22.04 amd64 经 ELF 依赖检查，主程序所需最高 GLIBC 为 2.35。在干净容器中安装并检查依赖通过，桌面用户启动后可见 800 × 580 窗口。
- 发布时检查打包提交和源代码一致性，核对五个构建产物的摘要，再从公开地址回下载五份安装包和校验清单。五包执行 `sha256sum -c` 通过，清单逐字节一致。再次核对六个 GitHub 资产的名称、URL、上传状态和 SHA-256 均符合预期。
- 自动化检查未覆盖用户真机、真实账号或外部线路。实际切换内核可能短暂中断现有连接。

## 回退

使用 `git log --grep='BL-20261221-35'` 定位本次提交，使用 `git revert` 回退相应变更。保留历史标签和已发布文件。
