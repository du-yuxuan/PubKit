# 微信公众号编辑器「正文下方配置控件」DOM 分析（PubKit 真机编目）

> **本文档描述公众号编辑器正文区域下方/周围的配置控件编目，以及哪些结论有真机依据、
> 哪些只是候选、哪些必须等真机。**
>
> - 调研时间：2026-11-15（本仓库第一次为「正文下方配置控件」做编目）
> - 工具：ego-browser（ego lite）+ 只读 DOM 探针（无任何 click / fill / dispatchEvent / setInputFiles）
> - 账号：**本轮没有账号数据**——见下方 ⚠️ 状态块
> - 真相源：`plugin/content/content.js`（编辑器守卫 / 注入 / 自动存草稿）、
>   `plugin/background/platform-adapters.js`（`WECHAT_EDITOR_URL_BASE` / `PLATFORM_TABLE`）
> - **真机核对工具**：`本机探针目录（原始输出未随仓库提供）/wechat-aux-probe.mjs`（已写好并做过合成 DOM 冒烟测试，**尚未在真机跑过**）
> - 本次原始工件：同目录 `wechat-aux-01.txt` ~ `wechat-aux-03.txt`（登录态排查）、`wechat-aux-smoke.txt`（冒烟测试）
>
> ## ⚠️ 本轮状态：真机数据为零，编辑器页**没有打开**
>
> 公众号后台的登录态已失效（ego 浏览器里只有 `wxuin` / `uuid` / `ua_id`，**没有
> `slave_sid` / `slave_user`**；`/cgi-bin/appmsg?…&type=10` 直接回「登录超时，请重新登录」）。
> 按红线（`docs/REAL_DOM_PROBE.md` §五）**没有尝试登录、没有输入任何凭据**，
> 所以**一个控件都没有在真机上看到**。
>
> 本文因此分两半：
> - §三 = **有真机依据的旧事实**（2026-08 / 2026-10 几轮真机调研留下的，与本次编目相关）
> - §四 = **候选编目**：每个控件都给了三层 DOM 候选 + 安全定性 + 回读判据 + 依赖，
>   但**全部标 `真机待验`**，不是结论。拿它当结论用会出错。
>
> 解封方法见 §七：用户在 ego 浏览器里登录一次，然后跑一条命令，
> 探针会把 §四 那张表逐格填成真机结论。

---

## 一、编辑器页契约（来自真相源，不是猜的）

`plugin/background/platform-adapters.js`：

| 字段 | 值 | 对编目的影响 |
|---|---|---|
| `WECHAT_EDITOR_URL_BASE` | `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10` | 开页基底。**`type` 必须是 10**：`type=77` 的新建文章页报「系统错误(200004)」、编辑器根本不渲染（`docs/DOM_ANALYSIS.md` §一，2026-10-25 实测） |
| 开页时的 token | `buildEditorUrl` 拼 `&token=…&lang=zh_CN`；拿不到就不开页（`no_token`） | 探针**不需要**token：不带 token 导航过去，已登录状态下微信会自己重定向到带 token 的 URL |
| `PLATFORM_TABLE.wechat.urlNeedsToken` | `true` | 只有微信要 token |
| `PLATFORM_TABLE.wechat.titleLimit` | `64` | 标题是独立字段（与 X 相反） |
| `bodyMode` | `html` | 正文吃 HTML 原文 |
| `topicMode` | `null` | **平台不接话题标签参数**——正文下方的「话题标签」控件若要填，是本次编目要新开的战场 |

SPA 与就绪时机（`docs/DOM_ANALYSIS.md` §九点六，2026-10 真机）：公众号后台是 **SPA**，
站内进入编辑器不重载页面；正文区约在 `load` 前 **7.7s** 才出现。探针因此用
`waitForSelector` 等编辑器出现（上限 30s），**不**用固定 sleep 判定。

---

## 二、编辑器页的「区块地图」（2026-08 / 2026-10 真机，**非本轮**）

这些是早前几轮真机调研留下的结构记录，本轮**没有复核**。列在这里是因为：
① 它们是 §四 候选层的上下文；② 两轮记录已经互相不一致，本身就需要重跑。

| 区块 | 选择器 | 备注 |
|---|---|---|
| 标题区 | `textarea#title`（2026-08 记的是 textarea；2026-10 真机是 `.title-editor__input .ProseMirror`） | **两轮记录不一致**——这正是必须重跑编目的原因之一 |
| 作者 | `input.js_author` | 选填 |
| 正文区 | `.rich_media_content .ProseMirror` | 全页 `.ProseMirror` 有 **2 个**（标题 + 正文），靠祖先链区分 |
| 工具条（我们的挂载点） | `.media_extra_inner`；原生按钮在 `.media_header_wrap › .media_list_box › 3 个同名 ul.tpl_list` | 旧类名 `.editor-toolbarbox-placeholder` 已退化成 `position:fixed` 空 div |
| 底部操作条 | `.page_action` / `.appmsg_edit_action` / `#js_action_box` / `.edui_editor_bottom` / `.tool_area` / `.appmsg-edit-action` | 六个容器候选，**真机只知道「三个 pageAction 按钮在同一个容器里」，不知道具体是哪个类名** |

> **两条会反复咬人的歧义**（`docs/DOM_ANALYSIS.md` §三末尾）：
> ① `.appmsg_edit_item` **标题区与正文区共用**，靠内部是否含 `.rich_media_content` 区分；
> ② `.ProseMirror` **标题区与正文区都是**，靠祖先区分。
> 所以「正文下方那排控件」的选择器**不能只用类名**，必须加上下文判据——这也是 §四
> 每一条都给「语义层优先」的原因。

---

## 三、有真机依据的旧事实（与本次编目直接相关）

| 事实 | 出处 | 状态 |
|---|---|---|
| 底部操作条里并存「保存为草稿」「预览」「发表」三个按钮 | `plugin/content/content.js:5739-5749` 注释 + `docs/DOM_ANALYSIS.md` §三 | **真机已验证**（2026-10 / 2026-11） |
| 真实后台里还有**二合一按钮**「保存并群发」「预览并发表」，点错就是一次**不可撤销的群发** | 同上，`content.js:5714-5720` | **真机已验证** |
| 「保存为草稿」白名单 = `['保存为草稿','存草稿','保存']`（**精确等于**，不是包含） | `content.js:5734` | 代码事实 |
| 「保存为草稿」黑名单 = `['发表','群发','预览','发布','上线','提交','发送']`（**子串命中即淘汰**） | `content.js:5737` | 代码事实 |
| 点完「保存为草稿」**没有可靠的完成信号**（不弹 toast、不跳转、按钮不一定置灰） | `content.js:5718-5728` / `PUBKIT_PROTOCOL.md` §八·1 | **真机已验证** |
| 已发布文章页 `/s/xxx` 的正文容器**也叫 `.rich_media_content`**，但没有任何真实可编辑元素 | `docs/DOM_ANALYSIS.md` §九点六 | **真机已验证** |
| 摘要 / 封面 / 合集 / 原创 / 赞赏 / 留言 / 原文链接 / 话题标签 / 发布形式 **都没有任何真机记录** | 全仓库 grep：`docs/DOM_ANALYSIS.md` §七 明写「未调研」；`WECHAT_LIMITS.md` 只讲排版边界 | **真机待验**（本文 §四 的全部内容） |

---

## 四、正文下方配置控件编目（候选，**全部真机待验**）

> **读这张表之前先记住**：右三列（类型 / 回读判据 / 依赖）是从公开后台常识 + 第三方实现
> 推断的，**没有一条经过真机核对**。`安全定性` 列是**规则**（见 §五），规则本身可靠，
> 但它作用在未验的控件名上。`wechat-aux-probe.mjs` 会把每一格换成真机读数。

### 4.1 编目表

| # | 控件名（页面原文） | DOM 特征：三层候选 | 类型 | 安全定性 | 回读判据 | 依赖/前置 |
|---|---|---|---|---|---|---|
| 1 | 摘要 | **L1 语义**：`[name="digest"]` / `[placeholder*="摘要"]` / `aria-label` 含「摘要」；**L2 结构**：`.appmsg_desc` 容器内 `textarea` / 附近文案「摘要」；**L3 类名**：`#digest` / `textarea.digest` / `.js_digest` | 输入框（多行） | `CONFIG` | `el.value` 长度 + 计数提示文字（摘要上限常为 120 字，具体值未验） | 不依赖正文（微信可自动从正文截取，但**自动截取与手动填的优先级未验**） |
| 2 | 封面 / 封面小图 / 图片库 | **L1 语义**：文案含「封面」的容器内 `input[type=file][accept*=image]`；**L2 结构**：`.appmsg_thumb_wrap` / `.js_cover` 内的 file input 或按钮；**L3 类名**：`.appmsg_thumb img` / `.js_cover img`（**只读回读用**） | 文件输入 / 选择器（**未定**，见 §六.2） | `CONFIG` | 邻近 `<img>` 的 `src` 从占位图变成 `blob:` / `https://mmbiz.qpic.cn/…`；`input.files.length` | **极可能要先有正文或先有图**（封面可从正文选图 / 从图片库选，两条路的 DOM 未验） |
| 3 | 合集 | **L1 语义**：`aria-label` 或文案含「合集」 + `role=combobox`/`button`；**L2 结构**：`.js_collection` / `[class*=collection]`；**L3 类名**：无可靠候选 | 下拉 / 选择器 | `CONFIG` | 控件自身文案从「未添加合集」变成合集名；或弹层内出现已选项 | 可能要先有合集（账号侧要先建过合集）——未验 |
| 4 | 作者 | **L1 语义**：`[name=author]` / `aria-label` 含「作者」；**L2 结构**：`.js_author`；**L3 类名**：`.appmsg_edit_item` 内第一个 `input`（**有歧义，见 §二**） | 输入框（单行） | `CONFIG` | `el.value` | 无（独立字段） |
| 5 | 原文链接 | **L1 语义**：`placeholder` = 「请输入原文链接」/ `aria-label` 含「原文链接」；**L2 结构**：`.js_link` / `[name=link]`；**L3 类名**：无可靠候选 | 输入框（单行） | `CONFIG` | `el.value` + 链接校验态 | 无 |
| 6 | 声明原创 | **L1 语义**：`role=switch` / `role=checkbox` + 文案「声明原创」；**L2 结构**：`.js_origin_wrap` 内；**L3 类名**：无可靠候选 | 开关 | `CONFIG`（但**一旦打开会影响赞赏/留言，见依赖**） | `aria-checked` 由 `false` 变 `true`，或 class 出现选中态 | 打开后通常要填**原创声明信息**（作者名等），具体表单未验 |
| 7 | 赞赏 | **L1 语义**：`role=switch` + 文案「赞赏」；**L2 结构**：原创区块内 | 开关 | `CONFIG` | `aria-checked` | **大概率依赖「声明原创」先打开**（未验） |
| 8 | 留言 | **L1 语义**：`role=switch` + 文案「留言」；**L2 结构**：同上 | 开关 | `CONFIG` | `aria-checked` | 可能与「声明原创」联动（未验） |
| 9 | 话题标签（`#`） | **L1 语义**：文案含「#」/ `aria-label` 含「话题标签」；**L2 结构**：`.js_topic` / `[class*=topic]`；**L3 类名**：无可靠候选 | 输入框 + 联想下拉（chip） | `CONFIG` | 输入框内出现 chip 元素（`[class*=chip]` / `[class*=tag]` 子节点） | 可能要正文先就绪（未验）；`PLATFORM_TABLE.topicMode=null` 意味着正文里的 `#token` **不会**自动进这里 |
| 10 | 发布形式（群发 / 发布 / 定时发表） | **L1 语义**：底部操作条容器内，文案命中黑名单；**L2 结构**：`.page_action` 等六容器内 `button`；**L3 类名**：无 | 按钮 + 可能的时间选择器 | **`PUBLISH`**（绝对不许填/不许点） | **不回读**——插件不碰 | 无 |
| 11 | 发表时间 / 定时 / 预约 | **L1 语义**：`placeholder` 含「发表时间」/ 文案含「定时」「预约」；**L2 结构**：发布形式弹层内；**L3 类名**：无 | 输入框 / 下拉 / 日期选择器 | **`RISKY`**（可配，但插件必须二次确认） | 控件自身显示的时间字符串 | **依赖「发布形式」先展开**，而展开它要点一次发布类按钮 → 与红线冲突，见 §六.3 |

> **没有逐条列「疑似的其它控件」**（例如文中广告、AI 生成声明、视频号等）。
> 原因：它们是否存在于你的账号版编辑器，只有真机才知道；猜着列会污染编目。
> 探针的 `controls[]` 会把页面上**所有**可见控件全量吐出（`wechat-aux-probe.mjs`
> 的 `SEL` 覆盖 button / input / textarea / select / role=switch|checkbox|tab|combobox|listbox|textbox /
> contenteditable），漏不下东西。

### 4.2 从第三方实现借来的候选选择器（标注来源，未验）

`wechatsync/Wechatsync`（v2，`packages/extension/src/content/weixin-editor.ts`）是一个
**只读提取**公众号编辑器页面内容的扩展，它对这些字段给出的选择器：

| 字段 | 该项目的选择器（原文） | 本项目怎么用 |
|---|---|---|
| 标题 | `#js_title_place, #title, input[name="title"], .weui-desktop-form__input, .title_input input, .js_title` | 标题不在 §四.1 表内（它是已知字段，见 §二）；这里只作旁证——注意它读的是**列表/预览态**，与新建图文页不一定同构 |
| 摘要 | `[name="digest"], #digest, textarea.digest, .appmsg_desc textarea` | §四.1 号控件 L3 直接来自这里 |
| 封面 | `.appmsg_thumb img, .js_cover img, .cover-img img, .appmsg_thumb_wrap img` | §四.2 号控件 L3（**只读回读**用；该项目从不写封面） |
| 作者 | （无） | — |

**为什么不直接用第三方选择器当结论**：① 它是 2021 年起维护的提取器，微信后台改版多次；
② 它只读不写，「填得上」这件事它完全没有验证过；③ 它自己也不用文案匹配（项目里
grep 不到「摘要 / 封面 / 作者」这些词），说明这些字段在当时那版后台里没有稳定文案可依赖。
所以它们只进「候选层」，不进真相源。

---

## 五、安全定性规则（这是本次调研最重要的输出）

规则的机械映射，`wechat-aux-probe.mjs` 的 `classify()` 逐字实现：

```
① 按钮类（BUTTON / A / [role=button]）命中黑名单            → PUBLISH
② 非按钮类命中「定时 / 预约 / 发表时间」                    → RISKY
③ 其余命中黑名单                                            → PUBLISH
④ 有文案或 aria-label / placeholder                         → CONFIG
⑤ 一点线索都没有                                            → UNKNOWN
```

黑名单 = `plugin/content/content.js:5737` 的 `SAVE_DRAFT_FORBIDDEN`
**逐字复制**：`['发表','群发','预览','发布','上线','提交','发送']`。

> ### ⚠️ 一处必须说明的偏离：顺序不是任务描述里的「黑名单优先」
>
> 任务给的判定顺序是「命中黑名单词 → `PUBLISH`」在前、「含定时/预约/发表时间 → `RISKY`」在后。
> **照这个顺序会把「发表时间」输入框判成 `PUBLISH`**——因为「发表时间」里含黑名单词「发表」。
> 但「发表时间」是一个时间**设置**，不是发布动作，按用户已定的口径它该是 `RISKY`（可以配，
> 但插件必须二次确认）。
>
> 所以这里改成**先看是不是按钮类**：
> - 「定时发表」**按钮**同时含「定时」和「发表」→ 规则 ① 先命中 → `PUBLISH`（它是发布动作，最保险）
> - 「发表时间」**输入框**不含按钮语义 → 落到规则 ② → `RISKY`
>
> 这个偏离在合成 DOM 冒烟测试里被钉住了（`wechat-aux-smoke.txt`：
> 「保存并群发→PUBLISH」「发表时间输入框→RISKY」两条断言同时通过）。
> 若你要求严格按原顺序，改 `classify()` 里两个循环的先后即可，但「发表时间」会变 `PUBLISH`。

`PUBLISH` = 插件**绝对不许填、不许点**；`RISKY` = 将来可以配，但插件必须有二次确认；
`CONFIG` = 可以填；`UNKNOWN` = 别猜，等真机。

---

## 六、三个问题的现状

### 6.1 「一屏全在」还是「要滚动 / 要展开才看得到」？——**未验**

只能从已知事实推一半：`content.js` 的自动存草稿在**底部操作条**找按钮，
而 `SAVE_DRAFT_SCOPES` 给了 6 个容器候选、还要**全文兜底**——说明底部按钮的位置
连插件自己都不固定。但这不回答「配置控件要不要滚动」。

探针会给出确定答案（`q1_scrollAndExpand`）：每个控件的 `box.belowFold` / `needsScroll`、
`docHeight` vs `viewport`、以及 `[aria-expanded=false]` 的折叠开关清单。
**在拿到真机读数之前，插件的 `scrollIntoView` 策略不要定。**

### 6.2 「封面」是文件输入还是弹一个选择器？——**未验（`UNKNOWN`）**

只能说两条，且都不是本仓库的记录：① 公开后台常识上，微信的封面选择器是**弹层**
（「从正文选择 / 图片库」两条路）——**这条无出处，未验**；
② `docs/DOM_ANALYSIS.md` §七 明写图片上传**未调研**，插件走内部 `filetransfer`
接口（token 取自 `window.wx.data.t`），不经过「图片」按钮。
点开才知道的事，红线不许点 → 标 `UNKNOWN`。

探针的判据（只读，不点）：封面控件容器内或 4 层祖先内有 `input[type=file]`
且 `accept` 含 `image` → 至少 DOM 里有文件输入；否则 `UNKNOWN`。
**注意这个判据只能证明「有文件输入」，不能证明「点了会发生什么」。**

### 6.3 编辑器有没有多个 tab / 多个面板？——**未验**

`PLATFORM_TABLE` 与 `WECHAT_EDITOR_URL_BASE` 都指向**单一**的图文编辑页
（`type=10` = 图文消息）。但小红书那一边刚踩过「必须带 `?target=image`
否则落在上传视频 tab、五组选择器全落空」的坑（`platform-adapters.js:51-55`），
所以微信这边**不能假定没有 tab**。

探针会列 `role=tab` / `[aria-selected]` / `[class*=tab_item]` 与
`[role=dialog]` / `[class*=dialog]` / `[class*=popup]` 的可见清单。
**这里还埋着一个与红线冲突的问题**：「定时发表」大概率藏在**发布形式弹层**里，
而打开那个弹层要点一次发布类按钮 → 该控件的真机读数可能永远拿不到
（除非人工点开给探针看）。这是下一轮要决策的点。

---

## 七、怎么解封（用户侧一步 + 一条命令）

1. 用户在 ego 浏览器里登录公众号后台（**扫码或账号密码由用户自己完成，插件与探针都不参与**）。
2. 跑：
   ```bash
   ego-browser nodejs < 本机探针目录（原始输出未随仓库提供）/wechat-aux-probe.mjs
   ```
   不需要 token（已登录时微信自己重定向补上）。产出
   `wechat-aux-catalog.txt`（完整编目 JSON）+ `wechat-aux-catalog.png`（整页截图留证）。
3. 回贴 `wechat-aux-catalog.txt`，按 §四.1 的表格逐格替换「候选」为「真机结论」，
   并把 §六 三个问题从「未验」改成结论。
4. 之后才谈得上「让插件填这些控件」：安全定性已经由 §五 的规则给出，
   但**依赖/前置**（要不要先有正文、要不要先有封面、要不要先切 tab）必须来自真机。

**探针对红线的自我约束**（可 grep 自检）：文件里 `click(` / `fill(` / `press(` /
`dispatchEvent` / `setInputFiles` 的真实调用数为 **0**（这几个词只出现在注释里）；
页内函数只读 DOM 属性、`aria-*`、`getBoundingClientRect`；URL 里的 token 一律替换成
`<redacted>`；不打印任何 cookie 值；收尾会再读一次标题/正文字数，与进入时逐字对照
（`cleanupCheck.unchanged`）。

---

## 八、本轮工件清单

| 文件 | 是什么 | 本文用到它答什么 |
|---|---|---|
| `wechat-aux-01.txt` | 打开 `https://mp.weixin.qq.com/` 的只读快照：页面文案、token 链接数 | §状态块「未登录」的第一手证据 |
| `wechat-aux-02.txt` | `/cgi-bin/home` 快照 + 当前 taskSpace 的标签页清单 + JS 可见 cookie 名 | §状态块 |
| `wechat-aux-03.txt` | CDP `Network.getAllCookies` 的 cookie **名字**（不含值）+ 两个 URL（`/cgi-bin/home`、无 token 的编辑器 URL）的响应文案 | §状态块「没有 `slave_sid`/`slave_user`、编辑器 URL 回登录超时」 |
| `wechat-aux-probe.mjs` | 只读编目探针（已写好，**未在真机跑过**） | §四 / §六 的全部判据 |
| `wechat-aux-smoke.mjs` / `wechat-aux-smoke.txt` | 用仓库现成的 `tests/node_modules/jsdom` 造合成编辑器 DOM，把探针页内函数**原样抽出来**跑：20 个控件、`CONFIG 14 / PUBLISH 5 / RISKY 1`、token 已打码 | §五 的两条断言；证明探针不会一上真机就崩（它确实先崩过两次，见下） |

> **冒烟测试抓到的两个真 bug**（记下来，说明它有用）：
> ① 页内函数用了 Node 侧的 `redact`，真机上会 `ReferenceError` 直接崩；
> ② 控件名被上层容器的大段文字盖掉，「保存并群发」认不出自己的文案、
> 安全定性全错判成 `CONFIG`。两个都已修，并被固化成断言。

---

## 九、红线复述

本轮**没有打开编辑器页**，所以「不留痕迹」是空的：没有在公众号后台写过任何字、
没有点过任何按钮、没有提交/发布、没有创建或修改草稿。四轮脚本全部是
`goto` + `page.evaluate`（读 DOM / 读 cookie 名）+ 一次 `page.cdp("Network.getAllCookies")`
（只读 cookie 元数据），收尾那一轮只做 `page.close()`。

**下轮跑探针时红线同样成立，而且比其它平台更性命攸关**：底部操作条里
「保存并草稿」与「保存并群发」「预览并发表」并排，点错就是一次**不可撤销的群发**。
探针不点任何按钮；「定时发表」这类藏在发布弹层里的控件，宁可不测也不点开。
