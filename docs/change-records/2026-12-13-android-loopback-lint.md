# Android 发布构建的回环域名规则

- 记录编号 `BL-20261213-ANDROID-LOOPBACK`
- 北京时间 2026-12-13 03:03:08 +08:00
- 基线 `defc4be56e4e1908ff5f8b1710d62b3672e14aab`
- 应用范围：手机 0.2.6、TV 0.2.4 的 Android 网络安全 XML。

[发布构建](https://github.com/timorzzz/bluelayer-desktop/actions/runs/49013384775) 已通过账号、界面、回执及片库解析测试。Android 发布 Lint 报告本地控制器的回环地址缺少 `includeSubdomains`。在 `android/src/main/res/xml/network_security.xml` 中显式设置 `includeSubdomains="false"`，明文例外仅匹配 `127.0.0.1`。发布 Lint 继续启用。

已用 XML 解析器核对全局禁用明文、例外地址和子域属性。完整 Android 发布编译与 APK 校验结果见此提交的 Actions 运行。回退时在 `android` 分支对修正提交运行 `git revert`。
