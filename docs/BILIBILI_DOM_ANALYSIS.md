# B站（哔哩哔哩）投稿页 DOM 分析（PubKit）

> **本文档记录 PubKit 把 B站 加成发布平台的 Phase 1（纯调研）结论：
> 哪些已经真机量到、哪些只能标 待验、以及哪些推断被真机作废。**
>
> - 调研时间：**2026-11-18**（Phase 1，discovery only）
> - 工具：ego lite 0.6.3.14 / Chromium 156，`ego-browser nodejs` 只读脚本
>   （`~/本机临时目录（原始输出未随仓库提供）/round-01…05.mjs`，全部在仓库外）
> - 账号：**未登录**。这是本轮唯一的结论，也是本轮的阻塞点（见 §二）
> - 匹配范围（Phase 2 预期）：`https://member.bilibili.com/platform/upload/*`
> - 真相源：`plugin/background/platform-adapters.js` 的 `PLATFORM_TABLE`
>   （**B站 条目现在还不存在**，Phase 2 才加）
> - **真机核对工具**：`tools/probe-bilibili-publish.js`（v1，本轮新写）。
>   怎么跑、回贴什么、每段输出答什么问题，见本文 §七；
>   跨平台通用的跑法与红线见 `docs/REAL_DOM_PROBE.md`
> - ⚠️ **与另两份探针文档的一处前提差异**：小红书 / X 的分层定义是从**已存在的**
>   content script 逐字复制的；B站 还没有 `plugin/content/content-bili.js`，
>   所以 `tools/probe-bilibili-publish.js` 里的分层定义是**前瞻性的**
>   （「Phase 2 应该问什么」），不是线上代码的镜像。
>   **Phase 2 写完内容脚本后必须回来逐字对齐**，否则下一轮探针答的不是线上代码在问的问题。
>
> ## 验证状态总览
>
> | 结论 | 状态 |
> |---|---|
> | **用户在当前 ego profile 里没有登录 B站** | **真机已验证**（2026-11-18）：`www.bilibili.com` 右上角是「立即登录」按钮而不是头像；`document.cookie` 里没有 `bili_jct` / `DedeUserID` / `SESSDATA` |
> | **未登录时投稿页不渲染，直接 302 到 passport** | **真机已验证**：`https://member.bilibili.com/platform/upload/video/frame` → `https://passport.bilibili.com/login?gourl=https%3A%2F%2Fmember.bilibili.com%2F`，页面标题「账号登录」 |
> | 未登录态的 DOM 信号（**具体元素**） | **真机已验证**：`div.header-avatar-unlogin-wrap.right-entry__item … > div.login-btn`（文案「立即登录」，319×40）；容器类名 `header-avatar-unlogin-wrap` 本身就是最强的未登录标记 |
> | 已登录态的 DOM 信号（头像节点） | **真机待验**——本轮拿不到登录态，`.bili-avatar` / `#nav-userface` 只是候选，没被真机确认过 |
> | `bili_jct` 是否可作为登录态正向判据 | **真机待验**——本轮只证明了「未登录时它不在」，没证明「登录后它在」 |
> | 投稿表单里有没有 `input[type=file]`、accept 是什么、在不在 shadow root 里 | **真机待验**（本轮页面压根没渲染） |
> | 投稿页是不是分步向导、每步揭示什么 | **真机待验** |
> | 标题 / 简介 / 分区两级 / 标签 / 封面 / 转载声明 / 定时发布 / 商业声明 的选择器分层 | **真机待验**（12 组全部；探针里已有前瞻性候选，见 §三） |
> | 上传进度 / 转码状态词 / 「可提交」信号 | **真机待验** |
> | 反自动化（验证码 / 风控插页） | **真机待验** |
> | 探针本身能不能跑、会不会抛异常 | **真机已验证**（2026-11-18 自检）：在 `www.bilibili.com` 上整段注入成功，`status()` / `report()` 均无异常，12 组分层判定 `consistent` 全 `true`，`phase1Blocker.blocked === true` |
>
> **一句话结论：本轮唯一量到的是「没登录」，投稿表单一个字节都没看到。
> 下面 §三 之后的所有选择器都是候选而不是结论，一行都不要直接抄进 Phase 2 的代码。**

---

## 一、平台契约（Phase 2 必须回代码核对，别信这张表的数字）

`plugin/background/platform-adapters.js` 里**现在没有 B站 条目**，所以下表不是从
代码里读的，是从平台公开规则抄的。**Phase 2 加 `PLATFORM_TABLE` 时必须逐字核对**，
并把核对结果回填到本表；在那之前，这些数字只是「大概」，不能当真机结论用。

| 字段 | 值（公开规则，**未经本仓库代码核对**） | 对填写的影响 |
|---|---|---|
| `url` | `https://member.bilibili.com/platform/upload/video/frame` | 真机已验证：未登录会 302 到 passport，登录后这个 URL 是否就是上传表单落地页 **待验** |
| `titleLimit` | `80` | 标题超 80 字的行为（截断 or 拒收）**待验** |
| `descLimit` | `2000` | 简介上限 **待验** |
| `tagLimit` | `10` | 标签个数上限 **待验** |
| 标签单条长度 | `20` | **待验** |
| `topicMode` | 无 | B站 标签是独立输入框 + 回车成 chip，**不是**正文内 `#话题`（这一点与小红书 / X 都不同，Phase 2 的 `topicMode` 需要新形态） |

---

## 二、登录态与投稿路由（本轮唯一的真机结论）

### 2.1 登录态：未登录

三条独立证据，全部指向「未登录」：

| 证据 | 观测值 |
|---|---|
| 右上角登录控件 | `div.header-avatar-unlogin-wrap.right-entry__item … > div.login-btn`，文案「立即登录」，`getClientRects` 非空、`getBoundingClientRect()` = 319×40 @ (845,214) |
| 右上角整体文案 | `登录 登录后你可以: 免费看高清视频 多端同步播放记录 发表弹幕/评论 热门番剧影视看不停 立即登录 首次使用？点我注册 大会员 消息 动态 收藏 历史 创作中心 投稿` |
| cookie 名 | `_uuid, home_feed_column, browser_resolution, user_site, bmg_af_switch, bmg_src_def_domain, bmg_af_sc, buvid3, b_nut, buvid_fp, buvid4, bili_ticket, bili_ticket_expires, b_lsid`——**没有** `bili_jct` / `DedeUserID` / `SESSDATA` |

profile 一致性：ego 里四个任务空间（小红书 / 公众号 / 本次两个）**都用同一个
profile**（`profileId: "Default"`，名称「您的 ego」），所以小红书与公众号的登录态
和 B站 在同一个 cookie jar 里——B站 没登录不是「跑错了 profile」。

### 2.2 投稿路由：两条都要走 member.bilibili.com

| 路由 | 观测结果 |
|---|---|
| `https://member.bilibili.com/platform/upload/video/frame` | 302 → `https://passport.bilibili.com/login?gourl=https%3A%2F%2Fmember.bilibili.com%2F`，`document.referrer = https://member.bilibili.com/`，标题「账号登录」 |
| 主站「投稿」入口 | `div.v-popover-wrap.upload-entry.is-zh.right-entry__item.right-upload-entry`——**是个 div，不是 `<a>`，没有 `href`，内部也没有任何 `<a>`**。未登录时它是 popover 触发器。因为它不是链接，探针**不点击**（红线），点开后的落地 URL **待验** |

所以任务描述里的第二条路由 `https://www.bilibili.com/video/…` **不是投稿表单**，
那是观看页。主站唯一的投稿入口是 header 里的 `div.upload-entry`，真实上传表单在
member.bilibili.com。**「哪条路由渲染真正的上传表单」这个问题的答案是：
member.bilibili.com 那条（登录后），但登录后的落地形态本轮没量到，标 待验。**

### 2.3 对本轮范围的直接影响

按 `docs/REAL_DOM_PROBE.md` §五 的红线与本次任务的明确指令
（「If the user is not logged in to B站, stop and report that」），本轮：

- **没有**登录、没有要凭据、没有点任何按钮；
- **没有**合成测试视频（Step 2 的唯一用途是喂 Step 4 Pass B 的上传，上传已不可能）；
- **没有**跑 Pass A / Pass B；
- 已把 ego 任务空间 `finish({keep:[]})` 关掉，没在用户浏览器里留页面。

---

## 三、选择器分层总策略（前瞻性候选，Phase 2 逐字对齐后才算数）

12 组，每组一条分层链，从上到下依次尝试、命中即停；每层带 `{name, why, sel|find}`，
命中层名会写进面板详情。分层的公共实现在 `platform-shell.js`：
`pickLayered(layers, scope)` 按序跑 `layer.sel` 或 `layer.find(scope)`，跳过不可见元素，
返回 `{el, layer, why}`；`pickLargest(cands)` 给「最大的那个」当裁决器。

| 组 | 层数 | 设计意图 | B站 特有的难点 |
|---|---|---|---|
| 登录态 | 4 | 先头像（已登录），再登录按钮 / URL / 文案（未登录） | 未登录时投稿页压根不渲染，所以「登录层命中」在这里是**预期形态** |
| 视频文件输入 | 3 | 先 accept 认视频扩展名，再上传器类名（**跨 shadow root**），最后结构兜底 | **本次调研最重要的一组**：B站 上传器是自定义组件，input 可能在 shadow root 里 |
| 拖放区 | 2 | drag / dropzone 类名，再上传引导文案 | 要区分「有可编程 file input」与「只有拖放」 |
| 标题输入框 | 5 | 先语义（placeholder/aria/maxlength/字段名），再类名，最后结构兜底 | 标题上限 80（与小红书的 20 完全不同） |
| 简介 / 简介正文 | 3 | 先语义（placeholder/aria 带「简介」），再 desc 类名容器，最后全页最大非标题可编辑区 | 简介可能是 **textarea**（带字数统计）而不是 contenteditable，两层形态都要覆盖 |
| 分区（两级） | 3 | 先 select[name*=tid]，再分区标签附近的 combobox，最后「分区」文案所在行 | **两级联动**：第二级是静态列表还是选了第一级之后才拉，本轮要量的就是这个 |
| 标签 | 3 | 先 placeholder/aria 带「标签」，再 tag 容器，最后 chip 容器 | 标签是独立输入框 + 回车成 chip，与小红书的正文内 `#话题` 不同形态 |
| 封面 | 3 | 先图片 file input，再 cover 容器，最后「截图/选取封面」按钮 | 封面可能**必须从视频里截帧**，不能直接传图 |
| 转载声明 | 2 | 声明类名（自制/转载 radio 组），再「自制/转载」文案 | B站 是 radio 组不是下拉，与小红书的 declaration Select 不同 |
| 定时发布 | 2 | 定时类名 + 文案行 | ⚠️ `RISKY`：可配但插件必须二次确认（用户既定规则） |
| 商业声明 / 充电 | 3 | commercial / charge 类名，再声明文案 | — |
| 话题 / 分区联想下拉 | 3 | 先 role=listbox / suggest，再 dropdown 类名，最后可见列表容器 | 分区与标签各有一套联想，容器可能不同 |
| 投稿按钮（**只读**） | 2 | 文案是「投稿/立即投稿/提交」的按钮，再 `button[type=submit]` | ⚠️ `PUBLISH`：探针**只读** `disabled` / `aria-disabled`，绝不点 |

`platform-shell.js` 的 `safeClick()` / `isPublishControl()` 现成就能拦 B站 的投稿键
（文案黑名单里有「投稿」「提交」），Phase 2 不需要为 B站 新写一套守卫。

---

## 四、填入与回读校验判据（Phase 2 的设计要求，本轮没代码可验）

`docs/REAL_DOM_PROBE.md` §四 说主控拿回贴后逐段改选择器；B站 这边因为**回贴还不存在**，
这一节只能写「Phase 2 该怎么设计」，不能写「判据已验证」。

### 4.1 顺序：先媒体、后表单

小红书与 X 的真机结论都是「**先传媒体才出表单**」（`docs/XHS_DOM_ANALYSIS.md`
§3.5.3 ②，四个 tab 全同形状）。B站 的投稿页同样被描述为分步向导，
所以 Phase 2 的 `fillSlot` **默认按「先传视频 → 等表单 → 再填字段」排**，
并且每一步都要用有界轮询而不是固定睡眠。

### 4.2 有界轮询：B站 版要等的东西比小红书多三件

`platform-shell.js` 现成的两个轮询器，Phase 2 直接复用、**不要为 B站 复制第二份**：

| 轮询器 | 现成语义 | B站 要等的东西 |
|---|---|---|
| `shell.awaitLayered(layers, doc, opts)` | 有界轮询等分层选择器命中（默认 24 × 200ms ≈ 4.8s），超时把最后一次看到的状态交回去 | ① 上传表单出现；② 上传完成后标题/简介/分区渲染出来；③ 转码中封面截帧控件出现 |
| `shell.awaitCount(read, need, opts)` | 有界轮询等一个 `count` 达标（默认 50 × 100ms ≈ 5s），超时把**最后一次观测值 + 实际等了多久**交回去 | ① 上传进度到 100%；② 转码/审核状态机走到终态；③ 封面缩略图渲染出来 |

**B站 与小红书的关键差异：转码是分钟级，不是秒级。** 小红书的 `awaitCount`
上限 5 秒够用（实测缩略图 1–3 秒）；B站 的「上传完 → 转码完 → 可投稿」链路
Phase 2 需要一个**长得多的有界轮询**，而且超时时必须照实报「等到了百分之几、
状态词是什么、实际等了多久」——**不许**把「还在转码」报成「填失败了」。
（这与 `platform-shell.js` 的注释里那条「别让『媒体区还没渲染完』这种猜测冒充事实」
是同一条要求，只是时间量级差两个数量级。）

### 4.3 回读判据（每条都要 Phase 2 真机确认后才能定）

| 字段 | 候选判据 | 为什么现在定不了 |
|---|---|---|
| 标题 | `readInputValue(el).length === title.length` | 标题框是 input 还是 textarea、上限是不是 80，都没量到 |
| 简介 | `sameText(readEditableText(el), body)` 或 `readInputValue` | 简介是 contenteditable 还是 textarea，没量到 |
| 分区 | 主分区 + 子分区各自回读到目标 option 文本 | 两级怎么联动、第二级何时有候选，没量到 |
| 标签 | 正文文本含 tag **或** chip 元素文本匹配（小红书的 `hasTopic` 同构） | chip 的真实类名没量到 |
| 封面 | 封面预览 `<img>` 的 src 变成 `blob:` / `data:` | 封面是否必须截帧，没量到 |
| 整体 ok | 各字段回读全过 **且** 上传/转码到达「可投稿」信号 | 「可投稿」信号是什么，没量到 |

⚠️ **判据警告（沿用 X 字数环那条教训）**：「投稿按钮从禁用变可用」只证明
「平台觉得必填项齐了」，证明不了「平台认的是你填进去的内容」。
Phase 2 的回读仍要以各字段自己的值为准，按钮状态只能当辅助信号。

---

## 五、E2E / 单测断言清单

**现在一条都没有**，也没有任何 B站 假页。Phase 2 落内容脚本时应同步补：

- `tests/e2e/` 一个 B站 假页（按真机**分步向导**的形状搭：一开始只有上传区，
  传视频之后才渲染标题/简介/分区/标签/封面）——**填入顺序错了要能在这里现形**；
- `tests/t_platform_content.js` 一组 B站 用例（登录页不填不点、发布键计数恒 0、
  标题截断、标签 chip 回读、上传/转码等待的假阴性回归）；
- 假页的 file input `accept` **必须用真机探针量到的那个字符串**，
  不许拍 `video/*`（小红书的教训：假页写 `image/*` 正好让语义层在假页命中、在真机死亡）。

---

## 六、已知不确定点（都是真机才能定的）

1. **`input[type=file]` 到底存不存在、accept 是什么。** B站 上传器是自定义组件，
   input 可能在 shadow root 里、可能被 `display:none` 藏着只由拖放区触发、
   也可能上传成功后像小红书那样被移除重建。这决定 `setInputFiles` 这条路**整条成立不成立**。
2. **封面是不是必须从视频里截帧。** 如果能直接传图，Phase 2 要再造一条封面通道；
   如果只能截帧，那封面基本不可能程序化填，只能给诊断。
3. **分区第二级怎么来。** 静态列表 / 选了第一级之后接口拉取 / 完全客户端计算，
   三者的填法完全不同；轮询等待的时长也不同。
4. **标签的 chip 类名与回车落值方式。** 输入框是受控组件还是原生 input，
   决定走 `setInputValue` 还是 `setEditableText`。
5. **转码状态机与时长。** 上传完到「可投稿」要多久、中间有哪几个状态词、
   有没有「审核中」这种人工环节——决定 Phase 2 的轮询上限与超时报错文案。
6. **验证码 / 风控。** B站 对未登录/新设备/异地登录有风控，登录后首次上传会不会弹
   滑块或短信验证，完全没量到。
7. **登录态判据的登录侧。** 本轮只证明「未登录时长什么样」，
   「登录后头像节点是哪个、`bili_jct` 在不在」两个正向信号都没验。
8. **主站「投稿」入口点开后的落地 URL。** 它是 div 不是 `<a>`，不点击就拿不到。

---

## 七、真机复核清单（下一轮照这个跑）

### 7.1 第一步：登录（只能由用户做）

1. 用户在 ego 里打开 `https://www.bilibili.com/` 并**登录**（探针与主控都不代登录、不要凭据）；
2. 登录后打开 `https://member.bilibili.com/platform/upload/video/frame`，
   **刷新一次**，确认 URL 没有跳去 passport、页面标题不是「账号登录」；
3. 确认右上角出现头像而不是「立即登录」。

### 7.2 第二步：跑探针（只读，几分钟）

F12 → Console → 整段粘贴 `tools/probe-bilibili-publish.js` → 回车。
屏幕上打 `【S1】`~`【S9】`。**全程不点「投稿 / 立即投稿 / 提交」。**

下表把本文每个待核对项指向探针的具体输出段——**回贴回来按段号对答案**：

| # | 待核对项 | 看探针哪一段 | 判据 |
|---|---|---|---|
| 1 | 登录态判定依据哪条真机成立；登录后头像节点是哪个 | `【S1】` 的 `loginVerdict` / `loginLayers` | `verdict === 'YES'` 且 `via === 'avatar'`；同时 `loginLayers` 第 1 层 `hit:true` |
| 2 | `bili_jct` 是不是登录态正向信号 | `【S1】` 的 `capabilities.cookieNameFlags` | 登录后 `bili_jct === true` 才能进 `LOGIN_LAYERS` |
| 3 | **有没有 `input[type=file]`、accept 逐字是什么、在不在 shadow root 里** | `【S4】` 的 `winner.name` + `winner.el.accept` / `winner.el.shadowDepth` + `【S9】` 的 `candidates.fileInputs` | **本轮最重要的一条**。`shadowDepth > 0` ⇒ 普通 CSS 选择器选不到，Phase 2 要换策略 |
| 4 | `setInputFiles` 到底可不可行 | `【S1】` 的 `capabilities.fileInputSetPlausible` | 每个 input 的 `filesWritable` / `connected` / `visible` 三项一起看 |
| 5 | 是不是只有拖放才能收 File | `【S5】` + `【S9】` 的 `candidates.dropzones` | `dropzones[].hasFileInputInside === 0` 且 `【S4】` 三层全空 ⇒ 只能拖放 |
| 6 | 投稿页是不是分步向导、每步揭示什么 | `【S8】` 的 `interactions`（用户每步操作的时间线）+ `【S1】` 的 `stateGlobals` | 表单字段的 `matchCount` 从 0 变非 0 的时刻就是「这一步揭示了什么」 |
| 7 | 标题 5 层哪层命中、上限是不是 80 | `【S2】` 的 `winner.name` + `winner.el.maxlength` / `winner.el.tag` | 赢家落在第 5 层 = 前 4 层与真机不符，要改 |
| 8 | 简介 3 层哪层命中、是 textarea 还是 contenteditable | `【S3】` 的 `winner.name` + `winner.el.tag` / `contentEditable` | 决定走 `setInputValue` 还是 `setEditableText` |
| 9 | **分区两级怎么联动、第二级何时有候选** | `【S7】` 的 `tid.selects` + `tid.transitions` + `tid.comboboxes` | `transitions` 里第二级 `optionCount` 从 0 跳起来的时刻；同时看 `【S8】` 的 `net[]` 有没有分区接口 |
| 10 | 标签 3 层哪层命中、chip 类名是什么 | `【S6】` 的标签组 + `【S9】` 的 `candidates.suggestHosts` | 回读「标签真的进去了吗」要靠 chip 类名 |
| 11 | 封面能不能直接传图、还是要截帧 | `【S6】` 的封面组（三层各自命中哪个） | 截帧按钮层命中且图片 file input 层落空 ⇒ 只能截帧 |
| 12 | 转载声明 / 定时发布 / 商业声明 的控件形态 | `【S6】` 的对应组 | 安全定性见 §3 总表与 `docs/CONTROLS_ENVELOPE.md` §3.3 |
| 13 | **上传进度百分比在 DOM 哪儿、有哪几个状态词** | `【S8】` 的 `progress.samples[]`（每次变化一条） | `progressLayer` 命中层名 + `progressRead.ariaValueNow` / `text` |
| 14 | **「可提交」信号是什么** | `【S8】` 的 `progress.samples[].submit` + `requiredHints` | 看 `disabled` / `aria-disabled` 何时翻转；⚠️ 它只证明「必填项齐了」 |
| 15 | 反自动化 | `【S8】` 的 `progress.samples[].antiBot` | 命中 captcha / geetest / 风控文案就要停手 |
| 16 | 上传 / 投稿接口形态（要不要页面内 token） | `【S8】` 的 `net[]` | `body.kind === 'FormData'` + 需要页面内签名头 ⇒ 与微信同构；能裸 fetch ⇒ 可走后台通道 |

### 7.3 第三步（可选，唯一被允许的写入）：合成小视频 + `uploadTest`

合成视频的两种做法（按仓库现状，`ffmpeg` **不在 PATH 上**，2026-11-18 验过）：

- 有 `ffmpeg`：`ffmpeg -f lavfi -i testsrc=duration=5:size=320x240:rate=15 -pix_fmt yuv420p out.mp4`；
- 没有 `ffmpeg`：puppeteer（`tests/node_modules/puppeteer` 已装）开一个
  `canvas.captureStream()` + `MediaRecorder` 录 3–10 秒动画，写成 `.webm`。

**文件写在仓库外**（`本机临时目录（原始输出未随仓库提供）/`），
不进仓库、不提交。然后在 Console 里：

```js
window.__biliProbe.uploadTest(new File([blob], 'pubkit-bili-test.webm', { type: 'video/webm' }))
```

它只做一件事：用 `platform-shell.js` `setInputFiles` 那套机制
（DataTransfer → 直接赋值 `input.files` → 派发 `change`）把文件塞进原始 file input，
**不点击任何按钮**；页面上已经有视频时拒绝运行。之后用
`window.__biliProbe.status()` 反复看进度/转码，用 `window.__biliProbe.report()` 打全量。
**只进草稿箱，绝不点「投稿 / 立即投稿 / 提交」。**

### 7.4 第二阶段：改完选择器后用插件灌真稿

Phase 2 的事，本轮不排。要点：发布键点击计数恒 0；「填了但转码没完」必须与
「填失败」在面板上能分开；最后人工点一次发布确认能发出去（**故意没做**）。

---

## 八、被真机作废的推断（这一节是本文最重要的部分）

> 小红书与 X 两轮都从「看起来合理的 DOM」得出过错误结论，文档后来重写过。
> B站 这轮只跑了四个只读回合 + 一次探针自检，**也已经抓到 5 条**。
> 全部照实记在这里，不悄悄改掉。

| # | 旧推断 | 作废依据 |
|---|---|---|
| 1 | 「未登录时 `member.bilibili.com/platform/upload/video/frame` 会跳回 `www.bilibili.com` 首页」（round-02） | **round-02 那次压根没导航**：脚本只调了 `page.evaluate`、没有 `page.goto`，量到的是 round-01 遗留的首页页面。round-03 真正导航后落到 `https://passport.bilibili.com/login?gourl=https%3A%2F%2Fmember.bilibili.com%2F`（标题「账号登录」）。**教训：ego 的 `page.evaluate` 不会导航，「量到首页」不等于「被重定向到首页」** |
| 2 | 「页面上找到头像节点 ⇒ 已登录」（round-01 的 `[class*='avatar' i] img` + `.right-entry .v-popover`） | round-01 命中的是 `div.v-popover is-bottom`——**一个 popover 外壳，不是头像**。未登录页同样「有头像节点」。已在 `tools/probe-bilibili-publish.js` 的 `LOGIN_LAYERS` 第 1 层收窄成 `.bili-avatar, #nav-userface, .header-avatar-wrap img, .right-entry .bili-avatar-img`，**不再带任何 popover / 泛容器选择器** |
| 3 | 「有 `bili_ticket` cookie ⇒ 已登录」 | **未登录的 `www.bilibili.com` 上 `bili_ticket` / `bili_ticket_expires` 都在**（匿名票据）。`bili_jct` / `DedeUserID` / `SESSDATA` 才是登录向信号，且后两个是 HttpOnly、`document.cookie` 里恒读不到 |
| 4 | 「`verdict()` 的逐层记录与 `pickLayered` 天然一致」 | **探针自检抓到**：带 `L.match` 的层（投稿按钮的文案过滤）在逐层记录里会显示 `hit:true`、`winner` 被占，而 `pickLayered` 应用 `match` 后返回 `null` ⇒ `consistent:false`、输出自相矛盾。已在探针的 `verdict()` 里对 `raw` 补应用 `L.match`；修完 12 组全部 `consistent:true` |
| 5 | 「第二条投稿路由是 `www.bilibili.com/video/…`」 | 那是**观看页**，不是投稿表单。主站唯一投稿入口是 `div.v-popover-wrap.upload-entry.right-upload-entry`，**是个 div、不是 `<a>`、没有 href、内部也没有任何 `<a>`**；真实上传表单只在 `member.bilibili.com`。因为不点击，它点开后的落地 URL 仍 **待验** |

### 8.1 探针自检量到的「选错页面会怎样」（给下一轮的警告）

自检是在 `www.bilibili.com`（**不是**投稿页）上跑的，于是结构性兜底层大面积误命中：

| 层 | 在 www 首页上的命中 |
|---|---|
| 标题 L5「结构·投稿表单里第一个文本输入框」 | 命中**导航栏搜索框**（placeholder 是一条新闻标题） |
| 拖放区 L2「语义·上传引导文案」（`[class*="upload" i]`） | 命中 2 个 header 元素 |
| 封面 L2「语义·封面容器」（`[class*="cover" i], [class*="poster" i]`） | 命中 **33 个**首页视频卡封面 |
| 联想下拉 L2「类名·下拉菜单」 | 命中 20 个 |

**这不是探针的 bug，是一条要写进 Phase 2 的硬规则：`matchCount` 大不等于选对了。
所有 L2/L3 兜底层都必须在真机投稿页上重判，并且优先用分区容器 / 文案收窄
（与 `docs/XHS_DOM_ANALYSIS.md` §3.5.2 里 `div.wrapper` 那个陷阱是同一条教训）。**

> 📌 读这张表时注意：`matchCount` 只统计 `layer.sel` 的命中数，**用 `find` 的结构兜底层
> 恒为 0**（标题 L5 就是 `find`）。所以「哪层赢了」要看 `winner.name`，不要看 `matchCount`——
> 否则会把「赢家其实是搜索框」误读成「这一层什么都没匹配」。

---

## 九、红线复述

只读 / 只填、**绝不代发**。

- 探针 `tools/probe-bilibili-publish.js` 里**没有任何 `click()` 调用**；
  `uploadTest()` 是唯一写入，只往 file input 塞文件，且页面已有视频时拒绝运行。
- 不提交、不发布、不调用任何投稿接口；不点「投稿 / 立即投稿 / 提交」或任何等价按钮。
- 不改用户已有草稿。
- 不留痕迹：跑完还原 `fetch` / `XMLHttpRequest` 的猴补丁（`restoreNet()`）。
- 不泄敏感信息：网络只记 URL / 方法 / 请求头**名字** / 负载形态；
  cookie / authorization / token 一律记 `<redacted>`；`document.cookie` 只记**名字**不记值。
- 不代登录、不要凭据；登录只能由用户在 ego 里完成。
- 不动扩展、不碰 `chrome://extensions`、不跑 `bash agent/register.sh`。

---

## 十、Phase 2 该做什么（按依赖排序）

1. **等用户登录**，然后按 §七 跑一轮探针，把 `【S1】`~`【S9】` 回贴。
   **在拿到回贴之前不要开始写 `content-bili.js`**——本文 §三 之后全是候选。
2. 拿回贴后先定三件事，它们决定后面全部工作量：
   a. `input[type=file]` 在不在、`accept` 逐字是什么、`shadowDepth` 是不是 0；
   b. 是不是只有拖放才能收 File（是 ⇒ `setInputFiles` 整条废掉，只能给诊断）；
   c. 封面能不能直接传图。
3. 在 `plugin/background/platform-adapters.js` 加 B站 的 `PLATFORM_TABLE` 条目
   （**并同步 `skill/pubkit/lib/platforms.js` 这个逐字镜像**，`plugin/popup/popup.js`
   是残缺镜像也有锁——改一处不同步会红），回填本文 §一。
4. 写 `plugin/content/content-bili.js`：分层定义与
   `tools/probe-bilibili-publish.js` **逐字对齐**（这是本轮遗留的最大漂移风险，
   见文档头部的前提差异说明）。
5. 上传/转码等待用 `platform-shell.js` 现成的 `awaitLayered` / `awaitCount`，
   **不要为 B站 复制第二份轮询器**；上限按分钟级设，超时照实报「等到百分之几、
   状态词、实际等了多久」。
6. 补 B站 假页（分步向导形状）+ 单测断言（§五）。
7. 安全定性按 `docs/CONTROLS_ENVELOPE.md` §3.3 走：投稿键 `PUBLISH`；
   定时发布 `RISKY`（可配但插件必须二次确认）；商业声明 / 充电先按 `UNKNOWN`
   看待，只读不填，除非真机证明它不改分发面。
