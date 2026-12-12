# Bluelayer Android 手机与 TV

手机版为 0.2.6，TV 版为 0.2.4。两个独立的通用 APK 均内置 MetaCubeX Mihomo v1.19.34 和 Android VPN 文件描述符适配层。每份包含 x86、x86_64、armeabi-v7a、arm64-v8a。

| Gradle flavor | 最低系统 | 分发包名 | 界面 |
| --- | --- | --- | --- |
| phone（-PportalPreview） | Android 10 / API 29 | com.bluelayer.accounttest.portaltest | 竖屏 |
| tv | Android 7.0 / API 24 | com.bluelayer.tv | 横屏，支持 Leanback 启动入口、方向键、确定和返回 |

## GitHub Actions 构建和签名

推送 Android 源码或构建工作流到 `android` 分支后，GitHub Actions 运行 **Build Android phone and TV**。运行页的 Artifacts 分别提供 `Bluelayer-Android-Mobile` 和 `Bluelayer-Android-TV`，各自包含 APK 与 `SHA256SUMS`。

| 文件后缀 | 用途 |
| --- | --- |
| `-ci.apk` | 可直接装机测试。手机包名为 `com.bluelayer.ci.phone`，电视为 `com.bluelayer.ci.tv`，可与已测试的客户端并装。每次新运行会生成调试签名，跨次更换 CI 包可能需要先卸载旧 CI 包。 |
| `-universal-unsigned.apk` | 保留原包名的发布构建，供持有原私钥的维护者签名。 |
| `-universal.apk` | 配置对应端的原签名后生成。工作流用 `apksigner` 校验原 APK 的证书指纹，匹配后才上传。 |

在仓库的 **Settings → Secrets and variables → Actions** 中，手机签名使用前缀 `ANDROID_PHONE_`，电视使用 `ANDROID_TV_`。每一端分别设置 `KEYSTORE_B64`（keystore 文件的 Base64）、`STORE_PASSWORD` 和 `KEY_ALIAS`。密钥密码与仓库密码相异时再设置 `KEY_PASSWORD`。保留原 keystore 的离线备份。

| 已测试的发行包 | 签名证书 SHA-256 |
| --- | --- |
| 手机 0.2.6 | `0527e4954ab45dca1c85fbd3355cb3c06456b2d4ce8a97529b1df3233e19b90b` |
| TV 0.2.4 | `8e3358aa530e13332dc1cc5b80ece5099233843ef29a6f870d05b766e99c8354` |

从仓库的 `android/` 目录运行 `./gradlew -PportalPreview -PciInstall assemblePhoneRelease assembleTvRelease assemblePhoneDebug assembleTvDebug` 可复现 CI 的四个构建变体。运行 `sha256sum -c upstream/SHA256SUMS` 可校验已测试的原生库、地理库及依赖。两端共用的实现位于 `src/main`，手机版网页回执、加载界面和手机入口位于 `src/phone`，TV 0.2.4 的入口和页面脚本位于 `src/tv`。

## 手机网页操作回执

打开注册、充值或套餐页时，网页在品牌加载动画下绘制，主文档加载结束且有可展示的画面后撤下动画。加载较慢时可继续等待或返回。加载失败时，「重新打开」通过 GET 重新进入表单。

手机版在注册接口确认成功后关闭网页，并显示「去登录」。面板注册时写入的临时会话会等待用户在 App 登录。商店买入接口确认成功并刷新同一账号后显示「去选线路」，首次购买与续费共用这套流程。

AlphaPay 和 CyberPay 返回订单号后，App 在前台查询该笔订单，回到 App 时立即复核。确认收款并读取到余额增加后，无套餐用户可以直接去购买套餐，已有套餐的用户可以查看余额。网关已收款但余额尚未反映时，App 会复核余额，仍未同步时提示「支付已确认」。余额充值码使用面板的现金兑换回执。待确认订单按面板及账户隔离，保留最多 30 分钟。

手机版显示为「Bluelayer 加速器」。本次安装包沿用 0.2.5 的应用标识 `com.bluelayer.accounttest.portaltest` 和签名，支持直接升级。可用 `./gradlew -PportalPreview assemblePhoneRelease` 构建相同包名的未签名版本，再用自己的 Android 发布签名签署。手机测试运行 `python tests/portal_receipts.py` 和 `python tests/browser_flow.py`。

## 使用

首次连接需在安卓系统对话框中授权 VPN。手机首页可以选择线路、查看实际出口和最近一分钟的收发速率。线路大厅按所选策略组平铺线路。默认智能代理使用面板的「🔰国外流量」，全局模式使用 Mihomo 的 GLOBAL 选择器。连接时保留已有线路，由 Mihomo 验证所选线路的 HTTP 响应后显示已连接。验证全部失败时回收系统 VPN，仍可选择其他线路重试。订阅允许普通 DNS 且节点使用域名时，可在连接失败后用底层网络 DNS 重试一次节点域名解析。测速使用 Mihomo 发起 HTTPS 请求。电视首页集中显示连接、代理模式和线路选择。

连接验证通过后，常驻通知每秒显示 Mihomo 的上行和下行速率，1024 字节/秒显示为 1.0 KB/S。Android 13 及以上首次连接可允许通知。通知中的「断开」可直接结束连接。

前台连接服务持有系统 VPN 的绑定。系统回收进程时，两者独立处理服务重启和虚拟网卡解绑。系统回收进程并重建服务时，会从当前账户的私有缓存还原线路、分组和代理模式，重新验证连通性。手动断开、注销或撤销 VPN 授权会清除恢复标记。

手机的注册表单、充值、套餐商店、公告、工单和邀请页面在应用内打开，支付网关可调起浏览器或支付 App。余额和套餐状态以当前面板会话为准。无有效套餐且余额为零时提示充值，余额由零变为正且仍无套餐时提示购买。电视版提供登录、线路、代理模式、连接、测速和退出登录。

出口地图通过本机受认证的 Mihomo 混合代理请求公网 IP 信息，能够获得经纬度时显示对应的位置。位置来自 IP 库。线路名、账户资料和测速值来自面板或内核运行结果。

## TV 出站连接

电视建立 VPN 后，Mihomo 在拨号前将 TCP 和 UDP 套接字描述符交给同一应用的 VpnService。服务绑定当前底层网络并调用 protect，底层网络切换时更新绑定。电视端优先通过所选节点发起具有证书验证的 HTTPS GET，并校验出口 IP。该请求直接使用所选代理适配器，智能模式中的直连规则不参与。单个探测服务不可达时会尝试其他独立请求。连接失败将释放系统 VPN，首页保留线路并显示排查代码。

| 代码 | 检查位置 |
| --- | --- |
| TV-PROTECT / TV-ROUTE | 系统套接字保护或底层网络路由 |
| TV-DNS / TV-TCP / TV-DIAL | 节点域名解析、端口拒绝连接、与节点建立连接 |
| TV-TLS / TV-HTTPS / TV-CHECK | TLS、通过节点的 HTTPS 请求、出口检测内容 |
| TV-NODE / TV-CORE | 选择器与本地内核控制器 |

## 线路延迟与电视连接地图

两端显示同一种 HTTP 延迟。内核经候选线路向固定 HTTPS 目标发出两次 GET。每次从代理连接及目的站 TLS 已就绪起计时，收到首个响应字节时停止，仅接受 HTTP 204。取两次有效结果中的最小值，只有一次有效时使用该值，两次均失败则显示超时。服务器关闭长连接时，新连接的握手也排除在计时之外。

TV 在读取线路后自动预测当前列表，优先测试当前线路，同时最多测试三条。遥控器可在列表标题栏选择“测速”重新测量。手机版沿用手动测速入口。批量测速不会更改当前选择。

TV 连接成功后分别经所选代理查询出口 IP 和 Netflix 公开片库。两项检查独立完成，切换线路或断开时会清理旧结果。“重测”可重新查询地图与 Netflix。出口地图使用 IP 查询服务给出的国家和城市。Netflix 地区来自公开片页返回的请求国家，两者可不同。

Netflix 检测查询一个授权片目，必要时再查询一个原创片目。公开片页能确认地区片库或原创样片的可见性。会员账号、套餐和 DRM 播放未参与检测。页面结构变化、网络故障和无法确认的地区分别显示相应的待确认状态。检测失败仍保持 VPN 连接。

## 构建

用 Android Studio 打开目录，使用 JDK 17、Android SDK Platform 35。在 Linux 或 macOS 运行 `./gradlew assemblePhoneDebug assembleTvDebug`，Windows 使用 `gradlew.bat assemblePhoneDebug assembleTvDebug`。产物位于 `build/outputs/apk/`。覆盖安装需要使用与原 APK 相同的签名。

源码包的 `src/main/jniLibs` 包含四个 ABI 的已构建内核和适配库。重新构建内核需 Go 1.26.11 和 Android NDK r27d。设置 `ANDROID_NDK_HOME`，运行 `tools/build_core.sh` 和 `tools/build_bridge.sh` 可分别重建内核与文件描述符适配层。内核从随附的上游源码构建，包含 `tools/patches/android-vpn-fd.patch` 和 `tools/patches/android-tv-network.patch`。独立的测速和出口检测源码在 `tools/mihomo-android`。使用 Android VPN 授权取得的描述符时，应用路由由 VpnService 配置，普通应用无需读取系统私有软件包列表。默认主机为 Linux x86_64，其他 NDK 主机可通过 `NDK_HOST_TAG` 指定目录名。

## 入口

| 源码 | 职责 |
| --- | --- |
| MainActivity / Panel | 发现面板，管理 App 页面、同源 Cookie 和 VPN 授权 |
| TunnelService / VpnEndpoint / CoreProcess / cpp/launch.c | 前台连接服务、VpnService、双栈虚拟网卡、将文件描述符传给 Mihomo、回收进程 |
| CoreProfile / Controller / RouteTable / Engine | 订阅解析、本地控制器、线路选择、测速、启停和状态同步 |
| ExitLocation | 通过代理查询出口，验证 HTTPS 服务端证书 |
| assets/index.html、tv.html、app.js、network.js | 手机与 TV 界面、账户引导、遥控器导航、波形图和地图 |

运行时订阅仅存放在应用私有目录，按面板和账号隔离。正常情况下订阅缓存有效期为 24 小时。面板未确认账号有效时不会初始化新订阅。账户注销或失去套餐权限会清理当前代理会话及缓存。VPN 排除本应用 UID 以防止 Mihomo 的上游连接重新进入虚拟网卡。

## 测试与上游

`node tests/flow.test.js` 检查账户引导状态，`node tests/regions.test.js` 检查线路旗帜。使用 Python Playwright 安装 Chromium 后运行 `python tests/browser_flow.py` 和 `python tests/layout_flow.py`，也可以用 `--chrome` 指定浏览器。从项目根目录运行 `go test tools/mihomo-android/catalog.go tools/mihomo-android/catalog_test.go` 检查 Netflix 字段解析和未知状态。测试夹具不含用户凭据。

- 核心发行版和对应源码见 [MetaCubeX/mihomo v1.19.34](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.34)。原始源码压缩包位于 upstream，许可证位于 licenses。
- 内核地理数据库来自 [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat)，打包文件的 SHA-256 在 upstream/SHA256SUMS 中。
- YAML 解析使用 SnakeYAML 1.33 的 SafeConstructor，原始源码位于 upstream。地图轮廓使用 Natural Earth 的公共领域数据。

线路旗帜使用随包分发的 flag-icons 7.5.0 图案，授权见 licenses/flag-icons-MIT.txt。

连接时保留已加载的线路，Mihomo 接管 TUN 并通过所选节点完成 HTTP 状态校验后才显示已连接；启动验证失败会释放系统 VPN，保留线路以供重选。未指定节点域名解析器时，使用物理网络 DNS 及订阅中可直连的主解析器。
