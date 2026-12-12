# Agent 自由度 —— 四层可调空间（pubkit 侧）

> 本文面向调用 **pubkit** skill 的 Agent，界定**可调整范围、调整上限与禁止越界的红线**。
> 排版层的自由度（theme / preset / style / raw）归属外部可选上游（MpDesign /
> `mp-wechat-layout`），不包含在本仓库内；以下内容仅覆盖**投递层**。
>
> **路径约定**：源码仓库中的浏览器扩展位于 `plugin/`，而在完整包（`PubKit-0.5.0-complete.zip`）中对应目录为 `extension/`。下文涉及 `plugin/...` 时，使用完整包请替换为 `extension/...`。
> 单独下载的 Skill 包（`pubkit-skill-0.5.0.zip`）未打包 `docs/`，相关文档链接指向公开仓库；若使用完整包，可在包根目录 `docs/` 下找到对应文件。

投递配置按粒度由粗到细划分为四个层级：

| 层级 | 作用范围 | 控制载体 | 适用场景 |
| --- | --- | --- | --- |
| ① **稿件级** | 整篇稿件 | `--platform` / `--browser` / `--spool-dir` | 指定目标平台、目标浏览器与投递的 spool 目录 |
| ② **平台级** | 整篇元数据 | `--title` / `--cover` / `--tags` | 覆盖单篇的标题、封面图与话题标签 |
| ③ **字段级（raw）** | 单个数据字段 | spec 里的 `html` / `images` / `cover` 原值 | 脱离清单排版直接传入正文与图片列表的兜底方案 |
| ④ **控件级** | 发布页单项设置 | `--set <控件id>=<值>` / `--confirm-risky <控件id>` | 配置正文底部的发布选项（定时发布、评论权限、公开可见、合集等） |

**四层均不传参时，输出产物必须与默认结果逐字节一致**——这是不可违背的硬性约束，而非软性承诺。

---

## ① 稿件级：路由

| 参数 | 允许取值 | 缺省行为 |
| --- | --- | --- |
| `--platform` | `wechat` / `xhs` / `x`（支持下述别名） | 默认为 `wechat` |
| `--browser` | `chrome` / `arc` / `edge` / `brave` / `chromium` / `zigzag` / `ego` | 不限浏览器（生成的 payload 中**不含** `targetBrowser` 键） |
| `--spool-dir` | 任意合法目录路径 | 优先读取 `PUBKIT_SPOOL_DIR`，未设置则回退至 `~/.pubkit/spool` |

### 别名

| 输入写法 | 归一化结果 |
| --- | --- |
| `wechat` / `mp` | `wechat` |
| `xhs` / `xiaohongshu` / `rednote` / `小红书` | `xhs` |
| `x` / `twitter` / `tweet` / `x.com` | `x` |

解析前会先转成小写并剔除首尾空白，因此 `X` 与 `XHS` 等大写写法均可识别。

### 硬约束

- **遇到未知平台直接报错，严禁降级**。例如传入 `--platform douyin` 必须立即失败（退出码 1），绝不能静默回退为 `wechat`，以免在用户自以为指定了平台的情况下错投到其他渠道。
- **遇到未知浏览器 id 同样报错**（退出码 1），防止拼写错误的 slug 导致稿件无浏览器可投。
- `--platform` **未跟取值**（紧邻下一个 `--` 旗标）也必须直接报错，不能偷偷沿用默认值。

---

## ② 平台级：标题 / 封面 / 话题

| 参数 | 处理规则 |
| --- | --- |
| `--title` | 显式传入的标题。缺省时按 HTML 文档顺序提取首个 `<h1>/<h2>`（并非「先找 h1 再找 h2」）；若仍无标题则直接报错（退出码 2），拒绝投递无标题稿件 |
| `--cover` | 支持本地路径（会转为绝对路径）或 http(s) URL。未传则置为 `null`，由插件规则引擎自动推导（依次取正文首图 → `images[0]`） |
| `--tags` | 以逗号分隔。输入时可带也可不带 `#`，落盘时统一**去掉** `#`（与插件侧 `extractTags` 的输入格式一致，插件会在正文中还原为 `#话题`）；自动去重并保留原有顺序 |

### X 的标题例外

X 平台**不设独立的标题输入框**（平台表中 `titleLimit = 0`）：

- 未传 `--title` 时，`payload.title` 为空串，插件直接保留正文首行原始内容；
- 显式传入 `--title` 时，插件将其拼入正文**第一行**（`title + "\n\n" + 正文`），确保 X 上既能呈现标题，又不会与正文首句撞车。

通过 HTML 自动推导的标题**不会**拼入正文首行：因为推导结果本身就是正文第一句，再拼一次只会导致首段原地重复。

### 上限：只提示，不截断

| 平台 | 标题上限 | 正文上限 | 图片上限 |
| --- | --- | --- | --- |
| 微信公众号 | 64 字 | 无 | 无 |
| 小红书 | 20 字 | 1000 字 | 18 张 |
| X | 无标题字段 | 280 字 | 4 张 |

超出上述阈值时：

- 本 skill 会在终端输出提示「注意：…（未自动截断，请手动精简）」；
- 插件端的 `composeText` 同样**只上报不截断**（返回 `overLimit` 与实际计数）。

两端保持一致的原因在于：若在后台静默裁剪文本，用户会误以为全文已完整导入，实则平台只收到前 N 字——这种「看似成功实则丢字」的隐患最难排查。

---

## ③ 字段级（raw）：直接给字段

通过 `--spec` 传入 JSON，可直接指定底层字段的值：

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

| 字段 | 含义与优先级 |
| --- | --- |
| `html` | 直接传入正文 HTML。一旦提供便直接使用，**不再**按 `<!--pv-body-->` 标记切分 |
| `file` | 指定正文的来源文件路径（与 `html` 互斥二选一） |
| `platform` / `title` / `cover` / `tags` / `images` | 语义与同名 CLI 旗标一致，冲突时**CLI 旗标优先** |
| `controls` | 辅助控件映射表，结构为 `{ 控件id: {kind, value} }`。命令行传入 `--set` 时仅覆盖同 id 的 `value`（采用**局部合并而非整体替换**，方便 Agent 在已有 spec 上微调单个控件） |

### 硬约束

- `html` 与 `file` 必须提供其一，两者皆空则报错退出。
- `images` 中的 `{url}` 仅识别 http(s) 协议，其余路径均视为本地文件并解析为绝对路径。
- **`controls` 的键必须存在于目标平台的控件表中**，否则以退出码 1 中止（与 `--set` 共用同一套预检逻辑）。合法键名请先通过 `node cli.js controls --platform <id>` 查询，切勿臆测——部分同名但语义不同的控件已加前缀区分（如小红书的 `schedule` 与 X 的 `x.schedule`）。
- **`controls` 每条记录仅允许包含 `kind` 和 `value` 两个字段**。`safety` 以平台表定义为准，`confirm` 则对应预览卡片上的人工勾选动作，二者均不得写入 payload（见 `docs/CONTROLS_ENVELOPE.md` §2.2 / §4.2）；多出任何字段均报退出码 1。
- **`raw` 模式下仍需过检**：正文内容依旧受插件规则引擎与微信白名单校验约束；诸如 SVG 交互、图册、折叠段落等排版能力应交由外部排版上游处理，本 skill 不再重复实现。

---

## ④ 控件级：发布页上那一排配置

`--set` 与 `--confirm-risky` 属于**相互独立的两条路径**，严禁混为一谈：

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

| 参数 | 校验与解析规则 |
| --- | --- |
| `--set` | **允许重复传参**。同一键出现多次时以最后一次为准；切分时仅认**首个** `=`（因此值本身可包含 `=`）。入参按字符串读取，再根据控件的 `kind` 做类型收窄 |
| `--confirm-risky` | **允许重复传参**，参数值为控件 id，仅对标注为 `safety:'RISKY'` 的控件生效 |

### 值怎么收窄

| `kind` | 合法输入 | 拒绝输入 |
| --- | --- | --- |
| `toggle` | `true` / `false`（忽略大小写） | `1` / `0` / `yes` / `no`——写入 payload 的必须是标准布尔值 |
| `select` | **选项文案**（发布页界面上展示给用户的文字） | `option.value`（平台内部编码）以及空串 |
| `datetime` | 附带时区偏移的 ISO-8601 字符串，如 `2026-11-20T20:00:00+08:00` | 空格分隔的 `2026-11-20 20:00` 或缺少偏移的 `2026-11-20T20:00:00` |
| `text` / `number` / `menu` / `—` | **Phase 2a 阶段均禁止写入 payload**（触发退出码 1） | — |

之所以拒绝不带时区偏移的 `datetime`，是因为定时发布直接关系到「内容何时自动对外发出」，一旦按不明本地时区推测，就可能导致实际发布时间错位数小时。

### 硬约束

- **传入未知 id 直接报错（退出码 1）**，错误提示会附上目标平台支持的所有合法键名。
- **禁止使用 `<id>.confirm` 作为键名**。风险确认必须作为**独立动作**存在：倘若开放 `--set schedule.confirm=true`，Agent 便可能在设值的同时顺带完成确认，使「阅读后果」这道防线形同虚设（见 `docs/CONTROLS_ENVELOPE.md` §5.1）。
- **使用 RISKY 控件但未附带 `--confirm-risky` 时返回退出码 1**，提示中会逐字列出控件 id、风险说明（源自平台表的 `warn`）及补全命令。需注意**这仅仅是三道防线中的第一道**：真正注入前，浏览器插件还要求用户在预览卡上逐条勾选确认，那才是最终的硬闸门——`--confirm-risky` 不会写入 payload，Agent 也无权代替用户拍板。
- **对非 RISKY 控件传 `--confirm-risky` 仅发出警告而不阻断执行**。该旗标的作用仅在于「重申一次潜在后果」，并非授权凭证；若在不承重的门上强加硬失败，反而会让 CLI 闸门背负本不属于它的裁决权。
- **Phase 2a 中所有控件均为 `impl:false`**：允许设值，但仅提示「已编目、未接入」，并不会触发自动填写。这是按阶段规划的设计边界，而非程序故障（见 `docs/CONTROLS_ENVELOPE.md` §8.2）。

---

## 一条链，四层各管一段

```
排版层（外部可选上游，例如 MpDesign）→ 投递层（pubkit）→ 注入层（浏览器插件）
  theme/preset/style/raw      platform/title/tags      只填不发，发布由用户点
                             --set/--confirm-risky
```

各环节职责边界清晰，禁止越权代办：

| 目标诉求 | 负责环节 |
| --- | --- |
| 为文章添加交互式排版效果 | 外部排版上游（例如 MpDesign 的排版 spec） |
| 切换目标平台 / 指定浏览器 / 查询 spool | **本 skill** |
| 设置发布页底部控件（定时 / 评论权限 / 公开可见） | **本 skill**（通过 `--set`，涉及 RISKY 控件须另配 `--confirm-risky`） |
| 点击「发布」 | **用户本人**（插件只填不发，不代点） |

---

## 错误码速查

| 触发情形 | 退出码 | 报错提示内容 |
| --- | --- | --- |
| 无法识别的平台名 | 1 | `platform 只支持 wechat / xhs / x（收到 "douyin"）` |
| 无法识别的浏览器 id | 1 | `只支持这些浏览器 id：…` |
| 旗标后未提供参数值 | 1 | `--platform 缺少取值。…` |
| **传入了未定义旗标** | 1 | `"--schedual" 不是合法旗标（publish）。合法旗标：…` |
| **旗标不适用于当前子命令** | 1 | `"--spool-dir" 对 controls 没有意义（controls 的合法旗标：…）` |
| **`--set` 参数缺少 `=`** | 1 | `--set 需要 key=value 形式（控件 id=值），收到 "comment_scope"` |
| **控件 id 超出平台支持列表** | 1 | `控件 location 不在小红书的支持清单里（当前支持：…）` |
| **误把 `<id>.confirm` 当作控件键** | 1 | `控件键 "schedule.confirm" 不合法：确认不是控件的值，是另一个动作…` |
| **值格式与控件 kind 不匹配** | 1 | `控件 schedule 是 datetime，值必须是带时区偏移的 ISO-8601…` / `控件 original 是 toggle，--set 的值只认 true / false…` |
| **控件 kind 暂不支持写入 payload** | 1 | `控件 cover 的 kind 是 "—"，Phase 2a 不能进 payload…` |
| **RISKY 控件缺少风险确认** | 1 | `这篇稿件要设 N 项会让内容在未来自动发出 / 改分发面的控件，得先确认后果：…` |
| 正文文件读取失败 | 2 | `读不到正文文件 …` |
| 无法解析出文章标题 | 2 | `取不到文章标题：正文里没有 <h1> 或 <h2>，也没有显式指定标题（--title）` |
| spec 中既缺 html 也缺 file | 2 | `规格文件里既没有 html 也没有 file` |
| 写入 spool 失败 | 2 | `写 spool 失败：…` |

上述报错**均直接透传且不输出 stack**——既然调用者是 Agent，堆栈只会成为干扰噪声。
所有硬错误会在单次运行中一并收集并列出后退出，方便调用方一次改全，避免「修掉一个才撞见下一个」的循环试错。

---

## 相关文档

- 排版层自由度 → 归属外部可选上游（MpDesign / `mp-wechat-layout`），本仓库不维护
- 投递协议（字段 / 文件名 / 原子写） → [`docs/PUBKIT_PROTOCOL.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/PUBKIT_PROTOCOL.md)
- 平台契约（唯一事实源） → `plugin/background/platform-adapters.js`（使用完整包时见 `extension/background/platform-adapters.js`）
- 手动验收清单 → [`docs/USER_GUIDE.md`](https://github.com/du-yuxuan/pubkit/blob/main/docs/USER_GUIDE.md)
