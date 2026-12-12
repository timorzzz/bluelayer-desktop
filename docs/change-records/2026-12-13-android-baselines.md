# Android 基线及自动构建

- 记录编号 `BL-20261213-ANDROID`
- 北京时间 2026-12-13 02:57:42 +08:00
- 桌面基线 `a4aaaf8bc0f52756a8dfbf883425bb932f32579c`
- 维护分支 `android`，手机版 0.2.6（8），TV 版 0.2.4（6）。

维护者已分别验证两款客户端，要求放入三端桌面仓库并接入 GitHub Actions。两份源包的网页入口和原生 Activity 存在版本差异。相同文件集中在 `android/src/main`，差异文件放在各自的 flavor 内。四套 Mihomo 及适配库与地理资源按原版入库。

工作流位于 `.github/workflows/android.yml`。推送后执行测试、构建通用 APK，对照资源树、ABI、签名和清单，生成手机与 TV 各自的产物和 SHA-256。两端的签名材料各自来自仓库的 Actions Secrets。用不同包名提供可并装的 CI 验证包，维护说明位于 `android/README.md`。

## 基线校验记录

| 原始输入 | SHA-256 |
| --- | --- |
| 手机源码 0.2.6 ZIP | `ea2a6c931e9e5c80b662b643e521c800c70ad24ffe534e1677060ab9ca47dd83` |
| TV 源码 0.2.4 ZIP | `b2f579fa128343aebd3d434f349180853cab8947431462acff6eca0d903e7cb0` |
| 已实测手机 APK | `bfc19637a551e5abc216b12612989bfd2f71de594448f5c162018aeb158c3f07` |
| 已实测 TV APK | `df786fb8d6c9d2938e19d004e9ee2b5b987faba891f9d404ffaeeafb52227192` |

入库前逐文件比对各端合并的运行时源码与原压缩包，手机 304 项、TV 299 项的 SHA-256 全部一致。对原 APK 执行 `aapt dump badging`、`apksigner verify --verbose --print-certs`，核实两端签名和版本。两端原 APK 内的 assets 和原生库也逐项匹配。已执行 `sha256sum -c upstream/SHA256SUMS`、`node tests/flow.test.js` 和 `node tests/regions.test.js`。完整构建及浏览器测试结果关联至提交对应的 GitHub Actions 运行。

## 回退

在 `android` 分支对相关提交依次使用 `git revert`，从最新的构建配置向前撤回。桌面三个平台的基线仍由 `main` 管理。
