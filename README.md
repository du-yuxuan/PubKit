# PubKit

<p align="center"><img src="screenshots/popup-hero.png" width="320" alt="PubKit popup：目标平台、快速注入与只填不发提示"></p>

<p align="center">
  <img alt="Version 0.5.0" src="https://img.shields.io/badge/version-0.5.0-07C160">
  <img alt="Platform Chrome / Chromium" src="https://img.shields.io/badge/platform-Chrome%20%2F%20Chromium-4285F4">
  <img alt="License PolyForm Noncommercial" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-2B6CB0">
  <img alt="Status Public Beta" src="https://img.shields.io/badge/status-Public%20Beta-F59E0B">
</p>

<p align="center"><b>把任意自包含 HTML 填进微信公众号、小红书与 X 的发布页，发布按钮始终由你按。</b></p>

| 开始 | 深入 |
| --- | --- |
| [它是什么](#它是什么)<br>[安装](#安装)<br>[四个入口](#四个入口)<br>[三平台能力矩阵](#三平台能力矩阵)<br>[测试](#测试) | [设计取向](#设计取向)<br>[它做什么，不做什么](#它做什么不做什么)<br>[只填不发](#只填不发)<br>[架构](#架构)<br>[已知限制](#已知限制)<br>[文档](#文档)<br>[隐私、安全、贡献与许可证](#隐私安全贡献与许可证) |

## 它是什么

PubKit 把一份**自包含 HTML**（样式内联、图片以 data URI 或可访问路径带入，不依赖外部 CSS / JS）变成三个平台发布页里已经填好的标题、正文、图片与话题。它由三部分组成：

| 组成 | 作用 | 是否必须 |
| --- | --- | --- |
| Chrome / Chromium 扩展（`plugin/`） | 打开发布页，把内容填进去，然后停手 | 必须 |
| `skill/pubkit` 投递 Skill | 把任意来源的 HTML 组装成 spool v2 稿件 | 可选 |
| native messaging 宿主（`agent/native-host.mjs`） | 把 spool 里的稿件转交给扩展 | 可选 |

PubKit 不生成排版，也不限定稿件来源：任何能生成自包含 HTML 的工具都可以接上它。

> **mpdesign（原 mp-wechat-layout）是独立的公众号排版产品**，属于可选上游 / 伴随工具。它不随 PubKit 安装，也不出现在 PubKit 的发布 zip 与安装说明里。需要公众号 SVG 交互排版时，把 mpdesign 生成的自包含 HTML 交给 PubKit 投递即可。

## 设计取向

| 常见做法 | PubKit 的选择 |
| --- | --- |
| 把稿件上传到云端排队，由服务端渲染和投递 | 全部在本机完成：扩展、Skill、spool 与回执都在你的电脑上 |
| 一键代发，顺便接管账号 | 只填不发，发布按钮永远由你按 |
| 每个平台一套工具或一套提示词 | 三个平台共用一条链路；换平台只换一个参数 |
| 失败时报一个笼统错误 | 失败可解释：回执分 `acked` / `injected` / `inject_failed`，限制与原因写清楚 |

## 它做什么，不做什么

| 做 | 不做 |
| --- | --- |
| 公众号保留 HTML / SVG 结构；小红书与 X 转为纯文本 | **不发布**：永远不点发表、发布、群发或 Post |
| 图片走平台自己的上传通道：公众号进素材库，小红书与 X 走发布页文件输入 | 不接管账号，不读取或保存平台密码、cookie |
| 记住平台选择、图片缓存与失败记录，失败时给出可读原因 | 公众号 URL 里的 token 只在本机 `chrome.storage.local` 缓存，不发给任何服务器 |
| 外部网页默认拒绝；只有用户手动加入白名单后才接受投递 | 不做数据统计、不做用户画像、不向开发者服务器发送任何内容 |

## 安装

### 1. 加载浏览器扩展（必须）

需要 Chrome 或 Chromium 系浏览器（Chrome / Edge / Brave / Chromium 等）。扩展目录就是 `plugin/`，无需构建。

1. 打开 `chrome://extensions/`。
2. 打开右上角的「开发者模式 / Developer mode」。
3. 点「加载已解压的扩展程序 / Load unpacked」，选择本仓库的 `plugin/` 目录。
4. 如果稿件里带本地图片，在扩展卡片上打开「允许访问 file 网址 / Allow access to file URLs」。

> 扩展 ID 由加载目录的绝对路径派生。移动或重命名 `plugin/` 后 ID 会变；如果注册过 native messaging 宿主，需要重新注册。

### 2. 注册 native messaging 宿主（可选）

只有当你希望 Agent / 命令行通过 `~/.pubkit/spool/` 投递稿件时才需要：

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

扩展 ID 可以在 `chrome://extensions/` 的扩展卡片上看到，也可以在 popup 的「外部网页调起」区复制。注册脚本会自动探测本机安装的 Chromium 系浏览器；Windows 上走注册表加 `.cmd` shim。注册后**完全退出浏览器再重新打开**。

不想注册宿主也可以：把稿件 JSON 或裸 HTML 文件拖进 popup，走同一条投递路由。

### 3. 安装投递 Skill（可选）

只装一个 Skill：把 `skill/pubkit` 整个目录放到 `<Skill 根目录>/pubkit/`。它是自包含的，不依赖其它 Skill：

```text
<Skill 根目录>/
└─ pubkit/          ← 投递编排
```

装好后可以让 Agent 调它，也可以直接用命令行：

```bash
node skill/pubkit/cli.js publish article.html --platform wechat
```

### 4. 可选上游：mpdesign

公众号 SVG 交互排版由 **mpdesign**（独立产品）负责，不随 PubKit 安装，也不在发布 zip 里。需要时从 mpdesign 的独立仓库自行安装，把它生成的自包含 HTML 交给投递命令：

```bash
node skill/pubkit/cli.js publish out/article.html --platform wechat
```

## 四个入口

### 入口一：popup 快速注入

1. 点浏览器工具栏里的 PubKit 图标。
2. 在「目标平台」里选微信公众号 / 小红书 / X。
3. 在「快速注入」里粘贴 HTML（可选填标题），点「注入到编辑器」。
4. PubKit 会打开对应发布页并把内容填进去。检查后自己点发布。

公众号保留 HTML 排版；小红书与 X 自动转纯文本。popup 全图见 [`screenshots/popup.png`](screenshots/popup.png)。

### 入口二：拖拽稿件文件

把 `.json`（spool v2 稿件）或 `.html` 文件拖进 popup 的「稿件文件」区。裸 HTML 没有平台信息，会使用你在 popup 顶部选中的平台。宿主状态显示在同一区域；宿主没注册时，这条拖拽路径就是兜底。

### 入口三：兼容预览页浮动按钮

在浏览器里打开 mpdesign 等工具生成的**兼容预览页**，页面右下角会出现浮动按钮与平台选择器（默认微信公众号）。点一下即可把标题与正文送进对应发布页：

- 公众号：走扩展既有的导入路由，并在正文注入成功后保存一次草稿；
- 小红书 / X：只填不发，不碰草稿。

普通网页（包括公众号后台）不会出现这个按钮。检测只认渲染层同时存在的 `#pv-preview` 与 `#pv-zoom-inner` 结构；换成别的排版工具，只要产出页带这两个标记也能用。

### 入口四：外部网页调起（默认拒绝）

第三方网页可以通过 `chrome.runtime.sendMessage(扩展 ID, {type:'pubkit:deliver', payload})` 投递一篇 v2 稿件。安全模型是**默认拒绝**：

- popup 的「外部网页调起」白名单默认为空，空数组时任何外部来源都被拒绝；
- 需要用户手动添加精确 origin（如 `https://tool.example.com`）或域名通配（如 `*.example.com`）；
- 第三方只能**投递**，消息类型只有 `pubkit:deliver` 一种，没有任何发布 / 点击 / 改状态的能力；
- 单条 payload 上限 8 MB（UTF-8 字节），超限直接拒绝，不静默截断。

接入文档见 [`docs/INTEGRATION.md`](docs/INTEGRATION.md)。

## 三平台能力矩阵

| 能力 | 微信公众号 | 小红书 | X |
| --- | --- | --- | --- |
| 填入方式 | 新开一个带 token 的图文编辑器页，按 HTML 原文填入正文 | 打开发布页，分别填标题 / 正文 / 图片 / 话题 | 用官方 Web Intent 打开发布框，正文与 `#话题` 由 X 自己预填，插件只回读校验，不程序化写正文 |
| 标题 | 独立标题框，**≤ 64 字** | 独立标题框，**≤ 20 字** | **没有标题字段**；标题会折进正文首行 |
| 正文 | HTML 原文，无字数上限 | 纯文本，**≤ 1000 字** | 纯文本，**≤ 280 字**（X 自己的计数口径可能更严格） |
| 图片 | 上传到公众号素材库（本地图片直接上传，不转 Base64），数量不限 | **≤ 18 张** | **≤ 4 张**，由插件通过发布框的文件输入上传 |
| 话题 | 平台不接正文话题 | 正文内 `#话题`，需要落成页面上的真实话题 chip | 进 intent URL 的 `hashtags` 参数，由 X 展开成正文末尾的 `#话题` |
| 发布 | **由你点** | **由你点** | **由你点** |

三个平台都只填不发：内容填好后，发布按钮由你按。平台上限是平台规则，不是 PubKit 的偏好。超限时 PubKit **不静默截断**：内容原样填入，同时在面板 / 预览卡里明确提示你需要精简或拆条。

## 只填不发

> **插件永远不点发表 / 发布 / 群发 / Post。** 这条边界写死在代码与测试里，不是一句产品口号。

唯一的例外是公众号的「保存为草稿」，而且它**只对兼容预览页浮动按钮那个入口成立**：

- 你打开预览页，点右下角浮动按钮选择公众号；
- 正文注入成功后，插件会替你点一下编辑器底部的「保存为草稿」；
- 只点保存类按钮，带「发表 / 群发 / 预览」字样的一律不碰。

| 入口 | 会填入 | 会自动保存草稿 |
| --- | --- | --- |
| popup 快速注入 | 按稿件内容 | 否 |
| 拖拽稿件文件 | 按稿件内容 | 否 |
| Agent `publish`（spool + native host） | 按稿件内容 | 否 |
| 兼容预览页浮动按钮 | 标题、正文 | 仅公众号：是（注入成功后点一次「保存为草稿」）；小红书 / X：否 |

## 架构

```mermaid
flowchart LR
    MPD["mpdesign（可选，不随 PubKit 安装）"]:::optional
    CLI["skill/pubkit cli.js publish"]
    SPOOL["~/.pubkit/spool"]
    HOST["agent/native-host.mjs（可选）"]
    EXT["Chrome 扩展 plugin/"]
    PLAT["平台发布页（只填不发）"]
    PREVIEW["兼容预览页浮动按钮"]

    MPD -. 生成自包含 HTML .-> CLI
    CLI --> SPOOL
    SPOOL --> HOST
    HOST --> EXT
    EXT --> PLAT
    MPD -. 渲染预览页 .-> PREVIEW
    PREVIEW -. 直接调扩展导入路由 .-> EXT

    classDef optional stroke:#6b7280,stroke-width:1px,stroke-dasharray:5 5
```

- **mpdesign** 只在需要排版时出现：生成自包含 HTML 后退出链路，PubKit 不依赖它。
- **`skill/pubkit publish`** 把 HTML 与图片组装成 spool v2 稿件：图片从 data URI 解码落盘，稿件原子写入 `~/.pubkit/spool`。
- **native messaging 宿主** 是可选桥：扫描 spool，把稿件帧交给扩展；扩展受理后删除 spool 文件，并把 `acked` / `injected` 写进本机回执。
- **扩展** 按平台打开发布页，由 content script 填入标题、正文、图片与话题，然后停手。
- **兼容预览页浮动按钮** 不经过 spool 与宿主：页面在浏览器里打开后，直接调扩展的导入路由。

协议全文见 [`docs/PUBKIT_PROTOCOL.md`](docs/PUBKIT_PROTOCOL.md)。

## 测试

```bash
cd tests
npm install
npm test
```

单元测试使用 jsdom 与 stub 的 `chrome.*`，覆盖平台适配、图片分类、popup、bridge、native host 与红线守卫。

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

当前基线（导出时实跑）：单元测试 **62 个文件 / 4832 条断言**；E2E **14 个 suite / 792 条断言**。公开导出只包含 PubKit 自己的测试；mpdesign 的排版测试与资产不在公开导出中。

构建可发布件：

```bash
node tools/build-release.mjs --no-site   # 扩展 + 投递 Skill 的 zip
node tools/build-bundle.mjs --public     # PubKit-only 完整包
```

## 已知限制

<details>
<summary><b>展开 9 条已知限制</b></summary>

1. **尚未上架 Chrome Web Store**：目前只能用开发者模式加载已解压的扩展。
2. **小红书话题面板仍未完全真机复核**：正文话题需要落成发布页上的真实话题 chip，部分面板 DOM 来自 bundle 推断；平台改版或 A/B 测试时可能失效，失败会写进预览卡 notes，不会假装成功。
3. **X 用官方 Web Intent，不程序化写正文**：这是 2026-11-15 真机返工后的结论。正文超过 280 字、或 X 自己的计数口径更严格时，X 可能拒绝发布；PubKit 的提示是保守下限。
4. **公众号图文需要人工预览（若使用 SVG 排版）**：本机 Chrome 与自动化环境都不是微信 X5。定稿前请在编辑器里点「预览」，用手机微信确认排版、SVG 交互与图片。
5. **微信公众号封面未接入**：`cover` 目前只影响预览卡缩略图，不会替你在编辑器里设置封面。
6. **平台 DOM 会变**：填入依赖各平台发布页的 DOM。平台改版后需要更新 content script；「只填不发」的红线不随 DOM 变化。
7. **登录态由平台页面自己判定**：没登录时发布会跳登录页。PubKit 不接管登录，也不保存账号密码。
8. **仅支持 Chromium 系浏览器**：Firefox / Safari 未适配。
9. **本地图片需要 file 访问权限**：未打开「允许访问 file 网址」时，本地图片会取失败并从正文移除，预览卡会提示，不会静默丢图。

</details>

## 文档

| 文档 | 内容 |
| --- | --- |
| [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) | 安装注册、三平台流程、调试、常见故障、真机验收清单 |
| [`docs/PUBKIT_PROTOCOL.md`](docs/PUBKIT_PROTOCOL.md) | Agent → 插件的 spool v2 协议、宿主帧、故障自解释 |
| [`docs/INTEGRATION.md`](docs/INTEGRATION.md) | 第三方网页 / 本地软件接入：消息 schema、白名单、错误码 |
| [`docs/WECHAT_DOM_ANALYSIS.md`](docs/WECHAT_DOM_ANALYSIS.md) | 微信公众号编辑器控件编目与真机依据 |
| [`docs/XHS_DOM_ANALYSIS.md`](docs/XHS_DOM_ANALYSIS.md) | 小红书发布页 DOM 调研与真机待验项 |
| [`docs/X_DOM_ANALYSIS.md`](docs/X_DOM_ANALYSIS.md) | X 发布框调研与 Web Intent 返工记录 |
| [`docs/CONTROLS_ENVELOPE.md`](docs/CONTROLS_ENVELOPE.md) | 发布页辅助控件信封：编目、类型校验与安全闸门 |
| [`docs/REAL_DOM_PROBE.md`](docs/REAL_DOM_PROBE.md) | 小红书 / X 真机 DOM 探针的用法与回贴流程 |
| [`docs/DOM_ANALYSIS.md`](docs/DOM_ANALYSIS.md) | 微信公众号编辑器 DOM 历史记录（非当前设计） |
| [`docs/BILIBILI_DOM_ANALYSIS.md`](docs/BILIBILI_DOM_ANALYSIS.md) | B 站发布页 DOM 分析（工具参考，B 站不是当前支持的发布平台） |
| [`skill/pubkit/SKILL.md`](skill/pubkit/SKILL.md) | 投递 Skill 的命令、旗标与 Agent 自由度 |

mpdesign 是独立产品，未随本仓库发布；需要公众号 SVG 排版请从它的独立仓库获取。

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

**PubKit · Public Beta 0.5.0 · 只填不发，发布由你点。**
