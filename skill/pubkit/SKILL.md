---
name: pubkit
description: 把排好的文章（公众号秀米级 SVG 交互排版 / 任意 HTML）组装成投递稿件，投进浏览器插件，由插件在微信公众号、小红书、X 三个平台的发布页里把标题、正文、图片、话题填好——发布由用户自己点。当用户要求「把这篇发到公众号/小红书/X」「投递这篇稿子」「看看 spool 里还有什么稿」「PubKit 能不能用」时使用。
---

# pubkit — 发布编排（排版 → 投递 → 插件 → 发布页）

本 skill 只做**投递编排**：把一份 HTML 变成 **spool v2 稿件**，原子写进 spool，
由浏览器插件捡走、在目标平台的发布页里填好内容。

**不排版、不发布。** 排版是外部可选上游（例如 MpDesign）的事；
发布永远是用户在平台页面上自己点。

**路径约定**：源码仓库里浏览器扩展在 `plugin/`；完整包（`PubKit-0.5.0-complete.zip`）
里同一份扩展在 `extension/`。下文提到 `plugin/...` 时，完整包请换成 `extension/...`。
Skill 单独下载（`pubkit-skill-0.5.0.zip`）时不含 `docs/`，文档链接指向公开仓库；
完整包内对应文件在包根 `docs/`。

## 与排版上游的分工

| 层 | 谁做 | 产物 |
| --- | --- | --- |
| 排版（可选，不在本仓库） | 外部上游（例如 MpDesign / `mp-wechat-layout`） | 一份自包含 HTML 文章页（正文被 `<!--pv-body-->` 圈住，`<head>` 带 `<meta name="pubkit-platform">` 声明目标平台） |
| **投递** | **本 skill（pubkit）** | spool v2 稿件 `<id>-<platform>.json` + `assets/<id>/<n>.<ext>` |
| 注入 | 浏览器插件（PubKit 扩展） | 发布页里填好的标题/正文/图片/话题 |

**产物页自带平台标记**：排版侧按规格的 `platform` 字段在 `<head>` 写
`<meta name="pubkit-platform" content="wechat|xhs|x">`（不写 = `wechat`）。
本 skill 的 `publish` 与预览页浮动按钮（`plugin/page/bridge.js`）都以它为
**缺省**平台来源，优先级一律是「`--platform` 旗标 > spec.platform > 这个 meta >
wechat」。所以给 AI 的指令里**不必每次重复平台**——规格写一次，产物页自己带着走；
但要临时改平台，旗标仍然压得住。meta 里写了不认识的平台会明确报错，不静默降级。

三条边界，别越界：

1. **不重复实现排版**。要 SVG 交互，交给外部排版上游（例如 MpDesign）；
   本 skill 只收一份自包含 HTML。
2. **不重复实现 spool 写入**。落盘用本 skill 的 `lib/shared/push.js` 的
   `buildPushPayload` / `writeFiles`（图片 dataURL 解码落盘、`.tmp → rename` 原子写）。
   `push` 只是这个共享实现的内部名字，**不是对外子命令**；对外入口是
   `publish` / `status` / `doctor`（`controls` 查控件表）。
3. **不承诺自动发布**。三个平台都是「只填不发」：插件把内容填进发布页就停。
   小红书与 X 连草稿都不碰；公众号「顺手点一次保存为草稿」（只点保存类按钮）
   **只发生在 Skill 预览页浮动按钮那个入口**（`plugin/page/bridge.js` 发
   `saveDraft:true`）——本 skill 的 `publish` 走 native messaging 草稿路由，
   popup 快速注入 / 拖稿同理，都是「填入正文即停」，**不自动存草稿**。

## 三平台能力矩阵

平台规则（上限、URL、正文模式）的**唯一事实源**是插件那份
`plugin/background/platform-adapters.js`（完整包为 `extension/background/platform-adapters.js`）；
本 skill 带一份**只读镜像**（`lib/platforms.js`），由 `tests/t_pubkit_skill.js` 跨文件锁死。

| | 微信公众号 `wechat` | 小红书 `xhs` | X `x` |
| --- | --- | --- | --- |
| 填入方式 | 新开一个带 token 的编辑器页，正文按 HTML 原文填 | 打开发布页，正文剥成纯文本填 | **用 X 官方 Web Intent 打开发布页**（`/intent/post?text=…&hashtags=…`），文字由 X 自己预填进发布框；插件只回读校验，**一个字都不写**（真机实测：程序化写入能写进 DOM，但 X 发布时用的是另一份内部状态） |
| 标题 | 独立标题框，**≤ 64 字** | 独立标题框，**≤ 20 字** | **没有标题字段**；给了 `--title` 会折进正文首行 |
| 正文 | HTML 原文（SVG 交互保留） | 纯文本，**≤ 1000 字** | 纯文本，**≤ 280 字** |
| 图片 | 不限 | **≤ 18 张** | **≤ 4 张** |
| 话题 | 不接 | 正文内 `#话题` | 进 intent URL 的 `hashtags` 参数（裸词、逗号分隔），由 X 展开成正文末尾的 `#话题`；正文里已写的 `#话题` 不重复传 |
| 发布谁点 | 你（插件只填；**只有 Skill 预览页浮动按钮那个入口**会顺手点一次「保存为草稿」，本 skill 的 `publish` 不会） | 你 | 你 |
| **辅助控件** | 0 项已接入（10 项已编目） | 0 项已接入（29 项已编目） | 0 项已接入（10 项已编目） |
| **要二次确认的** | 定时发表 | 定时发布、选择群聊 | Schedule post |

「辅助控件」= 发布页上正文下方那一排配置（定时发布 / 评论权限 / 公开可见 / 合集…）。
它们与标题/正文/图片/话题走**同一条信封**（spool v2 的顶层 `controls` 映射），
但 Phase 2a 的定位是**编目 + 闸门**：一个控件都不自动填（`impl:false` 全表），
请求它得到的是「已编目、未接入」的说明，不是一次点击。设计见
[`docs/CONTROLS_ENVELOPE.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/CONTROLS_ENVELOPE.md)。

这一行的数字由 `tests/t_pubkit_skill.js` **从控件表数出来**逐格比对，不手抄——
三份文档手工合计漂过的教训（7190 vs 实跑 7290）在 `tests/run-unit.js` 顶部记着。

超限**不静默截断**：本 skill 在终端提示一句，插件侧也只上报不截断——
用户必须自己知道「平台只收到了前 N 字」。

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
| `--platform` | `wechat` / `xhs` / `x`（别名也认：`mp`、`小红书`、`xiaohongshu`、`twitter`、`tweet`…）。缺省 `wechat` |
| `--title` | 显式标题；不给就从 HTML 第一个 `<h1>/<h2>` 取（X 例外：X 没有标题字段） |
| `--tags` | 话题标签，逗号分隔（带不带 `#` 都行） |
| `--cover` | 封面：本地路径或 http(s) URL |
| `--browser` | 定向到某个浏览器（`chrome`/`arc`/`edge`/`brave`/`chromium`/`zigzag`/`ego`） |
| `--spool-dir` | spool 目录（默认 `~/.pubkit/spool`，`PUBKIT_SPOOL_DIR` 优先） |
| `--set` | **可重复**：设一个辅助控件，`--set schedule=2026-11-20T20:00:00+08:00`。键必须是该平台控件表里的 id（`node cli.js controls --platform xhs` 查）；同键两次后者赢；按**第一个** `=` 切，所以值里可以含 `=` |
| `--confirm-risky` | **可重复**：确认一个 RISKY 控件（定时发布 / 改分发面）的后果。它**不写进 payload**，也**不能代替**插件预览卡上那次勾选 |
| `--json` | stdout 只出 JSON（人类提示走 stderr 之外不打印） |

**未知旗标一律拒绝（退出码 1）**，不再静默丢进位置参数——以前
`publish out.html --schedual 20:00` 会照常投出去，而用户以为定时设上了。

退出码：`0` 成功 · `1` 用法/文件错误（平台不认识、浏览器 id 不认识、控件 id 不认识、
RISKY 控件没确认、未知旗标）· `2` 稿件级错误（读不到正文、取不到标题、写盘失败）。
`doctor` 的 `1` 表示有待处理项。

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

回执（`~/.pubkit/receipts/<id>.json`）：

| state | 含义 |
| --- | --- |
| `acked` | 插件已受理并开了页（**不等于正文已注入**） |
| `injected` | 正文真的填进编辑器了 |
| `inject_failed` | 注入失败（`detail` 里有原因） |

`status` 命令同时看 spool（还剩几篇在等）与回执（最近几篇到哪一步了）。
spool 里那篇**带没带**辅助控件也在 `status` 里看；**填上没填上**要等回执带
`controls` 字段（宿主侧，Phase 2a 之后）。

**没装宿主也能投**：扩展的 `plugin/page/bridge.js` 会在排版预览页右下角挂一个
「导入到…」浮层，选平台点一下就走网页入口（不需要 Agent、不需要 native messaging）。

## 辅助控件（`--set`）

正文下方那一排配置（定时发布 / 评论权限 / 公开可见 / 合集 / 作者…）走**同一条信封**：
spool v2 的顶层 `controls` 映射，条目只有 `{kind, value}` 两个字段。

```bash
# 先问这个平台能配什么（id / kind / safety / impl / warn / evidence 全列出来）
node skill/pubkit/cli.js controls --platform xhs

# 再设
node skill/pubkit/cli.js publish out/article.html --platform xhs \
    --set comment_scope=仅粉丝可评论 \
    --set schedule=2026-11-20T20:00:00+08:00 --confirm-risky schedule
```

三条硬规则（违反任意一条都是**退出码 1**，不静默丢）：

1. **键必须是该平台控件表里的 id**。`schedule` 是小红书的，X 上叫 `x.schedule`——
   同名不同义的刻意加前缀，免得把 X 的定时设到小红书。错误信息会列出该平台全部合法键。
2. **值按控件 `kind` 校验**：`toggle` 只认 `true` / `false`（不认 `1`/`0`/`yes`/`no`）；
   `select` 要**选项文案**（不是 `option.value`）；`datetime` 要带时区偏移的 ISO-8601
   （`2026-11-20T20:00:00+08:00`，空格分隔与不带偏移的都不收）。
3. **RISKY 控件必须 `--confirm-risky`**。定时发布、选择群聊、`Schedule post`
   会让内容在未来自动发出 / 改分发面，没确认就退 1，消息逐字列出后果。
   **这只是三道门里的第一道**：填入前插件还要你在预览卡上逐项勾选，
   那一道才是承重墙——`--confirm-risky` 不写进 payload，就是为了让 Agent 没法替你确认。

Phase 2a 全表 `impl:false`：**一个控件都不自动填**。设了会得到「已编目、未接入」的
说明（真机证据齐了才接，设计 §8.2 / §8.3）。spec 里也可以给 `controls`，
`--set` 覆盖 spec 的同 id value（合并，不是整体替换）。

## Agent 自由度（三层）

调本 skill 时有三层可调空间，**不传任何一层时产物与默认逐字相同**：

| 层 | 载体 | 适合 |
| --- | --- | --- |
| ① **稿件级** | `--platform` / `--browser` / `--spool-dir` | 这一篇发哪个平台、哪个浏览器、投到哪个 spool |
| ② **平台级** | `--title` / `--cover` / `--tags` | 这一篇的标题、封面、话题（按平台上限与形态处理） |
| ③ **字段级（raw）** | spec 里的 `html` / `images` / `cover` 原值 | 直接指定正文与图片清单（清单排版之外的兜底） |
| ④ **控件级** | `--set <控件id>=<值>` / `--confirm-risky <控件id>` | 发布页上正文下方那一排配置（定时发布 / 评论权限 / 公开可见…） |

规则：

- **① 决定路由**：`platform` 决定插件开哪个发布页、按哪套上限组装正文。
  平台不认识就报错，**不静默降级成 wechat**——降级会把稿件投到错误的平台，
  而用户以为他指定过了。
- **② 受平台约束**：标题超出上限只提示不截断；话题按平台形态进正文（`#话题`）。
- **③ 是逃生舱，不是免检舱**：`html` 里塞了什么由插件的规则引擎与微信白名单检查负责
  （排版层合规由外部上游自查，例如 MpDesign 的 `check`）。
  排版能做的（SVG 交互、图册、折叠段落）一律交给外部排版上游，
  本 skill 不重复实现。
- **④ 的键空间是平台的控件表**，不是 Agent 的想象力：未知 id = 退出码 1 并列合法键；
  RISKY 级（会让内容在未来自动发出 / 改分发面）必须另给 `--confirm-risky`。
  先 `node cli.js controls --platform <id>` 问一遍，比猜键名再撞错便宜。

三层的详细契约与例子见 [`references/agent-freedom.md`](references/agent-freedom.md)。
排版层的自由度（theme / preset / style / raw）属于外部可选上游（MpDesign /
`mp-wechat-layout`），不在本仓库，本文不展开。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| `取不到文章标题` | 传 `--title`，或确认 HTML 里有 `<h1>`/`<h2>` |
| `platform 只支持 wechat / xhs / x` | 平台 id 写错了（`douyin` 之类还没接入） |
| `"xxx" 不是合法旗标` | 旗标拼错了（退出码 1，消息里列了全部合法旗标）。位置参数不要加 `--` 前缀 |
| `控件 <id> 不在<平台>的支持清单里` | 键写错了，或这个平台没这个控件（X 的定时叫 `x.schedule`）。先 `node cli.js controls --platform <id>` 看清单 |
| `这篇稿件要设 N 项会让内容在未来自动发出…` | RISKY 控件没确认。按消息里给的 `--confirm-risky <id>` 补上；**补了也不算确认完成**，填入前插件还要你在预览卡上勾选 |
| `控件键 "xxx.confirm" 不合法` | 确认不是控件的值，是另一个动作：`--set xxx=<值>` + `--confirm-risky xxx` 分两步写 |
| `kind 是 "—" / "menu"…不能进 payload` | 那个控件的值类型还没定（Phase 2a 只收 `toggle`/`select`/`datetime`）。等真机证据 |
| 稿件投出去没动静 | `node skill/pubkit/cli.js doctor`：宿主没注册就跑 `bash agent/register.sh --extension-id <扩展 ID>`，然后重启浏览器；也可以直接用网页一键入口 |
| 稿件一直躺在 spool | 目标浏览器没开 / 宿主没起来。`status` 看它还在不在，`--browser` 重新定向一篇 |
| `no_token`（公众号） | 同一个浏览器里打开一次 `mp.weixin.qq.com`，让地址栏出现 `token=` |
| 标题/正文超限 | 自己精简——插件**不会**替你截断 |

协议细节（字段、文件名、原子写约定）见
[`docs/PUBKIT_PROTOCOL.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/PUBKIT_PROTOCOL.md)；
手动验收清单见
[`docs/USER_GUIDE.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/USER_GUIDE.md)。
