# 核验并发布五个桌面 beta.12 安装包

- 记录编号 BL-20270102-69
- 北京时间 2027-01-02 15:52:20 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.12（未发布）
- 基线 95a314676e59cad2d4a1743939c3d54da4638df1

## 目的与范围

打包分支添加 .github/workflows/publish-beta12.yml 和记录，将 [五个构建作业](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53265303330) 的成品以预发布形式提供给用户。对应主分支源码为 82288a3eb387c045db7a18af9d32ca4857d1bd3c。不覆盖现有标签或修改其他版本。

## 验证

- 已通过 GitHub 逐一核对构建与[Windows 成品验收](https://github.com/timorzzz/bluelayer-desktop/actions/runs/53267718360)的提交、五项构建与三项验收结果、五个未过期的安装包产物。打包和验收分支只增加专用工作流、测试、脚本及记录，应用源码与上述主分支提交一致。
- 已检查发布工作流的 YAML 与 Bash 语法，确认没有同名预发布或标签。工作流将在发布前核对每个文件和来源，上传后从公开地址下载并逐一比对校验值，发布结果待记录。

## 回退

通过 git log --grep='BL-20270102-69' 定位提交，使用 git revert 回退，保留其他改动及已发布标签。
