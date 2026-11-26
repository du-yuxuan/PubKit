# 安全策略

## 支持的版本

| 版本 | 支持状态 |
| --- | --- |
| 0.5.x | 接收安全报告 |
| 更早版本 | 不再单独修复，请先升级到 0.5.x |

## 怎么报告漏洞

**不要开公开 issue。** 请使用本仓库 GitHub 页面上的 **Security → Advisories → Report a vulnerability**（GitHub Security Advisories）私密提交。

报告中请尽量包含：

- 受影响的组件：浏览器扩展 / native messaging 宿主 / 发布编排 Skill（pubkit）中的哪一个；
- PubKit 版本（popup 或 `plugin/manifest.json` 里的版本号）与浏览器版本；
- 复现步骤或最小复现样本；
- 影响说明：能读到什么、能改什么、是否需要用户交互或白名单授权；
- 你希望如何署名（可选）。

**请不要附带：**

- 平台账号密码、cookie、token、二维码登录截图；
- 未公开的稿件、客户内容或个人隐私数据；
- 真实用户的数据集。需要示例时请用你自己构造的假数据。

## 范围

以下部分属于安全报告范围：

- `plugin/`：Chrome MV3 扩展（service worker、content scripts、popup、bridge）；
- `agent/`：native messaging 宿主与注册脚本；
- `skill/pubkit/`：Agent 侧发布编排 Skill 的 CLI、协议实现与 spool 写入逻辑；
- 扩展的对外投递入口（`externally_connectable` / `pubkit:deliver`）及其白名单模型。

外部排版产品 mpdesign（原 mp-wechat-layout）及其预览页不在本仓库的维护范围内；相关问题请到该项目自己的仓库报告。

以下通常不属于安全漏洞，但仍欢迎提普通 issue：

- 目标平台自身的漏洞或反自动化策略；
- 需要用户先安装恶意扩展、修改浏览器二进制或取得本机管理员权限才能成立的问题；
- 平台 DOM 改版导致的填入失败（功能问题，不是安全边界突破）。

## 红线

**PubKit 绝不代发。** 插件不会点「发表 / 发布 / 群发 / Post」。公众号「保存为草稿」只对兼容预览页（例如 mpdesign）浮动按钮那个入口成立，且只点保存类按钮。

如果你发现任何能让扩展、宿主、Skill 或第三方网页**代替用户点击发布类按钮**的路径，请按安全漏洞私密报告。这条红线比功能可用性优先。

## 响应方式

维护者以 best effort 响应：确认问题、评估影响、给出修复或缓解建议。这是一个个人维护的 Public Beta 项目，不承诺固定 SLA，也没有漏洞赏金。

在修复发布前，请给维护者合理的私下处理时间，不要公开披露细节。
