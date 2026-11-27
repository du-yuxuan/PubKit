# Agent 自由度 —— 四层可调空间（pubkit 侧）

> 面向调 **pubkit** skill 的 Agent：**什么能改、改到什么程度、哪些绝对不能碰**。
> 排版层的自由度（theme / preset / style / raw）属于外部可选上游（MpDesign /
> `mp-wechat-layout`），不在本仓库；本文只讲**投递层**。
>
> **路径约定**：源码仓库里浏览器扩展在 `plugin/`；完整包（`PubKit-0.5.0-complete.zip`）
> 里同一份扩展在 `extension/`。本文提到 `plugin/...` 时，完整包请换成 `extension/...`。
> Skill 单独下载（`pubkit-skill-0.5.0.zip`）时不含 `docs/`，文档链接指向公开仓库；
> 完整包内对应文件在包根 `docs/`。

投递这件事有四层自由度，从粗到细：

| 层 | 作用域 | 载体 | 适合 |
| --- | --- | --- | --- |
| ① **稿件级** | 整篇 | `--platform` / `--browser` / `--spool-dir` | 这一篇发哪个平台、哪个浏览器、投到哪个 spool |
| ② **平台级** | 整篇的元数据 | `--title` / `--cover` / `--tags` | 这一篇的标题、封面、话题 |
| ③ **字段级（raw）** | 单个字段 | spec 里的 `html` / `images` / `cover` 原值 | 直接指定正文与图片清单（清单排版之外的兜底） |
| ④ **控件级** | 发布页上的一个配置项 | `--set <控件id>=<值>` / `--confirm-risky <控件id>` | 正文下方那一排：定时发布 / 评论权限 / 公开可见 / 合集… |

**不传任何一层时，产物与默认逐字节相同**——这是硬约束，不是承诺。

---

## ① 稿件级：路由

| 参数 | 取值 | 不传时 |
| --- | --- | --- |
| `--platform` | `wechat` / `xhs` / `x`（别名见下） | `wechat` |
| `--browser` | `chrome` / `arc` / `edge` / `brave` / `chromium` / `zigzag` / `ego` | 任意浏览器（payload 里**不出现** `targetBrowser` 键） |
| `--spool-dir` | 任意目录 | `PUBKIT_SPOOL_DIR`，再退到 `~/.pubkit/spool` |

### 别名

| 写法 | 归一到 |
| --- | --- |
| `wechat` / `mp` | `wechat` |
| `xhs` / `xiaohongshu` / `rednote` / `小红书` | `xhs` |
| `x` / `twitter` / `tweet` / `x.com` | `x` |

匹配统一小写并去空白（`X` / `XHS` 都认）。

### 硬约束

- **平台不认识就报错，不降级**。`--platform douyin` 直接失败（退出码 1），
  绝不悄悄变成 `wechat`——降级会把稿件投到错误的平台，而用户以为他指定过了。
- **浏览器 id 不认识也报错**（退出码 1）：错拼的 slug 会让稿件投给 nobody。
- `--platform` **缺值**（后面紧跟另一个 `--` 旗标）同样报错，不默默用默认值。

---

## ② 平台级：标题 / 封面 / 话题

| 参数 | 规则 |
| --- | --- |
| `--title` | 显式标题。不传则从 HTML 第一个 `<h1>/<h2>` 取（文档序，不是「先 h1 再 h2」）。取不到就报错（退出码 2）——不投一篇没标题的稿 |
| `--cover` | 本地路径（解析成绝对路径）或 http(s) URL。不传 = `null`，交给插件规则引擎推导（正文首图 → `images[0]`） |
| `--tags` | 逗号分隔。带不带 `#` 都行，落盘一律**不带** `#`（插件侧 `extractTags` 也是这个形状，它会在正文里补成 `#话题`）。去重、保持出现序 |

### X 的标题例外

X **没有独立标题字段**（平台表 `titleLimit = 0`）：

- 不传 `--title` 时 `payload.title` 是空串，插件把正文首行留给正文本身；
- 传了 `--title` 时，插件把它折进正文**首行**（`title + "\n\n" + 正文`）——
  这样 X 上仍然有一句「标题」，而不会与正文首句重复。

推导出来的标题**不**折进去：推导标题就是正文首句，折进去等于把第一段在原位重复一遍。

### 上限：只提示，不截断

| 平台 | 标题 | 正文 | 图片 |
| --- | --- | --- | --- |
| 微信公众号 | 64 字 | 无 | 无 |
| 小红书 | 20 字 | 1000 字 | 18 张 |
| X | 无标题字段 | 280 字 | 4 张 |

超限时：

- 本 skill 在终端打印一条「注意：…（未自动截断，请手动精简）」；
- 插件侧 `composeText` 同样**只上报不截断**（`overLimit` + 计数）。

两边口径一致的理由：静默截断会让用户以为全文发出去了、平台只收到前 N 字——
这类「看起来成功」的失败最难发现。

---

## ③ 字段级（raw）：直接给字段

`--spec` 的 JSON 可以直接给字段值：

```json
{
  "platform": "xhs",
  "title": "效率工具清单",
  "html": "<section data-block=\"1\"><p>正文</p></section>",
  "cover": "cover.png",
  "images": [{ "url": "https://example.com/a.png" }],
  "tags": ["效率", "工具"]
}
```

| 字段 | 语义 |
| --- | --- |
| `html` | 正文 HTML。给了就用它（**不再**按 `<!--pv-body-->` 切） |
| `file` | 正文来自某个文件（与 `html` 二选一） |
| `platform` / `title` / `cover` / `tags` / `images` | 与同名旗标同义，**旗标优先** |
| `controls` | 辅助控件映射 `{ 控件id: {kind, value} }`。`--set` 覆盖同 id 的 `value`（**合并，不是整体替换**——Agent 常常只想在 spec 基础上改一个） |

### 硬约束

- `html` 与 `file` 至少给一个，否则报错。
- `images` 里的 `{url}` 只认 http(s)；其余按本地路径处理（解析成绝对路径）。
- **`controls` 的键必须是该平台控件表里的 id**，否则退出码 1（与 `--set` 同一条预检）。
  键空间先问 `node cli.js controls --platform <id>`，别猜——同名不同义的加了前缀
  （小红书的 `schedule` vs X 的 `x.schedule`）。
- **`controls` 的条目只有 `kind` + `value` 两个字段**。`safety` 以平台表为权威、
  `confirm` 是预览卡上的显式勾选，两者都不进 payload（`docs/CONTROLS_ENVELOPE.md`
  §2.2 / §4.2）。多一个字段就是退出码 1。
- **`raw` 不是免检舱**：正文里塞了什么，由插件规则引擎与微信白名单检查负责；
  排版能做的（SVG 交互、图册、折叠段落）交给外部排版上游，
  本 skill 不重复实现。

---

## ④ 控件级：发布页上那一排配置

`--set` 与 `--confirm-risky` 是**两条独立的路**，别把它们合成一条：

```bash
# 第一步：问这个平台能配什么（id / kind / safety / impl / warn / evidence）
node skill/pubkit/cli.js controls --platform xhs

# 第二步：设值
node skill/pubkit/cli.js publish out/article.html --platform xhs \
    --set schedule=2026-11-20T20:00:00+08:00 \
    --set comment_scope=仅粉丝可评论

# 第三步：确认 RISKY 控件的后果（另一次动作，不是值的一部分）
node skill/pubkit/cli.js publish out/article.html --platform xhs \
    --set schedule=2026-11-20T20:00:00+08:00 --confirm-risky schedule
```

| 参数 | 规则 |
| --- | --- |
| `--set` | **可重复**。同键两次后者赢；按**第一个** `=` 切（值里可以含 `=`）。值一律是字符串，按控件的 `kind` 收窄 |
| `--confirm-risky` | **可重复**，取一个控件 id。只对 `safety:'RISKY'` 的控件有意义 |

### 值怎么收窄

| `kind` | 认什么 | 不认什么 |
| --- | --- | --- |
| `toggle` | `true` / `false`（大小写不敏感） | `1` / `0` / `yes` / `no`——payload 里必须是真布尔 |
| `select` | **选项文案**（用户在页面上看到的那个字符串） | `option.value`（平台内部 id）；空串 |
| `datetime` | 带时区偏移的 ISO-8601：`2026-11-20T20:00:00+08:00` | 空格分隔的 `2026-11-20 20:00`；不带偏移的 `2026-11-20T20:00:00` |
| `text` / `number` / `menu` / `—` | **Phase 2a 一律不进 payload**（退出码 1） | — |

`datetime` 为什么不收不带偏移的：定时发布的后果是「内容在未来自动发出」，
按某个本地时区猜等于把发布时刻挪几个小时。

### 硬约束

- **未知 id = 退出码 1**，消息列出该平台全部合法键。
- **`<id>.confirm` 是非法键**。确认必须是**另一个动作**：允许 `--set schedule.confirm=true`
  的话，Agent 就有可能在设值的同时顺手确认，那道「读过后果」的门就没了
  （`docs/CONTROLS_ENVELOPE.md` §5.1）。
- **RISKY 控件没给 `--confirm-risky` = 退出码 1**，消息逐字列出控件 id、后果（取自
  平台表的 `warn`）和该加什么。**这只是三道门里的第一道**：填入前插件还要你在预览卡上
  逐项勾选，那一道才是承重墙——`--confirm-risky` 不写进 payload，Agent 没法替你确认。
- **`--confirm-risky` 给非 RISKY 的 id：警告，不报错。** 它全部的工作是「把后果读一遍」，
  不是授权动作；给一道不承重的闸加硬失败，会让 CLI 闸承担它不该有的权威。
- **Phase 2a 全表 `impl:false`**：设了会得到「已编目、未接入」的说明，控件不会被自动填。
  这不是失败，是设计（`docs/CONTROLS_ENVELOPE.md` §8.2）。

---

## 一条链，四层各管一段

```
排版层（外部可选上游，例如 MpDesign）→ 投递层（pubkit）→ 注入层（浏览器插件）
  theme/preset/style/raw      platform/title/tags      只填不发，发布由用户点
                             --set/--confirm-risky
```

四层的边界不许互相越界：

| 想做的事 | 该找谁 |
| --- | --- |
| 给文章加交互效果 | 外部排版上游（例如 MpDesign 的排版 spec） |
| 换目标平台 / 定向浏览器 / 查 spool | **本 skill** |
| 配发布页上那一排控件（定时 / 评论权限 / 公开可见） | **本 skill**（`--set`，RISKY 的另给 `--confirm-risky`） |
| 点「发布」 | **用户自己**（插件不代点） |

---

## 错误码速查

| 情形 | 退出码 | 消息里有什么 |
| --- | --- | --- |
| 平台不认识 | 1 | `platform 只支持 wechat / xhs / x（收到 "douyin"）` |
| 浏览器 id 不认识 | 1 | `只支持这些浏览器 id：…` |
| 旗标缺值 | 1 | `--platform 缺少取值。…` |
| **未知旗标** | 1 | `"--schedual" 不是合法旗标（publish）。合法旗标：…` |
| **旗标对当前命令没意义** | 1 | `"--spool-dir" 对 controls 没有意义（controls 的合法旗标：…）` |
| **`--set` 缺 `=`** | 1 | `--set 需要 key=value 形式（控件 id=值），收到 "comment_scope"` |
| **控件 id 不在平台支持清单里** | 1 | `控件 location 不在小红书的支持清单里（当前支持：…）` |
| **`<id>.confirm` 当键用** | 1 | `控件键 "schedule.confirm" 不合法：确认不是控件的值，是另一个动作…` |
| **kind 与值形状不符** | 1 | `控件 schedule 是 datetime，值必须是带时区偏移的 ISO-8601…` / `控件 original 是 toggle，--set 的值只认 true / false…` |
| **kind 进不了 payload** | 1 | `控件 cover 的 kind 是 "—"，Phase 2a 不能进 payload…` |
| **RISKY 控件没确认** | 1 | `这篇稿件要设 N 项会让内容在未来自动发出 / 改分发面的控件，得先确认后果：…` |
| 正文读不到 | 2 | `读不到正文文件 …` |
| 取不到标题 | 2 | `取不到文章标题：正文里没有 <h1> 或 <h2>，也没有显式指定标题（--title）` |
| spec 既没有 html 也没有 file | 2 | `规格文件里既没有 html 也没有 file` |
| 写盘失败 | 2 | `写 spool 失败：…` |

这些错误**不会被吞掉**，也不打 stack——调用方是 Agent，stack 是噪声。
硬错误一次全列出来再退（改一轮就能全对），不是修一个再撞下一个。

---

## 相关文档

- 排版层自由度 → 外部可选上游（MpDesign / `mp-wechat-layout`），不在本仓库
- 投递协议（字段 / 文件名 / 原子写） → [`docs/PUBKIT_PROTOCOL.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/PUBKIT_PROTOCOL.md)
- 平台契约（唯一事实源） → `plugin/background/platform-adapters.js`（完整包为 `extension/background/platform-adapters.js`）
- 手动验收清单 → [`docs/USER_GUIDE.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/USER_GUIDE.md)
