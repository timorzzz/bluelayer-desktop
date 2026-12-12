# 四架构 APK 的构建内存

- 记录编号 `BL-20261213-ANDROID-HEAP`
- 北京时间 2026-12-13 03:06:52 +08:00
- 基线 `fc356c0285e13634c7802789a83f2a737fad3643`
- 影响 Android 手机 0.2.6 和 TV 0.2.4 的 Gradle 构建。

[Actions 运行](https://github.com/timorzzz/bluelayer-desktop/actions/runs/49013769010) 通过功能测试和发布 Lint，在 `packagePhoneRelease` 压缩四套原生内核时，Zipflinger 报 `OutOfMemoryError: Java heap space`。在 `android/gradle.properties` 为构建进程分配 3 GiB 堆并限制为一个 Gradle worker，避免多个打包任务同时占用堆空间。

配置只影响编译机，手机和电视的运行时内存设置沿用各自版本。复核以同一工作流重建两个发布包和两个调试验证包。回退时在 `android` 分支对关联提交运行 `git revert`。
