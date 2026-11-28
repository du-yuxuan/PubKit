<p align="center"><img src="plugin/assets/icon128.png" width="104" height="104" alt="PubKit logo"></p>

# PubKit

<p align="center"><b>把一份自包含 HTML 填进微信公众号、小红书与 X 的发布页；发布按钮始终由你按。</b></p>

<p align="center">
  <img alt="Version 0.5.0" src="https://img.shields.io/badge/version-0.5.0-07C160">
  <img alt="Platform Chrome / Chromium" src="https://img.shields.io/badge/platform-Chrome%20%2F%20Chromium-4285F4">
  <img alt="License PolyForm Noncommercial" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-2B6CB0">
  <img alt="Status Public Beta" src="https://img.shields.io/badge/status-Public%20Beta-F59E0B">
  <a href="https://pubkit.dyxuuu.com/"><img alt="Website pubkit.dyxuuu.com" src="https://img.shields.io/badge/website-pubkit.dyxuuu.com-8250DF"></a>
</p>

<p align="center">官网：<a href="https://pubkit.dyxuuu.com/">https://pubkit.dyxuuu.com/</a></p>

<p align="center">
  <a href="screenshots/popup.png"><img src="screenshots/popup-hero.png" width="31%" alt="PubKit popup 首屏：目标平台选择与快速注入"></a>
  <a href="screenshots/popup.png"><img src="screenshots/popup-panel-1.png" width="31%" alt="PubKit popup 中段：稿件文件拖拽与编辑器交互"></a>
  <a href="screenshots/popup.png"><img src="screenshots/popup-panel-2.png" width="31%" alt="PubKit popup 下段：图片上传缓存与外部网页调起白名单"></a>
</p>

<p align="center"><sub>点任意一张看完整 popup 截图（1440×6348）</sub></p>

## 为什么 PubKit

- **一份 HTML，三个平台。** 同一份自包含 HTML（样式内联、图片已带入）可以投到微信公众号、小红书和 X，不必为每个平台重做一套排版。
- **只填不发。** 扩展把标题、正文、图片与话题填进发布页就停；「发布 / 发表 / 群发 / Post」永远由你自己点。
- **本地运行。** 扩展、宿主与 CLI 都在本机运行，PubKit 没有自己的服务器；稿件不经过任何 PubKit 服务端，也不保存平台凭据。

它不生成排版，也不限制稿件来源——网页、编辑器、脚本或 Agent 产出的自包含 HTML 都可以交给它。
**mpdesign** 是独立的公众号排版产品，属于可选上游，不随 PubKit 发布，也不在下载包里。

## 怎么工作

1. 你（或你的 Agent / 工具）准备一份自包含 HTML。
2. PubKit 按平台规则把标题、正文、图片与话题填进发布页；超限只提示，不静默截断。
3. 你在发布页检查标题、正文、图片与话题，确认无误后**自己**点发布。

## 下载

| 下载项 | 说明 |
| --- | --- |
| [PubKit 0.5.0 完整包](https://github.com/du-yuxuan/pubkit/releases/latest/download/PubKit-0.5.0-complete.zip)（推荐） | Release 页标签「完整包」，文件名为 `PubKit-0.5.0-complete.zip`。含浏览器扩展、Skill、宿主、文档与安装说明，一次装齐。 |
| [浏览器扩展 zip](https://github.com/du-yuxuan/pubkit/releases/latest/download/pubkit-extension-0.5.0.zip) | 只有扩展。解压后用开发者模式加载，不提供 `.crx`，也没有应用商店版本。 |
| [Skill zip](https://github.com/du-yuxuan/pubkit/releases/latest/download/pubkit-skill-0.5.0.zip) | 只有投递 Skill，供 Agent / CLI 用户使用。解压到 `<Skill 根目录>/pubkit`；宿主只在完整包里。 |
| [安装说明](https://github.com/du-yuxuan/pubkit/releases/latest/download/INSTALL.md) | Release 页标签「安装说明」，文件名为 `INSTALL.md`；完整包内仍为 `安装说明.md`。 |
| [SHA256SUMS](https://github.com/du-yuxuan/pubkit/releases/latest/download/SHA256SUMS.txt) | 三个 zip 的校验和，下载后可核对。 |

完整包与单独 zip 来自同一次构建，版本一致；只替换扩展或 Skill 时可以分开下载。

## 由 Agent 开始

完整包（推荐）解压后包含 `extension/`、`agent/`、`skill/pubkit/` 与 `docs/`。三步装好：

1. **加载扩展。** `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 完整包选 `extension/`，扩展 zip 选根目录带 `manifest.json` 的文件夹。
2. **注册宿主。** 抄下扩展卡片上的 32 位扩展 ID，在完整包根目录运行下面的 `register.sh`。每台机器一次；Windows 在 Git Bash 里跑；注册后**完全退出浏览器再打开**。
3. **安装 Skill。** 把 `skill/pubkit/` 整个目录放进你的 Skill 根目录，目录名保持 `pubkit`。

**复制给 Agent：** 让 Agent 自己读安装说明并逐步执行。

```text
请读取 PubKit 的 Agent 配置说明并照做：
https://raw.githubusercontent.com/du-yuxuan/pubkit/main/docs/AGENT_SETUP.md

如果 raw 链接 404（仓库当前是 Private），改读本地源码仓库的 docs/AGENT_SETUP.md；如果你手里的完整包已包含该文件（v0.5.0 包尚未包含，main 分支下次打包才进），也可以直接读它；否则让我把内容贴给你。
仓库：https://github.com/du-yuxuan/pubkit

目标：把 skill/pubkit 安装到你的 Skill 目录，注册本机 native messaging 宿主，并一步步引导我加载 Chrome 扩展。扩展必须由我手动在 chrome://extensions 加载，不要尝试自动化或绕过；不要替我发布任何内容。
```

> 仓库当前是 Private：匿名/无权限读 raw 会 404。读不到时，把本地源码仓库（或已包含该文件的完整包）里的 `docs/AGENT_SETUP.md` 路径给 Agent，或直接把文件内容贴给它。完整配置步骤见 [docs/AGENT_SETUP.md](docs/AGENT_SETUP.md)。

```bash
# 每台机器一次：让浏览器能拉起本机宿主
bash agent/register.sh --extension-id <扩展 ID>

# 只读体检：宿主注册没、spool 能不能写（不改注册）
node skill/pubkit/cli.js doctor

# 投递一篇；平台、标题、话题都可以显式给
node skill/pubkit/cli.js publish out/article.html --platform xhs \
  --title "标题（≤20 字）" --tags "效率,工具"

# 看 spool 里还剩哪些稿 + 最近回执到哪一步
node skill/pubkit/cli.js status
```

给 Agent 的指令可以只说结果，例如：

> 把 `out/article.html` 投到小红书，标题不超过 20 字，话题「效率工具」。只填不发，投完把回执告诉我。

Agent 调 `publish` 写 spool，宿主把稿件转给扩展，扩展打开对应发布页并填入。`status` 与 `~/.pubkit/receipts/<id>.json` 里的 `acked` 只表示「已受理并开页」，`injected` 才表示正文真的填进去了。判断成没成看回执，不要看 spool 文件在不在。

## 手动开始（不装 Agent）

<details>
<summary>只用扩展：六步把第一篇填进发布页</summary>

1. 下载完整包（推荐）或单独的扩展 zip，解压到一个**长期不移动**的目录。
2. 打开 `chrome://extensions`，开启右上角的「开发者模式 / Developer mode」。
3. 点「加载已解压的扩展程序 / Load unpacked」：完整包选 `extension/`，扩展 zip 选根目录带 `manifest.json` 的那个文件夹。
4. 稿件里有本地图片时，在扩展卡片上打开「允许访问 file 网址 / Allow access to file URLs」。
5. 打开并登录目标平台的发布页，点工具栏里的 PubKit 图标，选平台、粘贴 HTML，点「注入到编辑器」。
6. 在发布页检查标题、正文、图片与话题，确认无误后**自己**点发布。

扩展 ID 由加载目录的绝对路径派生。移动或重命名目录会改变 ID；注册过 native messaging 宿主的话，需要用新 ID 重新注册。

</details>

## 接入你自己的工具

| 你的工具 | 接法 | 入口 |
| --- | --- | --- |
| Agent | 把 `skill/pubkit` 放进 Skill 目录，让 Agent 调 `publish` | 本文「由 Agent 开始」 |
| 本地 CLI / 脚本 | 直接调用 `node skill/pubkit/cli.js publish`，或按 v2 约定写 spool | [docs/INTEGRATE_YOUR_TOOL.md](docs/INTEGRATE_YOUR_TOOL.md) |
| 自己的网页 / 桌面工具 | `chrome.runtime.sendMessage` 发 `pubkit:deliver`，由用户授权来源 | [docs/INTEGRATE_YOUR_TOOL.md](docs/INTEGRATE_YOUR_TOOL.md) |

CMS 或排版工具产出的自包含 HTML 也走同一条投递链路：正文用 `<!--pv-body-->` 圈住，目标平台写进 `<meta name="pubkit-platform">`。完整导航与边界见 [接入你自己的工具](docs/INTEGRATE_YOUR_TOOL.md)。

## 四种用法

| 入口 | 怎么用 | 适合 |
| --- | --- | --- |
| popup 快速注入 | 点图标 → 选平台 → 粘贴 HTML → 注入 | 单篇、临时稿件 |
| 拖拽稿件文件 | 把 `.html` 或 `.json` 拖进 popup 的稿件区 | 已有文件、宿主未注册 |
| 兼容预览页浮动按钮 | 在带 `#pv-preview` 与 `#pv-zoom-inner` 的预览页（例如 mpdesign）右下角选平台并点击 | 排版后立即投递 |
| Agent / CLI | 用完整包里的宿主与 Skill：`node skill/pubkit/cli.js publish article.html --platform wechat` | 批量、自动化 |

前三种入口只需要扩展；Agent / CLI 还需要宿主与 Skill。第三方网页接入属于进阶用法，见 [docs/INTEGRATION.md](docs/INTEGRATION.md)。

## 平台支持

| 平台 | 标题 | 正文 | 图片 | 话题 | 发布 |
| --- | --- | --- | --- | --- | --- |
| 微信公众号 | ≤ 64 字 | HTML 原文，无字数上限 | 进素材库，数量不限 | 平台不接正文话题 | 由你点 |
| 小红书 | ≤ 20 字 | 纯文本，≤ 1000 字 | ≤ 18 张 | 正文 `#话题` 必须落成真实话题 chip | 由你点 |
| X | 无独立标题，折进正文首行 | 纯文本，≤ 280 字（X 自己的计数可能更严格） | ≤ 4 张 | 经 intent 的 `hashtags` 参数交给 X 展开 | 由你点 |

公众号保留 HTML / SVG 结构；小红书与 X 按纯文本填入。
这些上限是平台规则，不是 PubKit 的偏好。超限时 PubKit **不静默截断**：正文与图片会提示
精简或拆条；公众号标题在 popup 路径不拦截，由发布页按平台规则处理。

## 只填不发

> **插件永远不会点发表、发布、群发或 Post。** 这条边界写死在代码与测试里；
> 带「发表 / 群发 / 预览」字样的按钮也一律不碰。

| 入口 | 会自动保存草稿吗 |
| --- | --- |
| popup 快速注入 | 否 |
| 拖拽稿件文件 | 否 |
| Agent `publish` | 否 |
| 兼容预览页浮动按钮 | 仅公众号：正文注入成功后点一次「保存为草稿」；小红书 / X：否 |

## 常见问题

**扩展没反应，或者 ID 变了？**
在 `chrome://extensions` 点一次「重新加载」，再刷新发布页。ID 由目录绝对路径派生，移动目录后
ID 会变；注册过宿主的话，拿新 ID 重跑一次注册脚本。

**本地图片没进正文？**
打开扩展卡片上的「允许访问 file 网址」。没开时本地图会取失败并从正文移除，面板会写明原因，
不会静默丢图；远程 http(s) 图片不受影响。

**小红书话题没有变绿 / 不是真实话题？**
正文里的 `#话题` 必须落成发布页上的真实话题 chip 才算成功。没落成时 PubKit 会把原因写进
notes，不会假装成功；可以手动选中平台推荐的话题后再试。

**X 正文超过 280 字？**
X 自己的计数口径（URL、CJK、emoji）可能比 280 更严格。请先精简再投递；PubKit 不截断，
也不程序化改写 X 的正文。

**它会替我发布吗？**
不会。三个平台的发布按钮都只由你按。唯一的自动点击是兼容预览页选公众号时的一次
「保存为草稿」，见上文。

**有 Chrome Web Store 或 Firefox 版吗？**
没有。当前只支持 Chrome / Chromium 系浏览器，用开发者模式加载已解压的扩展；不提供 `.crx`，
Firefox / Safari 未适配。

## 更多文档

[使用指南](docs/USER_GUIDE.md) · [接入你自己的工具](docs/INTEGRATE_YOUR_TOOL.md) ·
[Agent 配置说明](docs/AGENT_SETUP.md) · [第三方网页接入](docs/INTEGRATION.md) ·
[投递协议](docs/PUBKIT_PROTOCOL.md) ·
[辅助控件](docs/CONTROLS_ENVELOPE.md) · [隐私](PRIVACY.md) · [安全](SECURITY.md) ·
[贡献](CONTRIBUTING.md) · [更新日志](CHANGELOG.md)

## 许可证

PubKit 采用 **PolyForm Noncommercial 1.0.0**，source-available，个人与非商业用途免费；
商业使用需要单独授权，见 [COMMERCIAL.md](COMMERCIAL.md)、[LICENSE](LICENSE) 与
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
许可证正文以 [PolyForm Noncommercial 1.0.0 官方文本](https://polyformproject.org/licenses/noncommercial/1.0.0) 为准，本项目未改写条款。

Required Notice: Copyright Duyuxuan (https://pubkit.dyxuuu.com/)

---

**PubKit · Public Beta 0.5.0 · 只填不发，发布由你点。**
官网：<https://pubkit.dyxuuu.com/>
