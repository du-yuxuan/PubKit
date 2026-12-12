# 真机 DOM 核对怎么跑（探针使用说明）

> 小红书 / X 两个内容脚本的选择器原本是**分层猜的**，此前只在本地假发布页上验证过。
> 本文说明**你需要做什么、探针会回答什么、回贴之后主控会做什么**。
>
> **状态（2026-11-15 已更新）**：两个平台的探针**均已运行并回贴**。逐项结论见 [`XHS_DOM_ANALYSIS.md`](XHS_DOM_ANALYSIS.md) 与 [`X_DOM_ANALYSIS.md`](X_DOM_ANALYSIS.md) 各自的「验证状态总览」。
>
> 同一天 X 侧还返工过一次：「程序化写入 DraftJS」整条路径被真机证伪。目前唯一可用的正文路径已改为官方 Web Intent 预填 + 回读校验，判据也换成了 X 自己的字数环（见 `X_DOM_ANALYSIS.md` §四.3 / §四.4）。因此，本文中 X 的**写操作探针部分（§2.2 第 3.5 步、§3.3）已降级为历史留档**——由于判据已全部更换，阅读前请先查看这两节顶部的更正声明。
>
> - 写于：2026-11-14（G4 融合执行收尾）；2026-11-15 随真机回贴与 X 返工更新
> - 适用对象：**非工程师也能照做**，全程只需「打开网页 → F12 → 粘贴 → 回车 → 回贴文字」。
> - 铁律：**不代为登录、不代点发布、不代发任何内容**。登录由你自己在 ego 浏览器中完成。

---

## 一、三个平台，三个探针

| 平台 | 探针文件 | 要打开的 URL | 说明 |
|---|---|---|---|
| 小红书 | `tools/probe-xhs-publish.js` | `https://creator.xiaohongshu.com/publish/publish?target=image` | 已存在，本次重写为 v2（加了分层命中判定） |
| X | `tools/probe-x-publish.js` | `https://x.com/compose/post` | 已跑过并回贴（2026-11-15）。注意这个 URL 是**不带正文**的手动开页；带正文的稿件走官方 Web Intent（见 §3.3 顶部） |
| 微信 | （不需要） | — | 微信侧 DOM 已真机核对过，结论在 `docs/DOM_ANALYSIS.md` |

微信不在本次范围内：`docs/DOM_ANALYSIS.md` 的真机结论是现成的，
`tools/real-mp-jsapi-probe.js` / `tools/probe-new-btn.js` 是当时的产物，本次不动。

---

## 二、给用户的操作说明（原文，照做即可）

### 2.1 小红书（3 步）

> **第 1 步**：在 ego 浏览器中登录小红书创作服务平台，然后打开以下网址：
> `https://creator.xiaohongshu.com/publish/publish?target=image`
> （必须带 `?target=image`，否则会落在「上传视频」tab；若尚未登录，请先登录，并在登录完成后刷新一次该页面。）
>
> **第 2 步**：按键盘上的 `F12` 打开开发者工具，点击上方菜单中的 **Console（控制台）**，将 `tools/probe-xhs-publish.js` **整个文件的内容**粘贴进去并按回车。
> 此时屏幕上会滚动输出一大段以 `=== XHS-PROBE v2 ===` 开头的文字，属于正常现象。
>
> **第 3 步**：按照屏幕上「【第 2 步】」的提示，在网页上依次完成四项操作（均由你本人点击，探针只读不写）：
> 1. 点击标题框，随便输入几个字后再删掉；
> 2. 点击正文框，随便输入几个字；
> 3. 点击上传区域，选择一张图片；
> 4. 在正文中输入一个 `#` 和一个字母，待联想下拉弹出后点击第一项，再将刚输入的内容删掉。
>
> **⚠️ 全程不要点击「发布」。** 探针不会点击任何按钮，也不会提交任何内容。
>
> **第 4 步**：等待 90 秒，屏幕上会出现 `【S9 完整报告】` 并提示「已尝试复制到剪贴板」。
> 请将控制台里从 `【S1】` 到 `【S9】` 的文字**整段复制**，回贴给 PubKit 会话。
> （如果觉得等待 90 秒太长，完成第 3 步后也可以直接将已输出的 `【S1】`~`【S8】` 回贴。）

### 2.2 X（4 步，第 3 步可选）

> **第 1 步**：在 ego 浏览器中登录 x.com，然后打开以下网址：
> `https://x.com/compose/post`
> （若尚未登录，请先登录并在完成后刷新一次该页面。）
>
> **第 2 步**：按 `F12` → 点击 **Console（控制台）** → 粘贴 `tools/probe-x-publish.js` **整个文件的内容** → 按回车。
>
> **第 3 步**：按照屏幕上「【第 2 步】」的提示在网页上操作（由你本人点击，探针只看）：
> 1. 点击发布框，随便输入几个字，观察字数计数器出现的位置和样式，随后删掉；
> 2. 在发布框中输入一个 `#` 加一个字母，待联想下拉弹出后点击第一项，随后删掉。
>
> **⚠️ 全程不要点击「Post」。** 探针不会点击任何按钮，也不会提交任何内容。
>
> **第 3.5 步（可选，历史留档——仅在需要确认「程序化写入到底是否落值」时执行）**：
> 在控制台中再粘贴一行并回车：
> `window.__xProbe.writeTest()`
> 注意：**该函数由探针自行注入**（位于 `tools/probe-x-publish.js` 底部的 `window.__xProbe = {…}`），**并非插件函数**——`content-x.js` 中的 `__xProbe` / `writeTest` / `firstWorkingLevel` 已在 2026-11-15 返工时全部移除。
> 该函数会向**空的**发布框依次尝试三级落值（粘贴 → execCommand → 逐字），每级之间读取 DOM 字数、**X 自己的字数环**及 Post 按钮状态，最后清空输入框。若框内留有你自己的内容，它会**拒绝运行**以保护草稿。同样**不点击任何按钮、不执行发布**。
>
> ⚠️ **判据已换：仅看 Post 按钮会得出错误结论。** 只要框内非空，Post 按钮就会解除禁用，但这只说明「非空」，无法证明「X 识别了这段文字」。唯一有效的判据是 **X 自己的字数环**——即 `[role="progressbar"]` 的 `aria-valuenow`，映射关系为 `floor(len/280*100)`（已通过 7 个真键盘标定点确认，见 [`X_DOM_ANALYSIS.md`](X_DOM_ANALYSIS.md) §四.3）。
> 汇总中的 `firstWorkingLevel` 沿用了已作废的旧判据，**目前仅保留作历史参考**；真实结论请以 `ringVerdict` 为准。
>
> **第 4 步**：等待 90 秒直至出现 `【S9 完整报告】`，将 `【S1】` 到 `【S9】` 整段回贴。

### 2.3 如果粘贴后没有反应 / 报错

- 控制台提示 `探针已在运行，刷新页面可重跑` → 刷新页面（F5）后重新粘贴执行。
- 控制台出现红色报错 → 请将报错内容一并回贴，供主控排查。
- 无法复制到剪贴板 → 手动全选控制台输出并复制，不影响最终结果。

---

## 三、探针答什么：问题 ↔ 输出段对照表

探针把输出切成带编号的段（`【S1】`~`【S9】`），每段回答一组问题。
**主控拿到回贴后按段号定位，不靠猜。**

### 3.1 小红书（`probe-xhs-publish.js`）

| 输出段 | 回答的问题 | 对应 `content-xhs.js` 的哪一段 |
|---|---|---|
| `【S1】` | 发布页精确 URL 是不是 `/publish/publish`；登录态判定依据（URL / 登录容器 / 页面文案，各自的命中情况）；`document.execCommand` / `queryCommandSupported('insertText')` / `DataTransfer` / `ClipboardEvent` 在不在；cookie 名字（登录态靠哪个域）；页面上的「发布」入口链接；SPA 状态全局 | `detectLogin()` / `LOGIN_LAYERS` / `coversViewport()`；`setEditableText()` 的 `execCommand` 前提 |
| `【S2】` | **标题 5 层各层命中情况**：哪一层是最终赢家、每层 `matchCount`、命中元素的 `placeholder` / `maxlength` / `name` / `class` / `aria-label` / 可见性 / 尺寸 | `TITLE_LAYERS`（5 层） |
| `【S3】` | **正文 3 层各层命中情况** + 所有可编辑区的面积排行（`pickLargest` 在跟谁比）、`isTitleish` 会不会误杀 | `BODY_LAYERS`（3 层）/ `isTitleish()` / `pickLargest()` |
| `【S4】` | **文件输入 3 层命中情况** + 每个 file input 的 `accept` / `multiple` / 所在容器（回答「一页几个 file input」） | `FILE_LAYERS`（3 层） |
| `【S5】` | **话题下拉 3 层命中情况**（打 `#` 之前通常是空的——这段证明「真的没有」） | `SUGGEST_LAYERS`（3 层） |
| `【S6】` | 候选元素明细：所有可编辑区 / 文本输入框 / file input / 列表容器的完整属性，外加 `imageSummary`（图片 src 是 `blob:` / `data:` / `http` 各几张）。分层猜错时靠这段定位 | 全部五组 |
| `【S7】` | **缩略图三层各能数到几张**（回读「图片真的进去了吗」的判据在真机上成不成立） | `countThumbnails()`（3 层） |
| `【S8】` | 用户操作期间冒出来的**联想下拉容器**（选择器 / 条目数 / 前 5 个条目 / 命中了 SUGGEST 哪一层）；用户 focus/input 记录；正文区文本变化与 chip 数；**上传相关网络请求**（URL / 方法 / 请求头名 / 负载形态） | `applyTopics()` / `fillImages()` / 上传接口形态 |
| `【S9】` | 完整报告对象（上面所有段的并集 + 90 秒窗口内的网络全量） | — |

### 3.2 X（`probe-x-publish.js`）

| 输出段 | 回答的问题 | 对应 `content-x.js` 的哪一段 |
|---|---|---|
| `【S1】` | `/compose/post` 的登录态判定依据；未登录时发布页长什么样（命中的登录层 + 页面文案前缀）；`execCommand` / `queryCommandSupported` / `DataTransfer` / `ClipboardEvent` 在不在（**能力留档**——2026-11-15 已证明这些路径全都不可靠，见 §3.3）；cookie 名字 | `detectLogin()` / `LOGIN_LAYERS` |
| `【S2】` | **composer 4 层命中情况**：`data-testid=tweetTextarea_0` / `[role=textbox]` / `[aria-label]` / `.public-DraftEditor-content` 哪一层是赢家；`matchCount`（页面上有几个可编辑区）；命中元素的 `aria-label` / `role` / `spellcheck` / DraftJS 标记 | `BODY_LAYERS`（4 层） |
| `【S3】` | **文件输入 3 层命中情况** + 每个 file input 的 `data-testid` / `accept` / `multiple` / 所在卡片（回答「时间线里是不是每个推文都有自己的 fileInput」） | `FILE_LAYERS`（3 层） |
| `【S4】` | **话题下拉 3 层命中情况**（打 `#` 之前通常是空的） | `SUGGEST_LAYERS`（3 层） |
| `【S5】` | **Post 按钮只读快照**（`disabled` / `aria-disabled` / `data-testid` / 是否会被 `safeClick` 拒点）+ **字数计数器候选**（`data-testid` / `role` / `aria-label` / 纯数字文本 / 当前位置）。探针只读，**没有点过任何按钮**。⚠️ 计数器候选里包含字数环（`[role="progressbar"]`）——那才是「X 认多少字」的判据，`readCharRing` 取它分三层：**L1** 先取 `[data-testid="countdown-circle"] [role="progressbar"]` 里第一个可见的（`strategy:'scoped'`，真机编目的稳定标记，20×20，**正文非空才出现**）；L1 没命中才走 **L2** 距离兜底——所有可见 `[role="progressbar"]` 里按 `|dy|` 再 `|dx|` 取离 composer 中心最近的（`strategy:'nearest'`）；两层都没中就 `strategy:null` + 明确 reason（`rings` 为空 ⇒「页面上没有可见的 [role=progressbar]」；距离最近的那个被尺寸否决 ⇒「只找到顶部加载条，字数环未渲染（正文为空？）」）。**两层都不全局取第一个**：页面顶部那条 600×3 的加载条也是 `[role="progressbar"]`，且任何一边 ≤4px 的一律不当字数环 | `isPublishControl()` / `safeClick()` 守卫；280 字上限的真实计数位置 |
| `【S6】` | 候选明细：所有可编辑区（含 DraftJS 根标记与 `data-block` 数）/ file input / 列表容器 / `imageSummary` | 全部四组 |
| `【S7】` | 缩略图三层计数（X 上传后的回读判据） | `countThumbnails()` |
| `【S8】` | 打 `#` 后冒出来的联想下拉（选择器 / 条目 / 命中层）；用户输入记录 + **每次正文变化时的计数器快照**（这段直接给出「打了 N 字后计数器显示什么」）；网络请求 | `applyTopics()`；280 字计数规则 |
| `【S9】` | 完整报告 + `writeTests`（如果跑了可选的 `window.__xProbe.writeTest()` / `hashtagTest()`，结果在这里）。`writeTests` 里每一级都带 `ring`（DOM 字数 / 环 `aria-valuenow` / 期望值 / 是否一致），汇总字段是 `ringVerdict`；判据见 §3.3 | ~~`fillBody()` 三级回退~~ **已作废**：`fillBody` 现在只回读校验、零写入（正文由官方 Web Intent 预填，见 `X_DOM_ANALYSIS.md` §四.4） |

### 3.3 X 的 `writeTests`（可选跑）答的问题

> ### ⚠️ 2026-11-15 返工更正（先读这段，再看下面的历史记录）
>
> **本节记录的「② `execCommand('insertText')` 落字，且 DraftJS 内部状态确实跟着更新」这一结论是错误的。** 原因在于**当时仅以 DOM 读回与 Post 按钮解禁作为判据**。DraftJS 的 `textContent` / `data-block` 结构属于**渲染输出**，可被外部写入污染；X 点击发布时读取的是 editor state，它并不会随之更新。Post 按钮解禁同样无效——只要框内非空就会解禁，仅能证明「非空」。
>
> **正确的判据是 X 自己的字数环**：composer 上方 `[role="progressbar"]` 的 `aria-valuenow`，映射关系为 `floor(len/280*100)`（已通过 7 个真键盘标定点确认）。改用该判据后，同一条 `execCommand` 路径从「成功」变为「DOM 里 28 字、内部仅识别 17 字（环 6）」；`textContent` 兜底情况更差——字数环根本不出现（编辑器未注册）。
>
> 结论：**程序化写入 DraftJS 的所有路径均不可靠**（合成 paste / `insertText` / `insertHTML` / 合成 `input` / `beforeinput` / `composition` / `textContent` 已全部经真机实测排除，任何一条都不要复活）。X 唯一可用的正文路径是**官方 Web Intent**（`/intent/post?text=…&hashtags=…`，由 X 自身代码预填），`content-x.js` 对正文不写入任何字节，仅做回读校验。完整记录见 [`X_DOM_ANALYSIS.md`](X_DOM_ANALYSIS.md) §四.3 / §四.4。
>
> 下方原文**按原样保留**（不作悄然修改），它们记录了当时的观测结果，仅判据选择有误；标注 `已作废` 的句子即为被字数环证伪的部分。

`content-x.js` 当时最大的未验证风险在于「`ClipboardEvent(text/html)` 能否真正落入 DraftJS 内部状态」。可选的 `window.__xProbe.writeTest()` 会逐级测试三级路径，每级记录以下信息：

- 派发动作（`dispatched` / `execResult`：`execCommand` 或 `textContent-兜底`）
- 读回字数（`readback` / `landed`）
- **X 自己的字数环**（`after.ring`：`domLen` / `ariaValueNow` / `expected` / `agree`）——**这是唯一有效的「内部状态是否同步」判据**。取法分三层：先取 `[data-testid="countdown-circle"] [role="progressbar"]`，未命中再按 `|dy|`、继而 `|dx|` 取离 composer 最近的可见 `[role="progressbar"]`，两层均未命中则 `strategy:null`；**两层均不全局取第一个**，且任意一边 ≤4px 的一律不视为字数环（页面顶部 600×3 的加载条也是 `[role="progressbar"]`；`agree` = 环读数 === `floor(len/280*100)`）
- Post 按钮是否由禁用变为可用（`after.post.enabled`）——**已作废的判据**：框内非空即解禁，仅证明「非空」。保留记录只为与历史回贴对齐
- DraftJS 块数变化（`draftBlockCount`）——粘贴走 DraftJS 的 `onPaste` 时会重建块 DOM
- 清空结果（`cleanup.empty`）
- 汇总中的 `firstWorkingLevel`：**已降级为历史字段**（其判据「Post 解禁」已被证实无效，可能指向一条实际不可靠的路径）。真实结论请看 `ringVerdict`

**三种典型结论（⚠️ 这三条全部建立在 Post 按钮信号上，是已作废的判据，保留只为留档）**：

1. ~~`① paste → DOM 有字｜Post 已可用` → 粘贴路径成立，`content-x.js` 现状即可。~~
   **已作废**——真机上 ① 读回 0 字；且「DOM 有字 + Post 可用」并不等于内部状态对。
2. ~~`① 没落上 / ② DOM 有字｜Post 仍禁用` → 粘贴被 X 的 DraftJS 吃掉，必须改落值方式
   （回退链会自己往下走，但观感差）。~~ **已作废**
3. ~~三级都 `没落上` → 选择器层级没问题但写入全废，需要新的落值方案（这是最贵的一种）。~~
   **已作废**

**现在的正确读法**（换成字数环之后，结论见
[`X_DOM_ANALYSIS.md`](X_DOM_ANALYSIS.md) §四.3 那张逐路径表）：

| `ringVerdict` 看到什么 | 结论 |
|---|---|
| 环读数 === `floor(len/280*100)` | 唯一可用的成功形态（真机上只有官方 Web Intent 预填能给出这个） |
| 环读数 < 期望（如 DOM 28 字 / 环 6） | X 内部只认一部分——`insertText` 两条变体的真机形态 |
| 环**不存在** | 编辑器压根没注册，比「不一致」更糟——`textContent` 兜底的真机形态 |

> **已答（2026-11-15 真机实测，登录账号，全程没点任何按钮、没有发布）。**
> 实际落到上面三种之外：**① 粘贴派发成功但读回 0 字、发布框结构原样不动、Post 保持禁用
> → 它不落字；② `execCommand('insertText')` 落字，而且落得干净——DraftJS 自己的
> `data-contents` / `data-block` 结构保住并重渲染、`tweetButton` 从禁用变可用。**
> 所以 `firstWorkingLevel` 是 ②，`fillBody` 的三级回退**不用改**：每级之后的回读校验
> 会让 ① 白跑一次（约 200ms）后自动落到 ②。要改的是注释——`platform-shell.js` 的
> `pasteHtml` 与 `content-x.js` 头部原来写着「粘贴是 DraftJS 唯一可靠路径」
> 「execCommand 会让内部状态与 DOM 脱节、Post 保持禁用（外部已验证）」，与实测相反，已作废。
>
> > **⚠️ 2026-11-15 返工补刀（本段最后两句已作废）**：
> > 「所以 `firstWorkingLevel` 是 ②，`fillBody` 的三级回退**不用改**」——
> > **已作废**。② 后来被 X 自己的字数环证伪（DOM 28 字 / 环 6），三级回退整条已删，
> > `fillBody` 现在零写入。上面这段的观测记录仍是真的（DOM 结构与 Post 按钮确实那样），
> > 只是判据选错了——「结构保住 + Post 解禁」证明不了「发布出去的是这份文字」。
> > `platform-shell.js` 的 `pasteHtml` 与 `content-x.js` 头部那两处注释后来又改过一次
> > （那次改动本身也已作废：三级路径整个不存在了）。
>
> **两条读这份输出时必看的坑**（详见 `X_DOM_ANALYSIS.md` §四.2）：
> ① 三级是**串联**跑的，每级之间的清场用 `execCommand('delete')`，而这一步会把 DraftJS
> 渲染出来的块结构**抹掉**——所以串联跑里 ②③ 的 innerHTML 形状不可信，会让人误判成
> 「DOM 有字但内部状态没更新」。定论是把 ② 单独拿到**新加载的完好发布框**上复跑得到的。
> ② 一次 `execCommand('delete')` **不一定删干净**（实测留下过比插入内容更长的残串），
> 清场要读到空为止。
>
> > **⚠️ 2026-11-15 返工再补一刀**：上面第 ① 条教训写得还不够狠。真机复测证明
> > 「新加载的页面单独跑」+「Post 解禁」+「innerHTML 形状完好」**三样全过，
> > 内部状态照样是坏的**（§四.3）。唯一靠得住的判据是 **X 自己的字数环**。
>
> **顺带一条没答的**：整轮里 `tweetButtonInline` **始终**是禁用态，即使 `tweetButton`
> 已解禁。「解禁信号该读哪个按钮」仍未定，别只看一个。

---

## 四、回贴之后，主控会做什么

1. **逐段核对答案**：将 `【S2】`~`【S5】` 的 `winner.name` 与 `docs/XHS_DOM_ANALYSIS.md` §三 / `docs/X_DOM_ANALYSIS.md` §三 的分层表对齐。赢家落在第 1 层表示语义层猜对了；若落在第 3/4/5 层，说明前面的语义层与真机不符。
2. **更新选择器**：仅修改 `plugin/content/content-xhs.js` / `plugin/content/content-x.js` 中的分层定义，并同步更新 `docs/XHS_DOM_ANALYSIS.md` / `docs/X_DOM_ANALYSIS.md` 的「真机待验」状态表。（小红书与 X 的这一轮**已经走完**：选择器已按回贴完成修改，X 还额外返工了一次——正文路径改为 Web Intent 预填 + 回读校验，判据换为字数环。此条保留供**下一轮**探针参考。）
3. **同步探针**：修改内容脚本的分层定义后，必须同步更新对应探针中逐字复制的副本（见下节），否则下次探针回答的将不是线上代码所问的问题。
4. **补充测试**：将真机结论固化为 `tests/t_platform_content.js` / `tests/e2e/verify23.js` 的断言。
5. **向你回报**：说明「需要修改哪些层、改完后如何复验」，再共同决定是否运行第二轮。

---

## 五、红线与已知限制

### 红线（探针确实这么写的）

- **不点击任何按钮**：两个探针内没有任何 `click()` 调用。X 探针的 `writeTest()` 仅读取 Post 按钮的 `disabled` / `aria-disabled` 和字数环的 `aria-valuenow`，绝不触发点击。
- **不提交、不发布**：探针不会主动发出任何发布相关的 fetch/XHR 请求。
- **不改你的草稿**：`writeTest()` / `hashtagTest()` 在 composer 非空时**拒绝运行**。
- **不留痕迹**：运行结束后还原 `fetch` / `XMLHttpRequest` 的猴补丁。
- **不泄敏感信息**：网络请求仅记录 URL / 方法 / 请求头**名称** / 负载形态；cookie / authorization / token 一律记为 `<redacted>`；`document.cookie` 仅记录**名称**，不记录值。

### 已知限制

1. **控制台无法读取插件的全局变量。** DevTools 控制台运行在页面**主世界**，而 content script 运行在**隔离世界**——因此在控制台中输入 `globalThis.__pubkitXhs` 会返回 `undefined`。探针为此**自带一份从内容脚本逐字复制的分层定义**，自行判定「哪一层命中」。`docs/XHS_DOM_ANALYSIS.md` / `docs/X_DOM_ANALYSIS.md` 旧复核清单中「DevTools 里确认 `globalThis.__pubkitXhs.state`」一项**实际不可靠**，已改为依据探针输出核对。
2. **探针的分层定义可能与内容脚本发生漂移。** 修改其中一处时，必须同步更新另一处（两个探针文件头部均已注明）。
3. **上传的网络请求需实际触发上传才能捕获。** 探针不会替你上传；只有当你本人点击上传后，`【S8】` 中才会出现上传接口的形态。
4. **X 的字数环已完成标定，面板数字尚未切换。** 2026-11-15 返工为 X 确立了精确判据：字数环 `[role="progressbar"]` 的 `aria-valuenow` ≈ `floor(len/280*100)`（已通过 7 个真键盘标定点确认，见 `X_DOM_ANALYSIS.md` §四.3）。面板的超长提示**目前仍按 `text.length` 计算**，与 X 自身的计数口径（URL 恒占 23、CJK 记 2、emoji 记 2）本就存在差异；因此可能出现「面板提示未超长，但 X 侧仍判定超限」的情况，面板提示仅作**保守下限**。暂未将面板数字替换为环读数的原因在于：字数环仅在 composer 挂载后才会出现，而面板需要在填入**之前**即给出超限提示。该项留作后续优化选项（`X_DOM_ANALYSIS.md` §六 第 5 条）。
5. **反自动化风险**：探针仅在登录态下读取 DOM，不做高频操作；可选的 `writeTest()` 最多写入 3 次、每次仅几个字符。但仍建议跑完即关闭控制台，避免循环重跑。

---

## 六、相关文件

| 文件 | 作用 |
|---|---|
| `tools/probe-xhs-publish.js` | 小红书探针（v2，本次重写） |
| `tools/probe-x-publish.js` | X 探针（v1，2026-11-15 返工后给 `writeTest()` 加了字数环读数；写操作部分已降级为历史留档，见 §3.3 顶部） |
| `docs/XHS_DOM_ANALYSIS.md` | 小红书选择器分层真相 + 真机待验项（待核对项已指向探针输出段） |
| `docs/X_DOM_ANALYSIS.md` | X 选择器分层真相 + 真机待验项（同上）；**X 返工的权威记录在 §四.3 / §四.4** |
| `docs/DOM_ANALYSIS.md` | 微信真机结论（已核对，本次不动） |
| `内部设计记录（未随公开导出提供）` §4 | 小红书探针最初要回答的 7 个问题 |
