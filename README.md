# PubKit

**Public Beta 0.5.0**

把排好的内容送进 **微信公众号 / 小红书 / X** 的发布页：标题、正文、图片、话题按各平台规则填好，**发布按钮始终由你自己按**。

PubKit 由三部分组成：一个 Chrome / Chromium 扩展（负责打开发布页并填入内容）、两个可选的 Agent Skill（负责排版与投递编排），以及一个可选的 native messaging 宿主（让本机命令行 / Agent 把稿件交给扩展）。不装 Skill、不注册宿主也能使用 popup 快速注入与拖拽稿件；预览页浮动按钮需要排版 Skill 生成的文章页。

## 界面

<img src="screenshots/popup.png" width="360" alt="PubKit popup：目标平台、快速注入、稿件文件拖放、编辑器交互与外部白名单">

popup 是主要入口：目标平台、快速注入、稿件文件拖放、编辑器交互与外部网页白名单都在这一屏。截图中的扩展 ID 已隐藏。

---

## 它做什么，不做什么

**做：**

- 把一份 HTML 稿件按平台规则送进发布页：公众号保留 HTML / SVG 排版，小红书与 X 转为纯文本。
- 图片走平台自己的上传通道：公众号上传到素材库，小红书与 X 走发布页的文件输入；图片不经过 PubKit 的服务器。
- 记住你的平台选择、图片上传缓存与失败记录，失败时给出可读的原因。
- 允许第三方网页在**用户手动加入白名单**后投递稿件；默认拒绝一切外部来源。

**不做：**

- **不发布。** 插件永远不会点「发表 / 发布 / 群发 / Post」。
- 不接管账号，不读取或保存平台密码或 cookie。公众号 URL 里的 token 只在本机 `chrome.storage.local` 里缓存，用于打开带 token 的编辑器页；失效后会被新 token 覆盖。
- 不做数据统计、不做用户画像、不向开发者服务器发送任何内容。

---

## 三平台能力矩阵

| 平台 | 填入方式 | 标题 | 正文 | 图片 | 话题 | 发布由谁点 |
| --- | --- | --- | --- | --- | --- | --- |
| **微信公众号** | 新开一个带 token 的图文编辑器页，按 HTML 原文填入正文 | 独立标题框，**≤ 64 字** | HTML 原文，无字数上限 | 上传到公众号素材库（本地图片直接上传，不转 Base64），数量不限 | 平台不接正文话题 | **你自己**（可手动保存草稿） |
| **小红书** | 打开发布页，分别填标题 / 正文 / 图片 / 话题 | 独立标题框，**≤ 20 字** | 纯文本，**≤ 1000 字** | **≤ 18 张** | 正文内 `#话题`，需要落成页面上的真实话题 chip | **你自己** |
| **X** | 用 X 官方 Web Intent 打开发布框，正文与 `#话题` 由 X 自己预填；插件只回读校验，不程序化写正文 | **没有标题字段**；标题会折进正文首行 | 纯文本，**≤ 280 字**（X 自己的计数口径可能更严格） | **≤ 4 张**，由插件通过发布框的文件输入上传 | 进 intent URL 的 `hashtags` 参数，由 X 展开成正文末尾的 `#话题` | **你自己** |

平台上限是平台规则，不是 PubKit 的偏好。超限时 PubKit **不静默截断**：内容原样填入，同时在面板 / 预览卡里明确提示你需要精简或拆条。

---

## 只填不发：一条硬边界

**插件永远不点发表 / 发布 / 群发 / Post。** 这条边界写死在代码与测试里，不是一句产品口号。

唯一的例外是公众号的「保存为草稿」，而且它**只对 Skill 预览页浮动按钮那个入口成立**：

- 你打开排版 Skill 渲染出的预览页，点右下角浮动按钮选择公众号；
- 正文注入成功后，插件会替你点一下编辑器底部的「保存为草稿」；
- 只点保存类按钮，带「发表 / 群发 / 预览」字样的一律不碰。

Agent push、popup 快速注入、拖拽稿件文件这三条路都是「填入正文即停」，**不会自动存草稿**。

---

## 安装

### 1. 加载浏览器扩展（必须）

需要 Chrome 或 Chromium 系浏览器（Chrome / Edge / Brave / Chromium 等）。

1. 打开 `chrome://extensions/`。
2. 打开右上角的「开发者模式 / Developer mode」。
3. 点「加载已解压的扩展程序 / Load unpacked」，选择本仓库的 `plugin/` 目录。
4. 如果稿件里带本地图片，在扩展卡片上打开「允许访问 file 网址 / Allow access to file URLs」。

> 扩展 ID 由加载目录的绝对路径派生。移动或重命名 `plugin/` 后 ID 会变，需要重新注册 native messaging 宿主（如果用了的话）。

### 2. 注册 native messaging 宿主（可选）

只有当你希望 Agent / 命令行通过 `~/.pubkit/spool/` 投递稿件时才需要：

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

扩展 ID 可以在 `chrome://extensions/` 的扩展卡片上看到，也可以在 popup 的「外部网页调起」区复制。注册脚本会自动探测本机安装的 Chromium 系浏览器；Windows 上走注册表加 `.cmd` shim。注册后**完全退出浏览器再重新打开**。

不想注册宿主也可以：把稿件 JSON 或裸 HTML 文件拖进 popup 即可走同一条投递路由。

### 3. 安装两个 Skill（可选）

把 `skill/pubkit` 与 `skill/mp-wechat-layout` **并排**放到你的 Skill 根目录，保持同级：

```text
<你的 Skill 根目录>/
├─ pubkit/              ← 发布编排
└─ mp-wechat-layout/    ← 公众号 SVG 交互排版
```

两个都装能力最完整；只装 `pubkit` 也能投递任意 HTML 稿件，只是少了公众号 SVG 交互排版这一层。

---

## 快速开始

### 入口一：popup 快速注入

1. 点浏览器工具栏里的 PubKit 图标。
2. 在「目标平台」里选微信公众号 / 小红书 / X。
3. 在「快速注入」里粘贴 HTML（可选填标题），点「注入到编辑器」。
4. PubKit 会打开对应发布页并把内容填进去。检查后自己点发布。

公众号保留 HTML 排版；小红书与 X 会自动转成纯文本。

### 入口二：拖拽稿件文件

把 `.json`（spool v2 稿件）或 `.html` 文件拖进 popup 的「稿件文件」区。裸 HTML 没有平台信息，会使用你在 popup 顶部选中的平台。宿主状态会显示在同一个区域；宿主没注册时，这条拖拽路径就是兜底。

### 入口三：Skill 预览页浮动按钮

用排版 Skill 渲染出文章页并在浏览器里打开。页面右下角会出现浮动按钮与平台选择器（默认微信公众号）。点一下即可把标题与正文送进对应发布页：

- 公众号：走扩展既有的导入路由，并在正文注入成功后保存草稿；
- 小红书 / X：只填不发，不碰草稿。

普通网页（包括公众号后台）不会出现这个按钮。检测只认渲染层同时存在的 `#pv-preview` 与 `#pv-zoom-inner` 结构。

### 入口四：外部网页调起（默认拒绝）

第三方网页可以通过 `chrome.runtime.sendMessage(扩展 ID, {type:'pubkit:deliver', payload})` 投递一篇 v2 稿件。安全模型是**默认拒绝**：

- popup 的「外部网页调起」白名单默认为空，空数组时任何外部来源都被拒绝；
- 需要用户手动添加精确 origin（如 `https://tool.example.com`）或域名通配（如 `*.example.com`）；
- 第三方只能**投递**，消息类型只有 `pubkit:deliver` 一种，没有任何发布 / 点击 / 改状态的能力；
- 单条 payload 上限 8 MB（UTF-8 字节），超限直接拒绝，不静默截断。

接入文档见 [`docs/INTEGRATION.md`](docs/INTEGRATION.md)。

---

## 架构

```text
排版 Skill                 投递 Skill                 本机 spool              扩展                     平台
mp-wechat-layout    →      pubkit             →      ~/.pubkit/spool/   →   native host         →   发布页
cli.js build               cli.js publish            <id>-<platform>.json    agent/native-host.mjs     （只填不发）
生成文章页                 组装 v2 稿件                assets/<id>/            ↓ service worker
                                                                             ↓ 打开对应平台发布页
                                                                             ↓ content scripts 填入
```

- **排版 Skill** 按结构化 spec 生成自包含 HTML 文章页（公众号 SVG 交互排版）。
- **投递 Skill** 把文章页组装成 spool v2 稿件：图片从 data URI 解码落盘，HTML 改写为绝对路径，原子写入 spool。
- **native messaging 宿主** 扫描 spool，把稿件转发给扩展；扩展 ack 后删除 spool 文件，并把「已受理 / 已填入」写进本机回执。
- **扩展** 按平台打开对应发布页，由 content script 填入标题 / 正文 / 图片 / 话题，然后停手。
- **Skill 预览页浮动按钮** 是一条不经过宿主的旁路：页面在浏览器里打开后直接调扩展的导入路由。

协议全文见 [`docs/PUBKIT_PROTOCOL.md`](docs/PUBKIT_PROTOCOL.md)。

---

## 测试

```bash
cd tests
npm install
npm test
```

单元测试使用 jsdom 与 stub 的 `chrome.*`，覆盖排版渲染、CSS 内联、图片分类、平台适配、popup、bridge、native host 与红线守卫。

真实 Chrome 的 E2E（需要本机 Chrome / Chromium，不需要真实平台账号）：

```bash
cd tests
npm install
node e2e/run-e2e.js
```

E2E 会起本地 HTTPS 服务，用 `--host-resolver-rules` 把平台域名指到 `127.0.0.1`，覆盖公众号编辑器、小红书发布页、X intent 页与「发布按钮点击计数必须为 0」的红线断言。首次运行前先生成本地自签证书（证书与私钥不随仓库分发）：

```bash
mkdir -p tests/e2e/certs
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout tests/e2e/certs/key.pem -out tests/e2e/certs/cert.pem \
  -subj "/CN=mp.weixin.qq.com" \
  -addext "subjectAltName=DNS:mp.weixin.qq.com"
```

当前基线（导出时实跑）：单元测试 **70 个文件 / 8378 条断言**；E2E **20 个 suite / 940 条断言**。导出仓库不含源仓库的 `t_skill_components.js` 与 `t_tokens_guard.js`，单测断言数比源仓库少 **900** 条（前者依赖 README 结构，后者依赖未公开设计文档）。

构建可发布件：

```bash
node tools/build-release.mjs --no-site   # 扩展 + 两个 Skill 的 zip
node tools/build-bundle.mjs --public     # 完整包（含公开文档）
```

---

## 已知限制

- **尚未上架 Chrome Web Store**：目前只能用开发者模式加载已解压的扩展。
- **小红书话题面板仍未完全真机复核**：正文话题需要落成发布页上的真实话题 chip，部分面板 DOM 来自 bundle 推断；平台改版或 A/B 测试时可能失效，失败会写进预览卡 notes，不会假装成功。
- **X 用官方 Web Intent，不程序化写正文**：这是 2026-11-15 真机返工后的结论。正文超过 280 字、或 X 自己的计数口径更严格时，X 可能拒绝发布；PubKit 的提示是保守下限。
- **公众号图文必须人工预览**：本机 Chrome 与自动化环境都不是微信 X5。定稿前请在编辑器里点「预览」，用手机微信确认 SVG 交互与图片。
- **微信公众号封面未接入**：`cover` 目前只影响预览卡缩略图，不会替你在编辑器里设置封面。
- **平台 DOM 会变**：填入依赖各平台发布页的 DOM。平台改版后需要更新 content script；「只填不发」的红线不随 DOM 变化。
- **登录态由平台页面自己判定**：没登录时发布会跳登录页。PubKit 不接管登录，也不保存账号密码。
- **仅支持 Chromium 系浏览器**：Firefox / Safari 未适配。
- **本地图片需要 file 访问权限**：未打开「允许访问 file 网址」时，本地图片会取失败并从正文移除，预览卡会提示，不会静默丢图。

---

## 隐私、安全、贡献与许可证

- [隐私说明](PRIVACY.md)：无遥测、无开发者服务器；本地存了什么、怎么删除。
- [安全策略](SECURITY.md)：漏洞请走私密 Security Advisories，不要开公开 issue。
- [贡献指南](CONTRIBUTING.md)：环境、测试命令、PR 检查清单。
- [更新日志](CHANGELOG.md)：0.5.0 的用户视角变更。
- [第三方声明](THIRD_PARTY_NOTICES.md)：weui 令牌、Feather 图标与测试依赖。
- [许可证](LICENSE)：**PolyForm Noncommercial 1.0.0**。

### 许可证说明

PubKit 是 **source-available**，**不是 OSI 定义的开源软件**。

- 个人使用、研究、实验、学习、爱好项目，以及慈善 / 教育 / 公共研究 / 政府等非商业组织使用：**免费**。
- **商业使用需要单独授权**。授权方式见 [COMMERCIAL.md](COMMERCIAL.md)。
- 许可证正文以 [PolyForm Noncommercial 1.0.0 官方文本](https://polyformproject.org/licenses/noncommercial/1.0.0) 为准，本项目未改写条款。

---

## 文档

| 文档 | 内容 |
| --- | --- |
| [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) | 安装注册、三平台流程、调试、常见故障、真机验收清单 |
| [`docs/PUBKIT_PROTOCOL.md`](docs/PUBKIT_PROTOCOL.md) | Agent → 插件的 spool v2 协议、宿主帧、故障自解释 |
| [`docs/INTEGRATION.md`](docs/INTEGRATION.md) | 第三方网页 / 本地软件接入：消息 schema、白名单、错误码 |
| [`docs/WECHAT_LIMITS.md`](docs/WECHAT_LIMITS.md) | 微信公众号 SVG 排版的能力边界与降级方式 |
| [`docs/COMPONENT_SPEC.md`](docs/COMPONENT_SPEC.md) | 公众号排版组件的 props 契约 |
| [`docs/XHS_DOM_ANALYSIS.md`](docs/XHS_DOM_ANALYSIS.md) | 小红书发布页 DOM 调研与真机待验项 |
| [`docs/X_DOM_ANALYSIS.md`](docs/X_DOM_ANALYSIS.md) | X 发布框调研与 Web Intent 返工记录 |
| [`docs/BILIBILI_DOM_ANALYSIS.md`](docs/BILIBILI_DOM_ANALYSIS.md) | B 站发布页 DOM 分析（工具参考，B 站不是当前支持的发布平台） |
| [`skill/pubkit/SKILL.md`](skill/pubkit/SKILL.md) | 发布编排 Skill 的命令与 Agent 自由度 |
| [`skill/mp-wechat-layout/SKILL.md`](skill/mp-wechat-layout/SKILL.md) | 排版 Skill 的入口与最硬约束 |

---

**PubKit · Public Beta 0.5.0 · 只填不发，发布由你点。**
