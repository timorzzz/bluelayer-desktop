# 用已发布的双内核核对桌面延迟计时

- 记录编号 BL-20270102-62
- 北京时间 2027-01-02 14:19:03 +08:00（Asia/Shanghai）
- 桌面版本 1.0.7-beta.11 后续源码（未发布）
- 基线 `2f4085cb3ef3e9cdcb95defff657f1c0d4c339ab`

## 目的与范围

为梳理当前首页测速流程，在独立验证分支中加入 .github/workflows/desktop-latency-check.yml 和 scripts/tests/desktop-latency-probe.mjs。仅从五份已发布的 beta.11 安装包提取内核，提取前对照仓库中的校验清单。无需安装客户端或后台服务，不修改应用测速、订阅和界面代码。

## 验证

- 本地通过 `node --check scripts/tests/desktop-latency-probe.mjs`，解析工作流 YAML 确认五项测试环境。
- 待验证各内核在统一延迟开关下发出的 HEAD 次数、首次和第二次请求计时、HTTP 500、302 与超时行为。测试只访问回环地址，使用标准输入传递模拟配置，不使用用户账号或套餐。

## 回退

通过 `git log --grep="Change-Record: BL-20270102-62"` 定位提交，使用 `git revert` 回退，保留其他改动及已发布标签。
