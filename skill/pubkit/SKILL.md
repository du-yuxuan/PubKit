---
name: pubkit
description: 将排版完成的文章（公众号秀米级 SVG 交互排版或任意 HTML）打包为投递稿件并送入浏览器插件，由用户手动加载的插件在微信公众号、小红书、X 发布页自动填入标题、正文、图片与话题——最终发布操作严禁自动化，必须由用户自行点击。适用场景包括「把这篇发到公众号/小红书/X」「投递这篇稿子」「看看 spool 里还有什么稿」「PubKit 能不能用」。
---

# pubkit — 发布编排（排版 → 投递 → 插件 → 发布页）

本 skill 专司**投递编排**：把单份 HTML 转换为 **spool v2 稿件** 并以原子方式写入 spool，等待用户手动加载的浏览器插件读取后，在目标平台的发布界面完成内容填表。

**排版与发布均不在职责范围内。** 排版交给外部可选上游（如 MpDesign）处理；发布按钮则必须留给用户在平台页面亲手触发，禁止任何形式的自动化发布。

**目录位置说明**：在源码仓库中，浏览器扩展位于 `plugin/`；而在完整发行包（`PubKit-0.5.0-complete.zip`）里，同一扩展对应的目录是 `extension/`，阅读下文 `plugin/...` 时请按完整包路径替换为 `extension/...`。若单独下载 Skill（`pubkit-skill-0.5.0.zip`），包内不附带 `docs/`，相关文档需通过公开仓库链接访问；完整包内的对应文件则存放在包根目录 `docs/` 下。

## 与排版上游的分工

| 层 | 谁做 | 产物 |
| --- | --- | --- |
| 排版（可选，不在本仓库） | 外部上游（例如 MpDesign / `mp-wechat-layout`） | 单份自包含 HTML 文章页（`<!--pv-body-->` 包裹正文，`<head>` 中通过 `<meta name="pubkit-platform">` 声明目标平台） |
| **投递** | **本 skill（pubkit）** | spool v2 稿件 `<id>-<platform>.json` + `assets/<id>/<n>.<ext>` |
| 注入 | 浏览器插件（PubKit 扩展） | 发布页里填好的标题/正文/图片/话题 |

**产物页内嵌平台声明**：排版阶段依据规格中的 `platform` 字段，在 `<head>` 写入 `<meta name="pubkit-platform" content="wechat|xhs|x">`（缺省按 `wechat` 处理）。无论是本 skill 的 `publish` 还是预览页浮动按钮（`plugin/page/bridge.js`），均以此标签作为默认平台来源，整体优先级遵循「`--platform` 旗标 > spec.platform > 这个 meta > wechat」。因此向 AI 下达指令时无需反复声明平台——规格写明后产物页会自带信息；若需临时切换，通过旗标即可覆盖。若 meta 中出现未识别的平台值，系统会直接报错，不会静默回退。

执行时严守以下三条边界：

1. **绝不越界实现排版**。凡涉及 SVG 交互等排版能力，一律交回外部上游（如 MpDesign）；本 skill 仅接收一份完整的自包含 HTML。
2. **绝不另起炉灶写 spool**。磁盘写入统一调用 `lib/shared/push.js` 提供的 `buildPushPayload` 与 `writeFiles`（负责图片 dataURL 解码落盘及 `.tmp → rename` 原子替换）。`push` 仅是共享模块的内部命名，**并非对外子命令**；外部调用请使用 `publish` / `status` / `doctor`（`controls` 查控件表）。
3. **严禁自动发布**。三端均执行「只填不发」策略，插件将内容填入发布页后即停止动作。其中小红书与 X 完全不触碰草稿；微信公众号「顺手点一次保存为草稿」（仅限点击保存类按钮）的行为**仅限 Skill 预览页浮动按钮入口**（由 `plugin/page/bridge.js` 发送 `saveDraft:true` 触发）。通过本 skill 的 `publish` 走 native messaging 草稿路由，以及 popup 快速注入或拖稿，均遵循「填入正文即停」，**不会自动保存草稿**。

## 三平台能力矩阵

各平台的上限、目标 URL 与正文形态以插件侧的 `plugin/background/platform-adapters.js`（完整包对应 `extension/background/platform-adapters.js`）为**唯一事实源**；本 skill 内置一份**只读镜像**（`lib/platforms.js`），两者一致性由 `tests/t_pubkit_skill.js` 跨文件校验锁定。

| | 微信公众号 `wechat` | 小红书 `xhs` | X `x` |
| --- | --- | --- | --- |
| 填入方式 | 打开附带 token 的新编辑器页，直接写入 HTML 原文 | 打开发布页，提取纯文本后填入正文 | **经由 X 官方 Web Intent 打开发布页**（`/intent/post?text=…&hashtags=…`），由 X 自行将文本预填进输入框；插件仅做回读校验，**不向输入框写入任何字符**（实测发现程序写入仅改 DOM，X 发布时读取的是另一套内部状态） |
| 标题 | 独立标题框，**≤ 64 字** | 独立标题框，**≤ 20 字** | **无独立标题栏**；传入 `--title` 时会合并到正文首行 |
| 正文 | HTML 原文（保留 SVG 交互） | 纯文本，**≤ 1000 字** | 纯文本，**≤ 280 字** |
| 图片 | 不限 | **≤ 18 张** | **≤ 4 张** |
| 话题 | 不接 | 正文内 `#话题` | 写入 intent URL 的 `hashtags` 参数（裸词、逗号分隔），由 X 自动展开至文末 `#话题`；正文中既有的 `#话题` 不再重复传递 |
| 发布谁点 | 你（插件只填；**仅 Skill 预览页浮动按钮入口**会顺带点击「保存为草稿」，本 skill 的 `publish` 不会代点） | 你 | 你 |
| **辅助控件** | 0 项已接入（10 项已编目） | 0 项已接入（29 项已编目） | 0 项已接入（10 项已编目） |
| **要二次确认的** | 定时发表 | 定时发布、选择群聊 | Schedule post |

所谓「辅助控件」，指发布页正文区域下方的各类配置项（例如定时发布、评论权限、公开可见、合集等）。它们虽与标题、正文、图片、话题共用**同一条信封**（即 spool v2 的顶层 `controls` 映射），但在 Phase 2a 阶段仅承担**编目与闸门**职责：全表控件均标记为 `impl:false`，不会自动点击或填充，设置后仅返回「已编目、未接入」的提示信息。详细设计请参阅 [`docs/CONTROLS_ENVELOPE.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/CONTROLS_ENVELOPE.md)。

表格中的控件统计数由 `tests/t_pubkit_skill.js` **直接从控件表实时统计**并逐格比对，不依赖人工抄写——此前三份文档手工汇总发生漂移（7190 与实测 7290 不符）的教训已记录在 `tests/run-unit.js` 文件顶部。

遇到字符超限时**绝不静默截断**：本 skill 会在终端输出提示，插件端同样只做上报而不裁剪内容，确保用户明确知晓平台实际仅接收前 N 字。

## 命令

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

常用旗标：

| 旗标 | 说明 |
| --- | --- |
| `--platform` | 指定 `wechat` / `xhs` / `x`（兼容别名如 `mp`、`小红书`、`xiaohongshu`、`twitter`、`tweet`…）。未传时默认为 `wechat` |
| `--title` | 手动指定标题；省略则自动抓取 HTML 首个 `<h1>/<h2>`（X 平台无标题字段除外） |
| `--tags` | 逗号分隔的话题标签（有无 `#` 前缀均可） |
| `--cover` | 封面图片，支持本地文件路径或 http(s) URL |
| `--browser` | 指定投递的浏览器实例（`chrome`/`arc`/`edge`/`brave`/`chromium`/`zigzag`/`ego`） |
| `--spool-dir` | 自定义 spool 目录（默认 `~/.pubkit/spool`，环境变量 `PUBKIT_SPOOL_DIR` 优先级更高） |
| `--set` | **可重复传入**：配置单条辅助控件，例如 `--set schedule=2026-11-20T20:00:00+08:00`。键名须存在于目标平台控件表（用 `node cli.js controls --platform xhs` 查询）；同键重复传入时后者生效；按**首个** `=` 分隔键值，故值内部可包含 `=` |
| `--confirm-risky` | **可重复传入**：声明已确认 RISKY 控件（如定时发布或变更分发范围）的风险后果。此旗标**不会写入 payload**，也**无法替代**用户在插件预览卡上的手动勾选 |
| `--json` | 仅向 stdout 输出 JSON 数据（面向人类的提示信息除 stderr 外一律抑制） |

**遇到未知旗标一律报错退出（退出码 1）**，不再将其当成位置参数静默放行——过去 `publish out.html --schedual 20:00` 会照常完成投递，导致用户误以为定时已经生效。

退出码定义：`0` 代表执行成功；`1` 代表参数或输入错误（如平台未定义、浏览器 id 无法识别、控件 id 不存在、RISKY 控件缺少确认、传入未知旗标）；`2` 代表稿件处理失败（如正文读取失败、提取不到标题、写盘异常）。执行 `doctor` 时返回 `1` 说明存在待处理的环境检查项。

## 投递后会发生什么

```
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

**无宿主环境同样可用**：浏览器扩展通过 `plugin/page/bridge.js` 会在排版预览页右下角渲染「导入到…」浮层按钮，用户点击选择平台即可经由网页入口直接导入，全程无需启动 Agent 或配置 native messaging。

## 辅助控件（`--set`）

正文下方的附加选项（定时发布、评论权限、公开可见、合集、作者等）统一封装在**同一条信封**内，对应 spool v2 顶层 `controls` 映射，每项仅包含 `{kind, value}` 两个字段。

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
3. **RISKY 控件必须配套 `--confirm-risky`**。定时发布、选择群聊、`Schedule post` 等操作会使内容在未来自动发出或改变分发范围，未显式确认将直接退出并返回 1，同时逐字打印后果说明。**命令行确认仅是三道防线中的第一道**：真正注入前，插件还要求用户在预览卡上逐项手动勾选，这才是核心拦截机制——`--confirm-risky` 刻意不写入 payload，正是为了杜绝 Agent 越权代用户确认。

Phase 2a 阶段全表均为 `impl:false`，即**不自动填充任何辅助控件**。配置后会收到「已编目、未接入」的反馈（待真机证据完善后再开放接入，详见设计文档 §8.2 / §8.3）。若 spec 中已包含 `controls` 字段，`--set` 传入的值会覆盖其同 id 的 value（执行合并而非整表替换）。

## Agent 自由度（三层）

调用本 skill 时提供以下几层可配置维度；若均不指定，输出产物与默认行为逐字保持一致：

| 层 | 载体 | 适合 |
| --- | --- | --- |
| ① **稿件级** | `--platform` / `--browser` / `--spool-dir` | 这一篇发哪个平台、哪个浏览器、投到哪个 spool |
| ② **平台级** | `--title` / `--cover` / `--tags` | 这一篇的标题、封面、话题（按平台上限与形态处理） |
| ③ **字段级（raw）** | spec 里的 `html` / `images` / `cover` 原值 | 直接指定正文与图片清单（清单排版之外的兜底） |
| ④ **控件级** | `--set <控件id>=<值>` / `--confirm-risky <控件id>` | 发布页上正文下方那一排配置（定时发布 / 评论权限 / 公开可见…） |

使用准则：

- **① 决定投递路由**：`platform` 决定插件打开哪个发布页及遵循哪套字数与形态规则。遇未定义平台直接报错，**绝不静默降级为 wechat**，以免误投至错误平台而用户却以为指令已生效。
- **② 遵循平台限制**：标题超限仅作提示不擅自截断；话题按各平台格式要求（如 `#话题`）融入正文或参数。
- **③ 是逃生舱而非免检舱**：直接传入 `html` 时，内容仍需经过插件规则引擎与微信白名单校验（排版层合规由上游工具自检，如 MpDesign 的 `check`）。凡排版层可实现的交互效果（如 SVG 交互、图册、折叠段落）均由外部排版上游承担，本 skill 不重复建设。
- **④ 的键空间严格限定于平台控件表**，不可凭空臆测：传入未知 id 直接以退出码 1 退出并列出合法清单；涉及 RISKY 级别（会让内容在未来自动发出或改变分发范围）的配置必须附加 `--confirm-risky`。先执行 `node cli.js controls --platform <id>` 查表，远比盲猜键名反复试错高效。

各层自由度的完整契约与调用示例参见 [`references/agent-freedom.md`](references/agent-freedom.md)。至于排版层的自由度（theme / preset / style / raw）归属外部可选上游（MpDesign / `mp-wechat-layout`），不在本仓库范围内，此处不作展开。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| `取不到文章标题` | 显式传入 `--title`，或检查 HTML 内是否包含 `<h1>`/`<h2>` |
| `platform 只支持 wechat / xhs / x` | 核对平台 id 是否拼写有误（如 `douyin` 暂未接入） |
| `"xxx" 不是合法旗标` | 旗标名称拼写错误（退出码 1，报错将列出全部合法旗标）。位置参数切勿误加 `--` 前缀 |
| `控件 <id> 不在<平台>的支持清单里` | 键名有误或目标平台不支持该控件（例如 X 定时键名为 `x.schedule`）。先运行 `node cli.js controls --platform <id>` 核对清单 |
| `这篇稿件要设 N 项会让内容在未来自动发出…` | 缺少 RISKY 控件确认。按提示补充 `--confirm-risky <id>`；**补充后仍未完成最终确认**，填入前还须在插件预览卡手动勾选 |
| `控件键 "xxx.confirm" 不合法` | 确认行为不能作为控件值传递，应拆分为 `--set xxx=<值>` 与 `--confirm-risky xxx` 两步传入 |
| `kind 是 "—" / "menu"…不能进 payload` | 该控件值类型尚未定型（Phase 2a 仅支持 `toggle`/`select`/`datetime`），需等待真机验证补齐 |
| 稿件投出去没动静 | 运行 `node skill/pubkit/cli.js doctor`：若宿主未注册，执行 `bash agent/register.sh --extension-id <扩展 ID>` 并重启浏览器；也可改用网页一键导入入口 |
| 稿件一直躺在 spool | 目标浏览器未启动或宿主进程未拉起。用 `status` 确认队列状态，或改用 `--browser` 指定已打开的浏览器重投 |
| `no_token`（公众号） | 在同一浏览器中访问一次 `mp.weixin.qq.com`，确保地址栏出现 `token=` 参数 |
| 标题/正文超限 | 请自行精简文案——插件**不会**自动截断 |

协议字段、文件命名与原子写规范请参阅 [`docs/PUBKIT_PROTOCOL.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/PUBKIT_PROTOCOL.md)；手动验收步骤请参照 [`docs/USER_GUIDE.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/USER_GUIDE.md)。
