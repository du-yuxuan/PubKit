---
name: pubkit
description: 将排版完成的文章（公众号秀米级 SVG 交互排版或任意 HTML）打包为投递稿件，由插件在微信公众号、小红书、X 三个平台的发布页里把标题、正文、图片、话题填好，由你手动加载的浏览器插件执行——发布由你自己点。当你要求「把这篇发到公众号/小红书/X」「投递这篇稿子」「看看 spool 里还有什么稿」「PubKit 能不能用」时使用。
---

# pubkit — 本地多平台内容投递与填入（排版 → 投递 → 插件 → 发布页）

本文适合谁：被唤醒来投递文章的 Agent。

读完你会做什么：把一份 HTML 变成稿件，用 `publish` 交给插件填进发布页，并检查回执。

PubKit 面向 AI Agent 与内容工作流，将单份自包含 HTML 按平台规范完成格式解析、素材处理与字段映射，精准注入微信公众号、小红书与 X 发布编辑器。

稿件来源不限：Agent 可以直接生成自包含 HTML，也可以搭配独立可选上游 MpDesign；MpDesign 不随 PubKit 打包。

你负责投递与填入：把 HTML 组装成稿件、写入 spool、查看状态。

你不负责排版，也不负责发布。排版交给上游的可选 Skill（`mp-wechat-layout`）或 MpDesign；发布按钮必须留给你在平台页面亲手触发，禁止自动化。

边界：只填不发；超限只提示，不静默截断；不保存账号、密码、Cookie、token；扩展必须你手动加载；不代登录。仅兼容预览页浮动按钮注入公众号时会点一次保存草稿，popup、拖拽、Agent / CLI 都不自动存草稿；小红书与 X 不碰草稿。

**目录位置**

- 源码仓库：扩展在 `plugin/`。
- 完整包 `PubKit-0.5.0-complete.zip`：同一扩展在 `extension/`。下文的 `plugin/...` 要换成 `extension/...`。
- 单独 Skill 包 `pubkit-skill-0.5.0.zip`：不含 `docs/`，文档从公开仓库读。完整包的文档在包根 `docs/`。

**产物页平台声明**

1. 排版时按规格的 `platform` 字段，在 `<head>` 写 `<meta name="pubkit-platform" content="wechat|xhs|x">`。不写时按 `wechat`。
2. `publish` 与预览页浮动按钮（`plugin/page/bridge.js`）都读这个 meta。
3. 默认平台优先级：`--platform` > spec.platform > 这个 meta > wechat。
4. 临时改平台用命令行旗标。meta 里有不认识的平台会报错，不会静默回退。

**扩展与宿主**

- 扩展由你手动加载。
- spool 是稿件队列；`plugin/page/bridge.js` 提供网页入口。
- `saveDraft:true` 只在 Skill 预览页浮动按钮触发。
- 回执记录注入结果；发布页是插件填内容的平台页面。

执行时严守以下三条边界，别越界：

1. **不重复实现排版**。要 SVG 交互、去 mp-wechat-layout；本 skill 只收一份 HTML。
2. **不重复实现 spool 写入**。落盘复用 mp-wechat-layout 的 `lib/shared/push.js` 的
   `buildPushPayload` / `writeFiles`（图片 dataURL 解码落盘、`.tmp → rename` 原子写）。`push` 只是模块名，对外命令见下文。
3. **不代你发布**。三个平台都是「只填不发」：插件把内容填进发布页就停。
   仅兼容预览页浮动按钮注入公众号时，会点一次「保存为草稿」（只点保存类按钮）；
   popup、拖拽、Agent / CLI 都不自动存草稿，小红书与 X 连草稿都不碰。

`publish` 把稿件交给宿主，`status` 看等待队列，`doctor` 做只读体检，`controls` 查辅助控件表。

## 与排版上游的分工

你会得到什么：一份自包含 HTML 文章页。

前提：正文围在原文规定的标记内，平台声明写在 `<head>`。`<meta name="pubkit-platform">` 的默认来源见上节。

| 层 | 谁做 | 产物 |
| --- | --- | --- |
| 排版 | 外部上游（例如 MpDesign / `mp-wechat-layout`） | 一份自包含 HTML 文章页（正文被 `<!--pv-body-->` 圈住） |
| **投递** | **本 skill（pubkit）** | spool v2 稿件 `<id>-<platform>.json` + `assets/<id>/<n>.<ext>` |
| 注入 | 浏览器插件（PubKit 扩展） | 发布页里填好的标题/正文/图片/话题 |

平台规则（上限、URL、正文模式）的**唯一事实源**是插件那份
`plugin/background/platform-adapters.js`（完整包是 `extension/background/platform-adapters.js`）；本 skill 带一份**只读镜像**
（`lib/platforms.js`），由 `tests/t_pubkit_skill.js` 跨文件锁死。

超限**不静默截断**：本 skill 在终端提示一句，插件侧也只上报不截断——
你必须自己知道「平台只收到了前 N 字」。

## 三平台能力矩阵

你会得到什么：三个平台各自的填入方式、字数与图片上限、话题写法和确认要求。

前提：先看矩阵，再决定用哪些参数。

| | 微信公众号 `wechat` | 小红书 `xhs` | X `x` |
| --- | --- | --- | --- |
| 填入方式 | 新开一个带 token 的编辑器页，正文按 HTML 原文填 | 打开发布页，正文剥成纯文本填 | **经由 X 官方 Web Intent 打开发布页**（`/intent/post?text=…&hashtags=…`），由 X 自行将文本预填进输入框；插件仅回读校验，**不向输入框写入任何字符**（程序写入仅改 DOM，X 发布时读另一套内部状态） |
| 标题 | 独立标题框，**≤ 64 字** | 独立标题框，**≤ 20 字** | **没有标题字段**；给了 `--title` 会折进正文首行 |
| 正文 | HTML 原文（SVG 交互保留） | 纯文本，**≤ 1000 字** | 纯文本，**≤ 280 字** |
| 图片 | 不限 | **≤ 18 张** | **≤ 4 张** |
| 话题 | 不接 | 正文内 `#话题` | 写入 `hashtags` 参数，由 X 展开至文末 `#话题`；正文里已有的 `#话题` 不再传 |
| 发布谁点 | 你（插件只填；**仅 Skill 预览页浮动按钮入口**会点击「保存为草稿」，本 skill 的 `publish` 不会代点） | 你 | 你 |
| **辅助控件** | 0 项已接入（10 项已编目） | 0 项已接入（29 项已编目） | 0 项已接入（10 项已编目） |
| **要二次确认的** | 定时发表 | 定时发布、选择群聊 | Schedule post |

所谓「辅助控件」，指发布页正文区域下方的各类配置项（例如定时发布、评论权限、公开可见、合集等）。它们与标题、正文、图片、话题共用**同一条信封**（即 spool v2 的顶层 `controls` 映射），但在 Phase 2a 阶段仅承担**编目与闸门**职责：全表控件均标记为 `impl:false`，不会自动点击或填充，设置后仅返回「已编目、未接入」的提示信息。详细设计请参阅 [`docs/CONTROLS_ENVELOPE.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/CONTROLS_ENVELOPE.md)。

表格中的控件统计数由 `tests/t_pubkit_skill.js` **直接从控件表实时统计**并逐格比对，不依赖人工抄写——此前三份文档手工汇总发生漂移（7190 与实测 7290 不符）的教训已记录在 `tests/run-unit.js` 文件顶部。

遇到字符超限时**绝不静默截断**：本 skill 在终端提示，插件端也只上报不截断——你必须知道「平台只收到了前 N 字」。

### 1.0.0 PolyForm Noncommercial 许可证

源码公开，个人与非商业用途免费；商业使用需单独授权，见公开仓库的 COMMERCIAL.md。

## 命令

你会得到什么：一条命令完成一次投递或一次只读检查。

前提：命令都在仓库根目录执行。

```bash
# 1. 投递一篇（最常见）
node skill/pubkit/cli.js publish out/article.html --platform wechat

# 2. 带元数据
node skill/pubkit/cli.js publish out/article.html --platform xhs \
    --title "标题（≤20 字）" --tags "效率,工具" --cover cover.png

# 3. 用 spec 描述一篇（JSON）
node skill/pubkit/cli.js publish --spec spec.json --platform x
#    spec = { platform?, title?, html? | file?, cover?, images?, tags?, controls? }

# 4. 带辅助控件（定时发布要二次确认，见下）
node skill/pubkit/cli.js publish out/article.html --platform xhs \
    --set schedule=2026-11-20T20:00:00+08:00 --confirm-risky schedule

# 5. 这个平台能配哪些辅助控件（设 --set 之前先问它）
node skill/pubkit/cli.js controls --platform xhs

# 6. 机器可读输出
node skill/pubkit/cli.js publish out/article.html --platform x --json

# 7. 看 spool 里还剩什么 + 最近回执
node skill/pubkit/cli.js status

# 8. 体检：宿主注册没、spool 能不能写（只读，不改注册）
node skill/pubkit/cli.js doctor
```

逐条说明：什么时候用，预期结果是什么。

- 第一条（投递一篇）：默认投递时用。结果：稿件写入 spool，插件去公众号发布页填内容。
- 第二条（带元数据）：要指定标题、话题、封面时用。结果：元数据随稿件进入对应平台。
- 第三条（用 spec）：想用 JSON 一次描述正文、图片、控件时用。结果：按 spec 生成同一份 spool v2 稿件。
- 第四条（带辅助控件）：要设置定时发布等控件时用。结果：控件进入 payload，同时你必须确认风险；插件仍会要求手动勾选。
- 第五条（查控件表）：写键值之前先用它查表。结果：列出该平台每个控件的 id / kind / safety / impl / warn / evidence。
- 第六条（机器可读输出）：脚本要读结果时用。结果：stdout 只输出 JSON。
- 第七条（看 spool 与回执）：想知道队列和回执进度时用。结果：列出 spool 剩余稿件与最近回执；也能看到稿件是否带控件。
- 第八条（体检）：投出去没动静时用。结果：报告宿主注册与 spool 可写状态；只读，不改注册。

当使用键值写法时：键必须在目标平台控件表里；同键重复时后者生效；按键值首个分隔序号分隔，值里可以有该符号。

当使用风险确认写法时：声明你已确认 RISKY 控件的后果。它不写进 payload，也不能替代插件预览卡上的手动勾选。

旗标逐字如下。

| 旗标 | 说明 |
| --- | --- |
| `--platform` | `wechat` / `xhs` / `x`（别名也认：`mp`、`小红书`、`xiaohongshu`、`twitter`、`tweet`…）。缺省 `wechat` |
| `--title` | 显式标题；不给就从 HTML 第一个 `<h1>/<h2>` 取（X 例外：X 没有标题字段） |
| `--tags` | 话题标签，逗号分隔（带不带 `#` 都行） |
| `--cover` | 封面：本地路径或 http(s) URL |
| `--browser` | 定向到某个浏览器（`chrome`/`arc`/`edge`/`brave`/`chromium`/`zigzag`/`ego`） |
| `--spool-dir` | spool 目录（默认 `~/.pubkit/spool`，`PUBKIT_SPOOL_DIR` 优先） |
| `--set` | **可重复传入**：配置单条辅助控件，例如 `--set schedule=2026-11-20T20:00:00+08:00`。键名须存在于目标平台控件表（用 `node cli.js controls --platform xhs` 查询）；同键重复传入时后者生效；按**首个** `=` 分隔键值，故值内部可包含 `=` |
| `--confirm-risky` | **可重复传入**：声明已确认 RISKY 控件（如定时发布或变更分发范围）的风险后果。此旗标**不会写入 payload**，也**无法替代**你在插件预览卡上的手动勾选 |
| `--json` | 仅向 stdout 输出 JSON 数据（面向人类的提示信息除 stderr 外一律抑制） |

遇到未知旗标一律报错退出（退出码 1），不再将其当成位置参数静默放行——过去 `publish out.html --schedual 20:00` 会照常完成投递，导致你误以为定时已经生效。

退出码定义：`0` 代表执行成功；`1` 代表参数或输入错误（如平台未定义、浏览器 id 无法识别、控件 id 不存在、RISKY 控件缺少确认、传入未知旗标）；`2` 代表稿件处理失败（如正文读取失败、提取不到标题、写盘异常）。执行 `doctor` 时返回 `1` 说明存在待处理的环境检查项。

## 投递后会发生什么

```bash
pubkit publish → ~/.pubkit/spool/<id>-<platform>.json   （原子写：先 .tmp 再 rename）
                ~/.pubkit/spool/assets/<id>/<n>.<ext>    （dataURL 解码落盘，零 Base64）
                      ↓ 宿主（agent/native-host.mjs，Chrome 按需拉起）每 500ms 扫 spool
                native messaging {type:'draft', payload}
                      ↓ 插件 service worker：平台路由 → 正文组装 → 新开发布页
                标题 / 正文 / 图片 / 话题 填进发布页
                      ↓ **停在这里**——发布由用户在页面上自己点
```

回执文件（`~/.pubkit/receipts/<id>.json`）记录投递进度：

| state | 含义 |
| --- | --- |
| `acked` | 插件已接收请求并打开目标页（**此时正文未必已注入**） |
| `injected` | 正文已实际写入编辑器 |
| `inject_failed` | 注入环节出错（具体原因见 `detail` 字段） |

运行 `status` 可一并查看 spool 积压数量与近期回执进度。`status` 目前也能反映 spool 稿件是否携带了辅助控件；至于控件最终是否填入成功，需待宿主侧在 Phase 2a 之后于回执中补充 `controls` 字段方可确认。

**无宿主环境同样可用**：浏览器扩展通过 `plugin/page/bridge.js` 会在排版预览页右下角渲染「导入到…」浮层按钮，你点击选择平台即可经由网页入口直接导入，全程无需启动 Agent 或配置 native messaging。

## 辅助控件（`--set`）

你会得到什么：正文下方的附加选项统一封装在同一条信封内。

前提：控件在 spool v2 顶层 `controls` 映射里，每项只有 `{kind, value}`。

```bash
# 先问这个平台能配什么（id / kind / safety / impl / warn / evidence 全列出来）
node skill/pubkit/cli.js controls --platform xhs

# 再设
node skill/pubkit/cli.js publish out/article.html --platform xhs \
    --set comment_scope=仅粉丝可评论 \
    --set schedule=2026-11-20T20:00:00+08:00 --confirm-risky schedule
```

传入辅助控件必须遵守三条刚性约束，触犯任意一条即以**退出码 1** 中止，绝不静默丢弃：

1. **键名必须精确匹配目标平台控件表的 id**。例如 `schedule` 归属小红书，而 X 平台对应键名为 `x.schedule`——通过命名空间前缀区分同类功能，防止将 X 的定时配置误投至小红书。报错信息会一并列出该平台支持的全部合法键。
2. **参数值须符合控件 `kind` 规范**：`toggle` 类型仅接受 `true` / `false`（拒绝 `1`/`0`/`yes`/`no`）；`select` 类型必须传入界面展示的**选项文案**（而非底层 `option.value`）；`datetime` 类型须采用附带时区偏移的 ISO-8601 格式（例如 `2026-11-20T20:00:00+08:00`，空格分隔或缺失偏移量均视为无效）。
3. **RISKY 控件必须配套 `--confirm-risky`**。定时发布、选择群聊、`Schedule post` 等操作会使内容在未来自动发出或改变分发范围，未显式确认将直接退出并返回 1，同时逐字打印后果说明。**命令行确认仅是三道防线中的第一道**：真正注入前，插件还要求你在预览卡上逐项手动勾选，这才是核心拦截机制——`--confirm-risky` 刻意不写入 payload，正是为了杜绝 Agent 越权替你确认。

Phase 2a 阶段全表均为 `impl:false`，即**不自动填充任何辅助控件**。配置后会收到「已编目、未接入」的反馈（待真机证据完善后再开放接入，详见设计文档 §8.2 / §8.3）。若 spec 中已包含 `controls` 字段，`--set` 传入的值会覆盖其同 id 的 value（执行合并而非整表替换）。

## Agent 自由度（三层）

你会得到什么：可调空间；都不传时，产物与默认逐字相同。

前提：每层只解决自己那一类选择。

| 层 | 载体 | 适合 |
| --- | --- | --- |
| ① **稿件级** | `--platform` / `--browser` / `--spool-dir` | 这一篇发哪个平台、哪个浏览器、投到哪个 spool |
| ② **平台级** | `--title` / `--cover` / `--tags` | 这一篇的标题、封面、话题（按平台上限与形态处理） |
| ③ **字段级（raw）** | spec 里的 `html` / `images` / `cover` 原值 | 直接指定正文与图片清单（清单排版之外的兜底） |
| ④ **控件级** | `--set <控件id>=<值>` / `--confirm-risky <控件id>` | 发布页上正文下方那一排配置（定时发布 / 评论权限 / 公开可见…） |

规则：

- **① 决定路由**：`platform` 决定插件开哪个发布页、按哪套上限组装正文。平台不认识就报错，**不静默降级成 wechat**——降级会把稿件投到错误的平台，而你以为他指定过了。
- **② 受平台约束**：标题超出上限只提示不截断；话题按平台形态进正文（`#话题`）。
- **③ 是逃生舱，不是免检舱**：`html` 里塞了什么由插件的规则引擎与微信白名单检查负责（mp-wechat-layout 的 `check` 查的是排版层合规）。排版能做的（SVG 交互、图册、折叠段落）一律交给 mp-wechat-layout，本 skill 不重复实现。
- **④ 的键空间严格限定于平台控件表**，不可凭空臆测：传入未知 id 直接以退出码 1 退出并列出合法清单；涉及 RISKY 级别（会让内容在未来自动发出或改变分发范围）的配置必须附加 `--confirm-risky`。先执行 `node cli.js controls --platform <id>` 查表，远比盲猜键名反复试错高效。

三层的详细契约与例子见 [`references/agent-freedom.md`](references/agent-freedom.md)，排版层自由度见上游说明文档，不在本仓库范围内。

## 常见问题

按"看到什么 → 做什么"处理。

| 现象 | 处理 |
| --- | --- |
| `取不到文章标题` | 传 `--title`，或确认 HTML 里有 `<h1>`/`<h2>` |
| `platform 只支持 wechat / xhs / x` | 平台 id 写错了（`douyin` 之类还没接入） |
| `"xxx" 不是合法旗标` | 旗标拼错（退出码 1，报错列出全部合法旗标）。位置参数别加 `--` |
| `控件 <id> 不在<平台>的支持清单里` | 键名错或平台不支持（X 定时键是 `x.schedule`）。运行 `node cli.js controls --platform <id>` 核对 |
| `这篇稿件要设 N 项会让内容在未来自动发出…` | 缺确认。补 `--confirm-risky <id>`；补完仍未最终确认，填入前还要在插件预览卡手动勾选 |
| `控件键 "xxx.confirm" 不合法` | 确认行为不能当控件值传。拆成 `--set xxx=<值>` 和 `--confirm-risky xxx` 两步 |
| `kind 是 "—" / "menu"…不能进 payload` | 值类型还没定型（Phase 2a 只支持 `toggle`/`select`/`datetime`），等真机验证 |
| 稿件投出去没动静 | 宿主异常时运行 `node skill/pubkit/cli.js doctor`。若宿主未注册，执行 `bash agent/register.sh --extension-id <扩展 ID>`，然后重启浏览器；也可以直接用网页一键入口 |
| 稿件一直躺在 spool | 目标浏览器没开 / 宿主没起来。`status` 看它还在不在，`--browser` 重新定向一篇 |
| `no_token`（公众号） | 同一个浏览器里打开一次 `mp.weixin.qq.com`，让地址栏出现 `token=` |
| 标题/正文超限 | 自己精简——插件**不会**替你截断 |

下一步：协议细节（字段、文件名、原子写约定）见 [`docs/PUBKIT_PROTOCOL.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/PUBKIT_PROTOCOL.md)；手动验收清单见 [`docs/USER_GUIDE.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/USER_GUIDE.md)。
