# 核对五份桌面 beta.6 构建产物并保存 SHA-256

记录编号 BL-20261220-19，北京时间 2026-12-20 13:58:35 +08:00。应用版本 1.0.7-beta.6，基线 2f0f7190e9de6fd4ed0dc10634e7914076a42e4d。

## 交付及验证

[原生构建](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50583687085)生成以下五份测试包，基于主分支 5823aad2de96a189731b83d9f20c8f4ae4f974a2。本次新增 [SHA256SUMS-1.0.7-beta.6.txt](../SHA256SUMS-1.0.7-beta.6.txt) 和记录，不修改应用及安装包。逐一从 GitHub Actions 下载了以下 ZIP，先用 GitHub 记录的摘要验证压缩包，再对照各包内清单及汇总清单执行 sha256sum -c。五份均通过。构建产物按 GitHub 保留策略在北京时间 2026-12-25 13:07 起陆续过期。

| 构建产物 | 安装包字节数 | GitHub ZIP 的 SHA-256 |
| --- | ---: | --- |
| [Bluelayer_1.0.7-beta.6_x64-setup.exe](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50583687085/artifacts/17349822210) | 51623107 | `04f3490263d21617b424f848b482994b71a939dc7e85d0cb683a81c99deb0322` |
| [Bluelayer_1.0.7-beta.6_x64_fixed_webview2-setup.exe](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50583687085/artifacts/17350203516) | 241694583 | `4f19d8129d538008475284be153f89f6d2a8eb54017ed1d917e15efc74db799e` |
| [Bluelayer_1.0.7-beta.6_arm64.dmg](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50583687085/artifacts/17348985985) | 67764425 | `620ba7328863a6155ad9317ebefbf589bb03c8a2b4cc9473dd89403375bc9660` |
| [Bluelayer_1.0.7-beta.6_x86_64.dmg](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50583687085/artifacts/17348913624) | 72547647 | `11cb05ed9c1f9e59d7a7bc67e8f829c57aae75d4bf5d7ecf5c46440e46c43e16` |
| [Bluelayer_1.0.7-beta.6-1ubuntu22.04.1_amd64.deb](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50583687085/artifacts/17349423119) | 51178880 | `e764e2bda0388c6d9e3b1743004a623d450f9d5a06bfc12e120e5adf06be7a05` |

## 平台检查

四种构建环境各通过 114 个前端测试，稳定及 Alpha 内核均通过标准输入校验、启动、IPC 重新加载和错误配置拒绝测试。Windows 两版均已解包，对照新版服务二进制。内置版已安装，实际使用微软签名的 WebView2 133.0.3065.92 x64，运行库的 168 个文件均通过检查。Ubuntu 在 22.04 上完成干净容器安装及桌面启动，主程序最高要求 glibc 2.35。macOS 两个架构均使用本地测试签名，未公证。原生应用已启动，WebKit 配合模拟面板和包内内核完成线路及冷启动测试，测试目录未生成 YAML。

[首次发布流程](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50588226165)及[独立发布流程](https://github.com/timorzzz/bluelayer-desktop/actions/runs/50588375308)均在分配运行器之前停止，无执行步骤。此记录只确认 Actions 工件和散列校验通过。Windows 普通版安装启动、实体设备升级、真实网络连接及 Releases 长期发布待验证。

## 回滚

用 git log --fixed-strings --grep="Change-Record: BL-20261220-19" 定位提交，执行 git revert <提交号>，不改写共享历史。不移除已发布文件。
