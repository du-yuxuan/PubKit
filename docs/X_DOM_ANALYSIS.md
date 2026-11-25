# X（Twitter）DOM 分析（PubKit G4）

> **本文档描述的是 PubKit 新写的内容脚本 `plugin/content/content-x.js` 实际依赖的选择器分层，
> 以及哪些结论只经过假页验证、哪些已经在真机上量到、哪些仍待真机复核。**
>
> - 调研时间：2026-11-14（G4 融合执行，只假页）；**2026-11-15 真机探针**（`tools/probe-x-publish.js`，已登录账号下观测）；**2026-11-15 真机返工**（Web Intent 路径 + 字数环标定，见 §四.3）；**2026-11-17 真机复跑**（整链投递 + 只读验证，两轮共修掉四个假阴性/竞争，见 §四.5）
> - 工具：假页（`tests/e2e/verify23.js` + `tests/t_platform_content.js`）+ **真机探针**（只读结构快照 + 一次可选的「写测试字符 → 读回 → 清空」，**没有点击任何按钮、没有发布任何内容**）+ **真机 Web Intent 实测**（只观测 X 自己的预填结果，不发布）+ **真机整链投递**（CLI → native host → SW → 内容脚本，**停在发布前**，只读验证）
> - 账号：真机探针用了**已登录**的 X 账号（只读 + 写测试字符后清空，不发布）；假页与单测无账号
> - 匹配范围：`https://x.com/*`
> - 真相源：`plugin/content/content-x.js`（平台知识）+ `plugin/content/platform-shell.js`（无平台知识的公共层）
> - **真机核对工具**：`tools/probe-x-publish.js`（v1）。怎么跑、回贴什么、每段输出答什么问题，
>   见 `docs/REAL_DOM_PROBE.md`；本文 §七 有一一对应表。
> - **本次真机测量的原始工件**（四个落盘输出文件，本文里每个数字都能在里面对上）见 §八。
>
> ## ⚠️ 2026-11-17 返工：三个「假阴性/竞争」，把正常的预填补判成失败
>
> 2026-11-17 用 CLI 整链投递真稿复跑，发现 **Web Intent 预填本身一直是好的**，
> 但插件有三个自己的问题让它看起来是坏的（完整记录见 §四.5）：
>
> 1. **换行守卫假阴性**（作废旧结论）：`fillBody` 用 `wantLines === gotLines`
>    严格比较换行条数。X 的 DraftJS 每个段落一个块，`innerText` 在块界会多插
>    换行——同一篇稿期望 18 个换行、读回 27 个，**段落其实完好**。于是正常
>    预填补判成失配 → `needsManual` → `fillSlot` 提前返回，**图片上传整段没跑到**。
>    （真机上图片从来没上传成功过，全是这个假阴性连累的。）
> 2. **竞争防错了位置**：`fillBody` 里那段「等预填」的轮询在 `pickLayered` 这道
>    **门的下游**，而门只跑一次。SW 开页后立刻写槽、X 的 composer 是客户端渲染，
>    首读连框都没找到 → 「页面上找不到：发布正文框」的硬失败。等待已挪进门里。
> 3. **标题在正文里出现 3 次**：`htmlToPlainText` 只删 `<script>/<style>`，不删
>    `<head>/<title>`，`<head><title>` 的文字漏进纯文本；`composeText` 又为 X 把
>    显式标题前插为首行 → 1（前插）+ 2（h1 + head/title）= 3。
>
> 三条都已修（§四.5 有「哪条旧结论作废、新结论是什么、依据是哪次实测」）。
>
> ## ⚠️ 2026-11-17 返工（第二轮）：图片上传的「固定睡眠」假阴性
>
> 修完上面三条、图片上传第一次真的在发布框里落地之后，暴露出第四个插件自己的
> 问题（完整记录见 §四.5 第 4 条）：`fillImages` 上传完只固定睡 `320ms` 就回读
> 缩略图，而 X 的缩略图是「读文件 → 重编码 → 上传 → 出 blob 图」一整条异步流水线
> 的产物，**实测是秒级（约 3 秒），不是 320ms**。于是上传成功也被判成「图片没落稳：上传前 0 张、
> 上传后 0 张」，面板「填入失败，可重试」——而同一个发布框里
> `[data-testid="attachments"]`、2304×1728 的 blob 缩略图、Remove media 按钮全都在。
> 固定睡眠已换成有界轮询（50 × 100ms，等到就返回）。
>
> ## ⚠️ 2026-11-15 返工：正文填入路径整个换掉了
>
> 本文档 §四 在 2026-11-15 之前写的是「`execCommand('insertText')` 能落上、内部状态确实更新」。
> **那个结论是错的**，错因与更正见 §四.3。现在的正文路径是**官方 Web Intent**
> （`https://x.com/intent/post?text=…&hashtags=…`，由 X 自己的代码预填），
> `content-x.js` 对正文**一次都不写**，只做回读校验。旧结论按原样保留在 §四.1/§四.2，
> 没有悄悄改掉——它错在哪、当时为什么会那么判断，写在那里供以后复核的人对照。
>
> ## 验证状态总览
>
> 三档口径与 `docs/XHS_DOM_ANALYSIS.md` 完全一致：
> **真机已验证**（真机上量到的）/ **假页验证通过**（只在自建假页 + jsdom 里过）/
> **真机待验**（还没量到，别当结论用）。
>
> | 结论 | 状态 |
> |---|---|
> | 发布页 URL `https://x.com/compose/post` **直接落在 composer**（页面标题 `Home / X`），没有 tab / URL 参数陷阱 | **真机已验证**（2026-11-15 探针）：不像小红书那样必须带 `?target=image` |
> | `BODY_LAYERS` **四层全部命中同一个元素**：`data-testid="tweetTextarea_0"`、`class="notranslate public-DraftEditor-content"`、`contenteditable="true"`、`role="textbox"`、`aria-label="Post text"`、盒 516×96；**第 1 层 `语义·composer 可编辑框` 胜出** | **真机已验证**（探针 `bodyLayers`） |
> | 全页可见 `contenteditable` 共 **2 个**（`editablesAll: {total:2, visible:2}`） | **真机已验证**（数量）；「多个 composer 时 `pickLargest` 会不会选错」仍 **真机待验**——另一个可编辑区是什么、面积多少，探针只给了总数 |
> | `FILE_LAYERS` 第 1 层命中（`matchCount:2 / visibleCount:2`），第 2 层 `class*=upload/media` **0 命中**，第 3 层命中（2/2）；**第 1 层 `语义·图片文件输入` 胜出** | **真机已验证**（探针 `fileLayers`）；`fileInputsAll: 2`，所以「页面唯一 file input」这条假设在 compose 页就已不成立 |
> | `LOGIN_LAYERS` **两层都 0 命中** + `loginTextSeen:false` → 已登录，没有登录墙 | **真机已验证**（仅「已登录」这一侧；未登录时长什么样仍 **真机待验**） |
> | X 的 composer **确实是 DraftJS**：`[data-contents="true"]`=2、`.DraftEditor-root`=2、`.notranslate`=2、`[data-block="true"]`=2、`[data-offset-key]`=6 | **真机已验证**（探针 `draftSignals`） |
> | 发布控件真实存在：`[data-testid="tweetButton"]`=1、`[data-testid="tweetButtonInline"]`=1、`button[type="submit"]`=0 → **红线 denylist 覆盖真实 Post 按钮** | **真机已验证**（探针 `publishControls`，**只读快照，没有点过**） |
> | 程序化写入 DraftJS（合成 paste / `execCommand('insertText')` / `insertHTML` / 合成 `input` / `beforeinput` / `composition` / `textContent`）**全部不可靠**：DOM 读回正确，X 发布时用的是另一份内部状态 | **真机已验证**（2026-11-15 返工，多条结论各多次观测）——见 §四.3 |
> | X 自己的字数环（`[role="progressbar"]` 的 `aria-valuenow`）映射 = `floor(len/280*100)`（7 个真键盘标定点） | **真机已验证**（2026-11-15 返工）——见 §四.3 |
> | **官方 Web Intent 是唯一可用的正文路径**：`/intent/post?text=…&hashtags=…` 由 X 自己的代码预填，内部状态天然正确 | **真机已验证**（2026-11-15 返工，9 组用例）——见 §四.4 |
> | 图片上传机制（页面侧 `new DataTransfer()` → `input.files` → dispatch `change`）在 intent 预填页上可用 | **真机已验证**（2026-11-15 返工）——见 §五.2 |
> | 「超长不静默截断」（300 字原样填入 + 面板「超长，需你精简或拆条」） | **假页验证通过**（`verify23.js` ④组）+ **真机已验证**（intent 预填不截断，见 §四.4 的 278 字用例） |
> | 「只填不发」红线（Post 键点击计数恒 0） | **假页验证通过**（③④⑤⑥组都断言计数 = 0）+ **真机探针同样没点过任何按钮**（只读 Post 的 `disabled` / `aria-disabled`） |
> | 多段正文的读回**换行数会多于期望**（DraftJS 每段一块，`innerText` 在块界多插换行）：实测期望 18 / 读回 27，而段落完好 → 「换行条数相等」**不能**当判据 | **真机已验证**（2026-11-17 复跑）——旧结论已作废，见 §四.5 |
> | 段落结构判据 = 按块界归一的逐块比（`blocksOf` / `blocksEqual`）：同时抓住「段落丢失 / 压平 / 拆碎 / 顺序错」，且对块界多插换行与行尾空格免疫 | **真机已验证**（2026-11-17 复跑：块级 10/10、逐块相同）+ **假页验证通过**（X5 对照组 + 4 个变异组） |
> | SW 写槽与 X 渲染 composer 之间存在竞争：槽先到时 `pickLayered` 这道门必须自己等（`awaitLayered`） | **真机已验证**（2026-11-17 复跑：竞争真的发生过一次，receipt「页面上找不到：发布正文框」；等待挪进门里后复跑通过） |
> | `<head>/<title>/<!doctype>/注释` 会在 `htmlToPlainText` 里漏进纯文本（标题因此出现 3 次）；标题已写在正文首行时不再前插 | **真机已验证**（2026-11-17 复跑：修之前标题出现 3 次，修好后 1 次） |
> | 缩略图是**异步流水线的产物**，不是 change 的同一帧：上传后秒级（两次只读观测分别落在 ≤2.8s / ≤3.3s 的窗口内）才长出 blob 图 → 固定睡眠（`320ms`）必然把成功上传判成失败 | **真机已验证**（2026-11-17 第二轮复跑：固定睡眠时面板报「上传前 0 张、上传后 0 张」，而同一发布框里 `[data-testid="attachments"]` / blob 缩略图 2304×1728 / Remove media 按钮都在）——旧结论已作废，见 §四.5 第 4 条 |
> | 缩略图等待 = 有界轮询（`awaitThumbnails`，50 × 100ms，等到就返回），增量判据不变 | **假页验证通过**（F3：缩略图迟到 2.5 秒仍判填好）+ **真机待验**（第二轮返工后尚未复跑） |
> | 真机上填完能否直接点 Post 发出去 | **真机待验**（需要登录态，G4 明确不做；这一步只能由人完成） |

---

## 一、平台契约（不是猜的，来自真相源）

`plugin/background/platform-adapters.js` 的 `PLATFORM_TABLE` 是 X 侧的唯一契约。

| 字段 | 值 | 对填写的影响 |
|---|---|---|
| `url` | `https://x.com/compose/post` | **只给「不带正文」的开页用**（popup 的「打开发布页」按钮、`t_pubkit_skill.js` 的镜像比对都认它）。**真机已验证**（2026-11-15）：这个 URL 直接落在 composer，页面标题 `Home / X`，没有 tab / 参数陷阱（小红书那边必须 `?target=image`）。**带正文的稿件不走它**——走 `routeForPlatform` 现拼的 Web Intent（见下一行） |
| `url`（intent 形态） | `https://x.com/intent/post?text=…&hashtags=…` | 由 service worker 开页时经 `routeForPlatform(platform, {text, tags, autoInject})` 现拼（`xIntentUrl`）。**真机已验证**（2026-11-15 返工，9 组用例，见 §四.4）。手动模式（`autoInject:false` / `'manual'`）与「调用方没给正文」时退回上一行的 compose/post |
| `titleLimit` | `0` | **平台没有独立标题字段**。`composeText` 把作者显式给的 `payload.title` 折进正文首行（`title + '\n\n' + text`；无标题不加空行），只认显式 title、不走标题推导链 |
| `bodyMode` | `plainText` | 正文吃纯文本 + 换行 |
| `textLimit` | `280` | 超过 280 字面板报「超长，需你精简或拆条」，**不截断**（intent 的 `text` 参数也原样放，见 §四.4） |
| `imageLimit` | `4` | 多出的图片不填，面板说明多出几张 |
| `topicMode` | `inline` | **2026-11-15 返工后**：话题经 intent 的 `hashtags` 参数交给 X 自己展开（发布框末尾出现 `#科技 #AI `，真机实测），内容脚本**不再**往正文里写 `#tag `、也不再点联想下拉；`applyTopics` 只做校验（这个话题在不在框里）。正文里已有的 `#话题` 不会被重复塞进 `hashtags`（适配层 `xHashtagParam`） |

因为 `titleLimit === 0`，`composeText` 返回的 `title` 是空串，
内容脚本**不会**去找一个不存在的标题输入框——X 脚本里也根本没有标题层。

---

## 二、选择器分层总策略

四组元素各自一条分层链，从上到下依次尝试，命中即停；每层带 `{name, why, sel|find}`，
命中层名进面板详情、`data-pubkit-body-layer` / `data-pubkit-file-layer` 属性和
`globalThis.__pubkitX.picks`。

| 组 | 层数 | 设计意图 |
|---|---|---|
| 正文 composer | 4 | 先语义（contenteditable + role=textbox/aria-label、`data-testid^=tweetTextarea`），再 DraftJS 类名，最后全页最大可编辑区 |
| 图片文件输入 | 3 | 先 `data-testid=fileInput` / `accept*=image`（按「最大可见 dialog」挑），再类名，最后页面唯一 file input |
| 话题联想下拉 | 2 | `role=listbox` / `data-testid*="hashtag"` / suggest，再 dropdown 类名。（第 3 层「可见且带候选项的列表」已于 2026-11-15 删除，理由见 §三.3） |
| 登录态 | 2 + URL + 页面文案 | URL 命中 `/i/flow/login`、`loginButton`、login 容器、或页面出现 Log in/Sign up |

2026-11-15 真机结果按组记在 §三 各小节末尾（哪层胜出、哪层落空），
正文填入路径的真机结果在 §四（**2026-11-15 返工后：Web Intent 预填 + 回读校验，
不再有三级回退**）。

---

## 三、各组分层明细

### 3.1 正文 composer（4 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·composer 可编辑框` | 可见 `[contenteditable="true"][role="textbox"]` 或 `[contenteditable="true"][aria-label]`，`pickLargest` 取最大 |
| 2 | `语义·tweetTextarea 容器内` | `[data-testid^="tweetTextarea"]`（含 `tweetTextarea_0`）容器内的 `[contenteditable="true"]` |
| 3 | `类名·DraftJS 编辑器` | `.public-DraftEditor-content[contenteditable="true"]` / `[class*="DraftEditor-content" i]`，取最大 |
| 4 | `结构·发布表单里最大的可编辑区` | 全页可见 `[contenteditable="true"]` 取最大 |

X 的正文区**没有标题框可排除**，所以不跑 `isTitleish` 过滤（小红书那边要跑）。

**真机结果（2026-11-15，探针 `bodyLayers`）：四层全部命中，而且命中的是同一个元素**——
`data-testid="tweetTextarea_0"`、`class="notranslate public-DraftEditor-content"`、
`contenteditable="true"`、`role="textbox"`、`aria-label="Post text"`、盒 516×96。
第 1 层胜出，与设计意图一致；第 2/3 层虽然同样命中（真机的 `data-testid` 前缀与
DraftJS 类名都跟推断一致），但在真机上是冗余保险，不是主力。
全页可见 `contenteditable` 共 2 个（`editablesAll: {total:2, visible:2}`），
所以这次「最大的可编辑区就是发布框」没有抢戏；但第二个是什么、面积多少探针没记，
§六 第 1 条因此保留。

### 3.2 图片文件输入（3 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·图片文件输入` | `input[data-testid="fileInput"], input[type="file"][accept*="image"]`，**候选取「祖先里最近的 `[role=dialog]` 面积最大」的那个**（没有 dialog 或面积都是 0 时退回文档顺序第一个） |
| 2 | `类名·上传文件输入` | `input[type="file"][class*="upload" i], [class*="media" i]` |
| 3 | `结构·页面里唯一的文件输入` | 第一个可见 file input；都不可见就返回第一个 |

写入同小红书：`DataTransfer` → `input.files` → dispatch `change`；
本地路径走 service worker 的 `fetchImage`，远程 URL 直接 `fetch` → blob。
上限 4 张，多出的不填并进 `notes`。

**真机结果（2026-11-15，探针 `fileLayers`）：第 1 层胜出**，`matchCount:2 / visibleCount:2`，
选中的元素带 `data-testid="fileInput"`；第 2 层（`class*=upload` / `media`）**0 命中**，
第 3 层（`input[type=file]`）命中 2 个。`fileInputsAll: 2`——
compose 页上就有两个 file input，所以第 3 层那句「页面唯一的文件输入」在这个页面已经不成立，
真值靠第 1 层的 `data-testid` 顶着。

**两个 fileInput 与 dialog（2026-11-15 只读观测，返工期复核确认）**：
两个 `input[data-testid="fileInput"]` 分属两个 `[role="dialog"]`——
dialog A 盒 `[0,0,1282,0]`（高度 0，背后那条内联发布框）、
dialog B 盒 `[341,38,600,289]`（真正的发布框）。accept 一样、都 multiple、
box 都 0×0，`shell.isVisible` 对两个都返回 true（**所以 L1 不能拿 isVisible 当门**，
得用 `getBoundingClientRect` 的 `width*height > 0` + 面积比较）。
**必须取 dialog B 里那个**——`content-x.js` 的 `FILE_SEL` + `nearestDialog` + `dialogArea`
就是干这个的，`t_platform_content.js` 第 16 组 G1/G2/G3 把「选 B」和两条退回路径都钉住了。

**上传链路本身（2026-11-15 返工期真机验证通过，机制不用改）**：
在 intent 预填页面上，用**插件自己的机制**（页面侧 `new DataTransfer()` →
`input.files = dt.files` → dispatch `change`）：

- `setOk:true`，X 接住了（处理完后 X 会把 input 清空，`files.length` 变 0，这是正常的）；
- 缩略图出现：`countThumbnails` 的 **L3 `img[src^="blob:"]` = 1**；
  L1、L2 都是 0（X 用哈希类名，没有 media/preview/thumb 字面类名）；
- 移除按钮：`aria-label="Remove media"`，点掉后 L3 归 0。

所以缩略图回读的判据只能是**增量**（`count >= before + files.length`）：
框里本来就有图（用户草稿、或同一份槽填了两次）时，绝对计数必然假成功。
这一对判据由 `t_platform_content.js` 第 15 组 F1/F2 钉住。

### 3.3 话题联想下拉（2 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·话题候选列表` | `[role="listbox"], [data-testid*="hashtag" i], [class*="suggest" i]` |
| 2 | `类名·下拉菜单` | `[class*="dropdown" i], [class*="popover" i]` |
| ~~3~~ | ~~`结构·页面里的候选列表`~~ | **2026-11-15 已删除**：这一层在**空发布框、一个字都没写**的时候就命中右侧栏「推荐关注」（`ul[role=list]` + 3 个 `li[role=listitem]`，348×196），`findSuggestion` 永远返回它的第一个人——点它可能导航走、可能点到 Follow。对话题联想**零区分度** |

**2026-11-15 返工后，X 的主路径不再调用这一组**：话题由 intent 的 `hashtags` 参数
交给 X 自己展开，`applyTopics` 只做校验（这个话题在不在框里）。
`SUGGEST_LAYERS` / `findSuggestion` / `suggestionMatches` 全部保留——
它们是防「点错列表」的闸门（尤其是那道文字核对），将来 X 真加了联想下拉还用得上，
`t_platform_content.js` 第 13 组仍在直接测它们。

**真机结果**：观察探针（零点击，只输入 + 读 DOM）扫了五个时点
（空框 / 写完正文 / 输入 `#AI` / 输入 `#AI` 加空格 / 话题后继续写字），
**没有任何联想下拉出现过**，前两层选择器一次都没命中。
另外真机实测 `hashtags=科技,AI` 展开时也没有弹下拉——`#科技 #AI ` 直接以纯文本落在正文末尾。

### 3.4 登录态识别（不登录，只识别）

- URL：`/i/flow/login`、`/login`、`/signup`
- `语义·登录遮罩`：`[data-testid="loginButton"]`、login+modal 容器、二维码容器
- `类名·登录面板`：带 login / signin 类名的容器
- 页面文案：`/(log in|sign up|sign in|登录|注册)/i`（限 4000 字内，避免误扫长文）

判定：URL 命中 → 直接登录态；否则要「命中登录层」**且**（composer 不存在
**或** 登录层盖住 ≥50% 视口）才算。命中后面板只显示
「请先登录 X，然后刷新本页」+ 关掉填入按钮，**不填、不登录**。

**真机结果（2026-11-15，探针 `loginLayers`）：两层都 0 命中**（`loginButton` / login 容器 /
二维码 / login 类名全无），`loginTextSeen:false`，`textHead` 里是已登录的时间线与账号菜单
而不是登录页 → 与「已登录、没有登录墙」一致。**只验了已登录这一侧**；
退出登录后发布页长什么样、未登录判定走哪条，仍 **真机待验**。

### 3.5 发布框周围的功能控件（2026-11-15 真机只读编目）

> **本节只回答「发布框周围有哪些控件、长什么样、安不安全」，不写任何插件代码。**
> 方法：已登录的 X 账号下，对 `/compose/post`、`/intent/post`（空 + `?text=` 预填）、
> `/compose/post?text=`、`/home` 内联发布框拍**只读 DOM 快照**。
> **没有点击任何按钮、没有 `dispatchEvent`、没有改任何输入框的值、没有发布。**
> 控件的用途只靠文案 / `aria-label` / `data-testid` / `role` / class / SVG path / 周围文本判断；
> 点开才知道的一律标 `UNKNOWN`，没有为了知道它而点。
>
> 原始工件见本节末尾 §3.5.6；`isVisible` 用的是 `platform-shell.js:67-86` 的逐字复制实现。
> 本轮视口宽 1296；工具栏是 `ScrollSnap` 横向列表，7 项全部可见，两个滚动箭头都 `disabled`。
> 窄视口下部分按钮可能滚出可视区（ScrollSnap 结构推断，未验），所以**不要用坐标定位**。

#### 3.5.1 工具栏内（`[data-testid="toolBar"]`，7 项 + 滚动箭头）

> 工具栏结构：`div[data-testid="toolBar"]`（568×48，位置 364,272）里是
> `nav[role="navigation"]`（含 `[data-testid="ScrollSnap-prevButtonWrapper"]`、
> `[data-testid="ScrollSnap-List"][role="tablist"]`、`[data-testid="ScrollSnap-nextButtonWrapper"]`）
> + 右端一组（`addButton` / `countdown-circle` / `tweetButton`）。
> `ScrollSnap-List` 的每一项是 `div[role="presentation"]`，项内再包一层 button。
> X 的 class 是 CSS-in-JS 哈希（`css-g5y9jx r-...`），跨构建会变，**不单独当选择器**；
> 所以下面三层是「语义 testid → 语义 aria-label/文案 → 结构位置」，class 只作人工核对线索。

| # | 控件名（页面原文） | DOM 特征（3 层候选，语义优先） | 类型 | 安全定性 | 回读判据 | 依赖 / 前置 |
|---|---|---|---|---|---|---|
| 1 | `Add photos or video`（`aria-label`，无可见文字） | ① `button[aria-label="Add photos or video"]`<br>② `button[aria-haspopup="menu"][aria-expanded="false"]`（toolBar 内第 1 项；`Add emoji` 也带 `aria-haspopup="menu"`，不能只靠这个）<br>③ `[data-testid="toolBar"] [data-testid="ScrollSnap-List"] > div[role="presentation"]:nth-of-type(1) button`；同一项里紧挨着 `input[data-testid="fileInput"]` | 按钮（+ 隐藏 file input） | `CONFIG` | 走隐藏 `input[data-testid="fileInput"]`（§3.2）→ `img[src^="blob:"]` 增量；X 处理完会清空 `input.files`，不能拿 `files.length` 当回读 | 登录态；正文非必需（X 允许纯媒体帖，本轮未验）；图片上限 4（插件契约） |
| 2 | `Add a GIF` | ① `[data-testid="gifSearchButton"]`<br>② `button[aria-label="Add a GIF"]`<br>③ `[data-testid="toolBar"] [data-testid="ScrollSnap-List"] > div[role="presentation"]:nth-of-type(2) button` | 按钮（打开 GIF 搜索） | `CONFIG` | **未验**（点开后的搜索框/结果 DOM 不在快照里） | 登录态；正文非必需（未验） |
| 3 | `Add poll` | ① `[data-testid="createPollButton"]`<br>② `button[aria-label="Add poll"]`<br>③ `[data-testid="toolBar"] [data-testid="ScrollSnap-List"] > div[role="presentation"]:nth-of-type(3) button` | 按钮（打开投票编辑器） | `CONFIG` | **未验**（投票选项输入框未渲染） | 登录态；正文非必需（未验） |
| 4 | `Add emoji` | ① `button[aria-label="Add emoji"]`<br>② `button[aria-haspopup="menu"]` + toolBar 第 4 项（`aria-expanded` 是 `null`，不是 `false`）<br>③ `[data-testid="toolBar"] [data-testid="ScrollSnap-List"] > div[role="presentation"]:nth-of-type(4) button` | 按钮（打开 emoji picker） | `CONFIG` | **未验**（picker 未渲染） | 登录态；正文非必需（未验） |
| 5 | `Schedule post` | ① `[data-testid="scheduleOption"]`<br>② `button[aria-label="Schedule post"]`<br>③ `[data-testid="toolBar"] [data-testid="ScrollSnap-List"] > div[role="presentation"]:nth-of-type(5) button` | 按钮（打开定时设置） | **`RISKY`**（用户已决定：可以配，但插件必须有二次确认） | **未验**（日期/时间选择器未渲染） | 登录态；是否要求正文非空未验 |
| 6 | `Tag location` | ① `[data-testid="geoButton"]`<br>② `button[aria-label="Tag location"]`<br>③ `[data-testid="toolBar"] [data-testid="ScrollSnap-List"] > div[role="presentation"]:nth-of-type(6) button` | 按钮（打开地点选择） | `CONFIG` | **未验**（本账号下 `disabled=true / aria-disabled=true`，点不了） | 登录态；需要账号/设置启用位置；**本账号下禁用** |
| 7 | `Content disclosure` | ① `[data-testid="contentDisclosureButton"]`<br>② `button[aria-label="Content disclosure"]`<br>③ `[data-testid="toolBar"] [data-testid="ScrollSnap-List"] > div[role="presentation"]:nth-of-type(7) button` | 按钮（内容披露/敏感内容设置，推断） | `CONFIG`（推断） | **未验**（选项未渲染） | 登录态；正文非必需（未验） |
| 8 | `Previous` / `Next`（滚动箭头） | ① `[data-testid="ScrollSnap-prevButtonWrapper"] button` / `[data-testid="ScrollSnap-nextButtonWrapper"] button`<br>② `button[aria-label="Previous"]` / `button[aria-label="Next"]`<br>③ `[data-testid="toolBar"]` 左右两端 | 按钮（滚动工具栏） | `CONFIG`（只滚动，不改变内容） | 不需要 | 工具栏溢出时才启用；当前宽度下两个都 `disabled=true` |

这些按钮**都没有原生 `title` 属性**；可访问名在 `aria-label`（`Drafts` 是可见文字 `Drafts`）。
所以「tooltip」只能从 `aria-label` / 可见文案读，不能靠 `title` 找。

**SVG 特征**（所有按钮的 SVG 都是 `viewBox="0 0 24 24"`、`aria-hidden="true"`；不能单独当选择器，
但可以用来人工区分同名按钮）：`Add photos or video` 是 2 条 path 的图片图标（首条
`M15 7c1.105 0 2 .895 2 2s-.895 2-2 2...`）；`Add emoji` 是 2 条 path 的笑脸
（首条 `M8.688 13.453...`）；`Everyone can reply` 是 1 条 path 的地球
（`M12 1.75C6.34 1.75 1.75 6.34 1.75 12...`）；`Add post` 是加号
（`M11 11V4h2v7h7v2h-7v7h-2v-7H4v-2h7z`）；`Close` 是 X
（`M10.59 12L4.54 5.96...`）；`Previous` / `Next` 是箭头（`M7.414 13...` / `M12.957 4.54...`）。
其余带 testid 的按钮（GIF / Poll / Schedule / Location / Content disclosure）的完整 path
见工件 `x-aux-01.txt` 的 `controls[].svg.paths`。

#### 3.5.2 工具栏外 / 条件控件 / 指示器

| # | 控件名（页面原文） | DOM 特征（3 层候选，语义优先） | 类型 | 安全定性 | 回读判据 | 依赖 / 前置 |
|---|---|---|---|---|---|---|
| 9 | `Everyone can reply`（`aria-label` 与可见文字相同） | ① `button[aria-label="Everyone can reply"]`（限定在 composer 容器内）<br>② `button[aria-label*="reply" i]`（同样限定 composer 容器，避免命中时间线推文的 Reply）<br>③ 结构：composer footer（`[data-testid="toolBar"]` 往上 3 层的 568×105 容器）第一行、`[data-testid="toolBar"]` **之外**的唯一 reply 按钮 | 按钮（回复限制设置） | `CONFIG` | **未验**（按钮文案/`aria-label` 是否随选项变化未验） | 登录态；空框也有（dialog 内可见；inline 未聚焦时隐藏，见 §3.5.3 Q4） |
| 10 | `Add post` | ① `[data-testid="addButton"]`<br>② `button[aria-label="Add post"]`<br>③ toolBar 右端、`[aria-label="Next"]` 之后、`[data-testid="tweetButton"]` 之前 | 按钮（新增一个 composer，推断是线程） | **`UNKNOWN`**（不是填入目标；点了会改变 composer 数量和发布结构，后果未验） | **未验**（是否出现 `tweetTextarea_1` 未验） | **正文非空才出现**：空框时不存在；`/intent/post?text=` 与 `/compose/post?text=` 都观测到 |
| 11 | `Drafts`（可见文字，无 `aria-label`） | ① `[data-testid="unsentButton"]`<br>② 可见文案 `Drafts` + `role=button`<br>③ dialog 顶部栏右侧 | 按钮（打开草稿列表） | **`UNKNOWN`**（不是填入目标；点开可能加载/切换草稿，未验） | **未验** | 登录态；**只有 dialog 有，inline 没有** |
| 12 | `Close` | ① `[data-testid="app-bar-close"]`<br>② `button[aria-label="Close"]`<br>③ dialog 顶部栏左侧 | 按钮（关闭 composer） | **`UNKNOWN`**（可能丢弃内容；插件绝不应点） | N/A | dialog only |
| 13 | `Post` | ① dialog `[data-testid="tweetButton"]` / inline `[data-testid="tweetButtonInline"]`<br>② 可见文案 `Post`<br>③ toolBar 右端（dialog）/ inline toolbar 右端 | 按钮 | **`PUBLISH`（绝对不许碰）** | 只读 `disabled` / `aria-disabled`；**不要用它当「填好了」的判据**（§四.3） | dialog 的 `tweetButton` 正文非空才解禁；inline 的 `tweetButtonInline` 在观测中始终 `disabled=true`（§四.1） |
| 14 | 字数环（指示器，不是可填控件） | ① `[data-testid="countdown-circle"] [role="progressbar"]`<br>② `[role="progressbar"][aria-valuemax="100"]`（取离 composer/Post 最近的那个）<br>③ toolBar 右端、Post 之前 | 指示器（只读） | 只读，不填 | `aria-valuenow ≈ floor(len/280*100)`（§四.3 七点标定）；**不要全局取第一个 `[role=progressbar]`**——页面顶部还有一条 600×3 的加载条（`[data-testid="progressBar-bar"]` 所在的那个 `[role="progressbar"]`），也是 `role=progressbar`。`readCharRing` 的取法分三层：**L1** 限定在 ① 的 testid 里取第一个可见的（`strategy:'scoped'`），L1 没命中才走 **L2** 距离兜底（`strategy:'nearest'`），两层都没中记 `strategy:null` 并给明确 reason；**任何一边 ≤4px 的 `[role="progressbar"]` 一律不当字数环**（真机加载条 600×3，字数环 20×20，这条尺寸否决对 L1 / L2 都生效） | 正文非空才出现（空框时只有顶部加载条） |
| 15 | 隐藏 `fileInput` | ① `input[data-testid="fileInput"]`<br>② `input[type="file"][accept*="image"]`<br>③ toolBar 第 1 项内、媒体按钮之前 | 输入框（隐藏 file input） | `CONFIG` | §3.2 的 `img[src^="blob:"]` 增量 | 登录态；`accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime"`、`multiple`；**`/compose/post` 一页两个**（dialog 里一个、背后 inline 一个），`/home` 只有 inline 那一个 |

> **关于第 14 行的未验点**：首页（`/home`）**内联发布框是否渲染 `countdown-circle` 未验**——现有真机证据全部来自弹层 / composer 形态（§3.5.4 已记「空框时没有字数环；有正文时内联框是否出现 `countdown-circle`，未验」）。如果内联框压根不渲染它，L1 在那里会永远 miss、恒定落到 L2 距离兜底。行为上这是**优雅降级**（不会更错，L2 本来就接得住），但它意味着**不能拿 `strategy !== 'scoped'` 当异常信号**——内联框上恒定 `'nearest'` 是预期形态，不是探针坏了。

**@ 提及 / # 话题没有独立工具栏入口。** 工具栏 7 项里没有 @ 或 # 按钮；编辑器
`aria-controls="typeaheadDropdownWrapped-0"`（空框时见过 `-4`、有正文时见过 `-0`，
随实例编号变）指向输入 @/# 时的 typeahead 容器，但本轮没有输入，下拉没有渲染。
话题的现有路径仍是 intent 的 `hashtags` 参数（§3.3），不要指望页面上有一个「话题按钮」。

**没有看到的控件**（不写成结论，只记「本轮空框状态没出现」）：`Tag people`、`Alt text`、
独立的 `Mention` / `Hashtag` 按钮。`Alt text` 可能在上传媒体后才出现，本轮没上传，未验。

#### 3.5.3 安全定性汇总

| 定性 | 控件 | 处理 |
|---|---|---|
| `PUBLISH` | `tweetButton`、`tweetButtonInline`（可见文案 `Post`） | **绝对不许点/填**；`platform-shell.js` 的 denylist 已覆盖这两个 testid |
| `RISKY` | `scheduleOption`（`Schedule post`） | 可以配，但**必须二次确认**；定时会让帖子在未来自动发出 |
| `CONFIG` | `Add photos or video`、`Add a GIF`、`Add poll`、`Add emoji`、`Tag location`、`Content disclosure`、`Everyone can reply`、`Previous`/`Next`、`countdown-circle`、`fileInput` | 可以填/读，但必须有回读；点开后的面板本轮未验 |
| `UNKNOWN` | `addButton`（`Add post`）、`unsentButton`（`Drafts`）、`app-bar-close`（`Close`），以及所有「点开后才渲染」的面板/选项 | 不要自动碰；先做一轮「允许人点一次」的点击验证，再决定 |

> **现有 denylist 的顺带效果**：`platform-shell.js` 的 `isPublishControl` 对
> ≤24 字的 `aria-label` 跑 `/(发布|发表|立即发布|确认发布|投稿|post|publish|tweet)/i`，
> 所以 `Schedule post` 和 `Add post` 的 `aria-label` 都因为含 `post` 而**会被 `safeClick` 拒点**。
> 这是安全侧的意外收获；但也意味着：如果将来要配 `Schedule post`，**不能复用 `safeClick`
> 的默认判据**，得另开一个受控入口，而且仍然必须二次确认（RISKY）。

`UNKNOWN` 的具体理由：

- **`Add post`**：用途只能从 `aria-label` 推断为「新增一个 composer/线程」；点了之后
  会不会出现 `tweetTextarea_1`、会不会把单帖变成线程、会不会影响 `pickLargest`，本轮都没验。
  它不是填入目标，插件只发单帖，**不要点**。
- **`Drafts`**：是导航/草稿列表入口；点开可能加载或切换草稿、替换当前 composer 内容，
  本轮没验。**不要点**。
- **`Close`**：关闭 composer，可能丢弃内容；插件**绝不应点**。
- **所有点开后的面板**：GIF 搜索、投票编辑器、emoji picker、定时选择器、地点选择器、
  Content disclosure 选项、回复限制选项、草稿列表——它们都是点击后才懒渲染的，
  本轮只读快照里没有，所以既没有选择器、也没有回读判据。不要凭产品印象补。

#### 3.5.4 四个问题的答案

**Q1：这些控件在 `/intent/post?text=…` 和 `/compose/post` 两个页面上都在吗、形状一样吗？**

**都在，形状一样。** 两个 URL 都渲染同一个 `[role="dialog"]`（600×289，位置 348,39）、
同一个 `[data-testid="toolBar"]`（568×48，位置 364,272），工具栏 7 项的
`data-testid` / `aria-label` / 顺序 / 盒尺寸逐项相同；`Everyone can reply`、
`Drafts`、`Close`、`tweetButton` 也都在。

条件控件也一致：正文非空时，两个页面都会出现 `[data-testid="addButton"]`（`Add post`）
和 `[data-testid="countdown-circle"] [role="progressbar"]`（字数环）；空框时两者都不出现。
本轮用两个不同的标记分别验过 `/intent/post?text=pubkit aux probe 123` 和
`/compose/post?text=compose-marker-456`，都预填成功、都出现这两个条件控件。

> **一个与现有文档预期不符的发现**：`/compose/post?text=…` **也认 `text` 参数**，
> 不是只有 `/intent/post` 认。§一 说「带正文的稿件不走 compose/post」是**插件的路由选择**，
> 不是平台限制。本轮没有改路由，只记录事实；插件继续走 intent 仍然成立。

所以：插件在哪一页填这些控件都可以；当前走 intent 的路径不需要因为控件差异而改。

**Q2：媒体上传按钮点下去会弹出什么？**

**`UNKNOWN`（本轮不许点，无法确认）。** DOM 能给出的全部证据：

- `button[aria-label="Add photos or video"]` 是 `input[data-testid="fileInput"]` 的
  **紧邻下一个兄弟**，两者在同一个 `div[role="presentation"]`（toolBar 第 1 项）里；
- 这个 input 是 `type=file`、`accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime"`、
  `multiple`、0×0；
- 按钮带 `aria-haspopup="menu"`、`aria-expanded="false"`，但**没有 `aria-controls`**；
- 当前 DOM 里没有任何 `[role="menu"]` 节点。

因此两种可能都不能排除：① 按钮直接触发隐藏 file input（文件选择器）；
② 按钮先弹一个菜单，再从菜单进文件选择器。**倾向 ①**（input 就在旁边、没有 menu 节点），
但没有点，不写成结论。插件现有做法（直接对 `input[data-testid="fileInput"]` 用
`DataTransfer` → `change`）不依赖这个答案，应继续保持，不要改成点按钮。

**Q3：「谁可以回复」这类下拉，选项有哪些？**

**`UNKNOWN`（DOM 里读不到）。** 控件是 `button[aria-label="Everyone can reply"]`，
没有 `data-testid`、没有 `aria-haspopup`、没有 `aria-expanded`。整个文档里
`[role="menu"] / [role="listbox"] / [role="option"] / [role="menuitem"] /
[role="menuitemradio"]` 一个都没有（`menuNodes: []`）。也就是说选项**不在当前 DOM 里**，
只能推断是点击后才渲染；本轮不点，读不到。当前值只能确认是 `Everyone can reply`；
其它选项文案不要猜。下一轮如果允许人点一次，再记录选项节点。

**Q4：首页内联发布框（`x.com/home` 那个）也有这些控件吗？**

**工具栏有，形状与弹窗一致；回复限制控件在 DOM 里但未聚焦时不可见；`Drafts`/`Close` 没有。**

- 内联框不在 `[role="dialog"]` 里：容器 518×115（348,58），文本
  `What’s happening?Everyone can replyPost`；编辑器 514×28（350,75），是收起状态；
  工具栏 `[data-testid="toolBar"]` 518×48（348,117）。
- 工具栏 7 项逐项相同：`Add photos or video`（+ 隐藏 fileInput）、`Add a GIF`、
  `Add poll`、`Add emoji`、`Schedule post`、`Tag location`（disabled）、
  `Content disclosure`；顺序、`data-testid`、`aria-label` 与弹窗一致。
- `[data-testid="tweetButtonInline"]`（Post）存在，空框时 `disabled=true / aria-disabled=true`。
- `Drafts`（`unsentButton`）和 `Close`（`app-bar-close`）**不存在**——它们是 dialog 独有的。
- `Everyone can reply` 按钮**在 DOM 里**（`button[aria-label="Everyone can reply"]`），
  但 `isVisible` 返回 false：按钮自身与所在行的 `visibility` 是 `hidden`，行的
  `opacity` 是 0、高度 0。推断是未聚焦时不显示、聚焦后才出现；**本轮没有聚焦，未验**。
- `addButton`（`Add post`）空框时不存在；内联框有正文时是否出现，**未验**。
- 空框时没有字数环；有正文时内联框是否出现 `countdown-circle`，**未验**。

#### 3.5.5 未验清单（点开才知道的，下一轮再做）

1. 媒体按钮点下去是文件选择器还是菜单（Q2）。
2. GIF 搜索面板、投票编辑器、emoji picker、定时选择器、地点选择器、Content disclosure
   选项、草稿列表的 DOM 与回读判据。
3. 「谁可以回复」的选项列表（Q3）。
4. `Add post` 点下去的实际后果（是否新增 `tweetTextarea_1`、是否变成线程）。
5. 内联框聚焦后 `Everyone can reply` 是否出现；内联框有正文时 `addButton` /
   字数环是否出现。
6. `Schedule post` 是否要求正文非空；`Tag location` 的 disabled 是否所有账号都这样；
   `Content disclosure` 是否所有账号都有。
7. `Alt text` / `Tag people` 是否在上传媒体后出现（本轮没上传）。

#### 3.5.6 工件

脚本与落盘输出都在 `本机探针目录（原始输出未随仓库提供）/`：

| 文件 | 是什么 | 答什么 |
|---|---|---|
| `x-aux-01.mjs` / `x-aux-01.txt` | `/compose/post` 空框的完整只读快照：toolBar、19 个 `data-testid`、13 个按钮、SVG path、fileInput、progressbar | §3.5.1 / §3.5.2 的弹窗列 |
| `x-aux-02.mjs` / `x-aux-02.txt` | `/intent/post` 空框 + `?text=` 预填两轮快照 | Q1：两页静态控件一致；条件控件 `addButton` / 字数环 |
| `x-aux-03.mjs` / `x-aux-03.txt` | `/home` 内联框 + `/compose/post?text=` 两轮快照 | Q1 的 compose 预填、Q4 的内联工具栏 |
| `x-aux-03b.mjs` / `x-aux-03b.txt` | 内联框公共容器、`tweetButtonInline`、`Everyone can reply`、可见性、祖先链 | Q4：回复控件 DOM 在但未聚焦不可见；Drafts/Close 不在 |
| `x-aux-04.mjs` / `x-aux-04.txt` | 收尾 + 消歧：换新标记验 `/compose/post?text=`；`/compose/post`、`/intent/post`、`/home` 空框复验 | Q1 的「compose 也认 text」；§3.5.6 的清理结论 |
| `x-aux-05.mjs` / `x-aux-05.txt` | 回复按钮 / `addButton` / 字数环 / toolBar 的祖先链与兄弟位置 | §3.5.2 的结构层候选、`countdown-circle` |
| `x-aux-06.mjs` / `x-aux-06.txt` | **最终清场复验**：`/compose/post`、`/intent/post`、`/home` 三个不带参数的页面 | §3.5.6 的清理结论（round-05 结束时浏览器停在预填页，必须再清一次） |
| `x-aux-lib.mjs` | round-02 起复用的只读快照源码（含逐字复制的 `isVisible`） | 不是工件，是脚本的共享库 |

**收尾（不留痕迹）**：`x-aux-05` 结束时浏览器停在 `/intent/post?text=…`，随后用
`x-aux-06` 导航到 `/compose/post`、`/intent/post`、`/home`（都不带参数）复验，
三个页面都是空框：编辑器文本只有 DraftJS 的空行（`innerText` 为 `\n`，`isBlank:true`）；
`/compose/post` 与 `/intent/post` 的两个 Post 按钮、`/home` 的 `tweetButtonInline`
都 `disabled`；`addButton` 不存在；没有 `blob:` / `data:` 缩略图（唯一一张 `http:` 是账号头像）；
`unsentButton` 仍是 `Drafts`，没有草稿计数。详见 `x-aux-04.txt` 与 `x-aux-06.txt`。

---

## 四、正文填入：三级回退（**已整个作废**）→ Web Intent 预填 + 回读校验

> ### ⚠️ 2026-11-15 更正（先读这段，再看 4.1/4.2）
>
> **本章 4.1/4.2 记录的「`execCommand('insertText')` 能落上、内部状态确实被更新」
> 这个结论是错的。** 错因只有一句：**当时只用 DOM 读回当判据**。
> DraftJS 的 `textContent` / `data-block` 结构被正确更新，只证明「字写进了渲染树」，
> **不证明 X 点发布时用的那份内部状态也更新了**——而后者才是唯一要紧的东西。
> 换成 X 自己的字数环当判据（§四.3）之后，同一条 `execCommand` 路径从「成功」
> 变成「DOM 里 28 字、内部只认 17 字」。
>
> 因此 4.1/4.2 **按原样保留**（不悄悄改掉），它们仍然是真机观测的记录，只是判据选错了；
> 更正与唯一可用路径见 §四.3 / §四.4。代码侧的结局：`content-x.js` 的
> `fillBody` 不再写任何东西，三级回退 + 「两轮 execCommand 重写自愈」整条路径已删除。

DraftJS 是受控编辑器，写进 DOM 不一定进它的内部 state，所以按可靠性排三级，
**每级之后都回读**，读回字数与原文一致（`sameText`，忽略尾部空白差异）才算成功：

| 级 | 路径 | 做法 | 之后等待 |
|---|---|---|---|
| ① | `paste` | `shell.pasteHtml`：`new DataTransfer()` → `setData('text/html', textToHtml(value))` + `setData('text/plain','')` → `new ClipboardEvent('paste', {clipboardData, bubbles, cancelable})` → focus + dispatch | 200ms |
| ② | `execCommand` | 先睡 100ms 让残留选区稳定，再 `setEditableText`（focus → selectAll → `execCommand('insertText')`） | 120ms |
| ③ | `type` | `shell.typeText` 逐字敲键盘 | 150ms |

`text/plain` 故意留空：DraftJS 优先读 `text/html`，留空能避免它走纯文本分支把换行吃成空格
（假页里实测 `paste` 路径填进去的正文保留了 `\n\n`，见 `verify23.js` ③组对正文文本的断言）。

### 4.1 真机上这三级各自发生了什么（2026-11-15 量到）

**顺序结论和 G4 当时的推测正好相反**：真机上第 ① 级粘贴没落上，
第 ② 级 `execCommand('insertText')` 落上了，而且落得很干净。

| 级 | 真机结果 | 证据 |
|---|---|---|
| ① `paste` | **没落上。** 事件派发成功（`dispatched:true`），读回 **0 字**；DraftJS 渲染结构原样不动（`draftBlockCount` 前后都是 2，`htmlPrefix` 一字未变），`tweetButton` 前后都停在 `disabled:true / aria-disabled="true"` | `x-writetest.txt` ①。这一级跑在**完好的 composer**上（`htmlPrefix` 就是完整的 `<div data-contents="true"><div data-block="true" …>`），所以结论没被污染 |
| ② `execCommand` | **落上了。** 读回 14 字；`[data-contents="true"]` 还在，`[data-block="true"]` = 1、`[data-offset-key]` = 3，`textContent` 与 `innerText` 都等于插入的标记，innerHTML 开头仍是 `<div data-contents="true"><div class="" data-block="true" data-editor="…" data-offset-key="…">`；`tweetButton` 从 `disabled:true / aria-disabled="true"` 变成 `disabled:false / aria-disabled=null` | `x-level2-isolated.txt`（在**新加载的完好 composer 上单独复跑**，`execReturned:true`） |
| ③ `type` | **不可判定。** 同一轮串联跑里读回 0 字，但那一步开跑时 composer 的 innerHTML 已被前两级的清理毁成 `<br>`，测的已经不是 DraftJS 了 | `x-writetest.txt` ③ |

也就是说：文字确实进了 DraftJS 的内部 state 而不只是 DOM——结构被 DraftJS 自己
保留并重新渲染，Post 按钮的解禁是「内部状态跟上了」的外部信号。

所以 `fillBody` 现在「先 paste → 回读不符落 ② → 再不符落 ③」的顺序**依然是对的**：
真机上 ① 不落上 → 回读 0 字 → 自动落到 ② → ② 在真机上确实能落上。
当初错的是 `platform-shell.js` 里 `pasteHtml` 上头那段注释——它把方向讲反了
（说 `insertText` 会让内部状态脱节、粘贴才是唯一可靠路径）。该注释已于 2026-11-15 按实测改正，
**代码一行没动**，三级顺序和回读判据都不变。

另有一条别忽略：整轮里 `tweetButtonInline` **始终**是 `disabled:true / aria-disabled="true"`，
连 ② 成功落字、`tweetButton` 已解禁时也一样。探针没记它在页面哪个位置，
所以「落值成功的解禁判据该读哪个按钮」仍未定——本次唯一量到的信号是 `tweetButton`。

### 4.2 串联跑会自毁：一个差点得出错误结论的假象

`writeTest()` 是三级顺序跑、每级之间用 `execCommand('delete')` 清场的。
**这个 delete 会把 DraftJS 渲染出来的 `<div data-contents="true"><div data-block="true">`
结构一起毁掉**：到 ② 开跑时 `htmlPrefix` 已经是空串、`draftBlockCount` 是 0，
到 ③ 开跑时只剩 `<br>`。

于是 ② 在串联跑里呈现出「DOM 里是一个裸文本节点、DraftJS 结构没了」——
那正是「DOM 有字但内部状态没更新」的经典症状。**但它是上一级清理造成的假象，不是真机发现。**
把 ② 单独拿到新加载的页面上复跑（`x-level2-isolated.txt`），结构完好、Post 解禁，
结论翻过来。隔离复跑还顺带给出一条相关证据：单次 `execCommand('delete')`
**并不能**保证清空（`cleaned.residual` 是 `pubkit-probe-pubkit-probe-B`，`innerHTMLLen` 293），
后面又补了一轮 delete 才真清干净（`x-cleanup.txt`：残留空、`innerHTMLLen` 0、
两个 Post 按钮都回到 `disabled:true / aria-disabled="true"`）。

**教训（写给以后复核的人）**：在 DraftJS 上判「落值有没有进内部状态」，
要么每级都用**新加载的页面**单独跑，要么用 Post 按钮解禁当信号——
不要在同一次串联跑里看 innerHTML 形状，清理步骤本身会改形状。

> **2026-11-15 补一刀**：上面这条教训写得还不够狠。真机复测证明
> 「新加载的页面单独跑」+「Post 解禁」+「innerHTML 形状完好」**三样全过，
> 内部状态照样是坏的**（§四.3）。唯一靠得住的判据是 **X 自己的字数环**。
> Post 解禁只说明「编辑器认为有内容可发」，不说明「内容等于我们写进去的那一份」。

### 4.3 2026-11-15 更正：程序化写入全部不可靠，以及字数环这个判据

**判据换了，结论才翻过来。** 之前所有「落上了 / 没落上」的判断都建立在
「读回 `textContent` 与原文一致」上。真机复测量到：这句话即使成立，
X 点发布时用的也**不是**这份文本。唯一能区分「DOM 有字」与「X 认这份字」的
外部信号是 composer 上方的**字数环**——`[role="progressbar"]` 的 `aria-valuenow`。

**字数环的标定（7 个真键盘标定点，逐字敲进去、再读环）：**

| 真键盘敲入的字数 | 环 `aria-valuenow` | 反推字数（`valuenow/100*280`） |
|---|---|---|
| 10 | 3 | 8.4 |
| 27 | 9 | 25.2 |
| …（共 7 点，全部落在同一映射上） | | |

映射确认是 **`floor(len / 280 * 100)`**（X 按 280 上限归一成百分比）。
7 个点全部吻合，所以可以用它当「X 到底认多少字」的度量。

**用这个判重量每一条程序化写入路径（每条多次观测）：**

| 写入方式 | DOM 读回 | 字数环 | 结论 |
|---|---|---|---|
| 塌缩到末尾 + `execCommand('insertText')` | 28 字 | **6**（≈17 字） | 内部状态没跟上 |
| 全选 + `execCommand('insertText')` | 28 字 | **6**（≈17 字） | 同上 |
| `textContent` 兜底 | 28 字 | **不存在**（编辑器未注册） | 更糟：编辑器压根没接管 |
| 真键盘敲 10 字 | 10 字 | 3 | 标定点，吻合 |
| 真键盘敲 27 字 | 27 字 | 9 | 标定点，吻合 |

**首次写入的坏法形态还不稳定**（都是异步落在写入后 0～600ms）：
有时重复最后一行（28→41）、有时丢掉第一行（28→14）、
有时把最后一行塞到第一行末尾（20→26）。
**已经排除的路径（全部真机实测，一条都不要复活）**：
合成 paste、`execCommand('insertText')`、`execCommand('insertHTML')`（文本翻四倍）、
合成 `input` 事件（`typeText`，一个字不落）、合成 `beforeinput`
（`defaultPrevented=false`，DraftJS 不接）、合成 composition 事件（不落字）、
`textContent`（发布框被打死）。首页内联发布框与 `/compose/post` 弹窗行为一样，都不可靠。

**为什么旧结论会错（写给以后复核的人）**：`textContent` / `data-block` 结构是
DraftJS 的**渲染输出**，不是它的 editor state；而 X 发布时读的是 editor state。
渲染树可以被外部写入污染，editor state 不会跟着走。所以
「DOM 读回一致」从来就不是「发布出去的是这份」的充分条件——
在受控编辑器上判落值，必须找一个**平台自己维护**的状态当判据（这里是字数环）。

### 4.4 唯一可用的路径：官方 Web Intent（真机实测通过）

`https://x.com/intent/post?text=<urlencoded>&hashtags=<逗号分隔>`
由 **X 自己的代码**把文字填进发布框，内部状态天然正确。真机实测结果：

| 用例 | 结果 |
|---|---|
| 单段 `pubkit intent 单段` | 发布框内容 `pubkit intent 单段 `（X 会补一个尾空格） |
| 多段 `…第一段\n第二段 withEnglish` | 换行**完整保留** |
| 多段 + `hashtags=科技,AI` | 末尾追加 `#科技 #AI ` |
| 特殊字符 `a&b #话题 c+d 100% e=f 中文` | 逐字正确 |
| emoji `emoji测试😀🎉 done` | 逐字正确 |
| 278 字长文本 | 逐字正确 |
| Post 按钮 | `tweetButton.disabled = false` |
| **编辑器是活的** | evaluate 聚焦 → 真键盘 `Z` 正确落在末尾 → Backspace 正确还原 |
| **不留痕迹** | `/compose/post` 和 `/intent/post`（不带 text）都是空的；reload 后文字回来只是因为 URL 本身带 `?text=`，不是草稿 |

**于是 `content-x.js` 的 `fillBody` 只剩回读校验**：
读当前正文 → 与「期望文本」比 → 一致就 `ok:true, path:'intent'`（一个字节都不写）；
不一致就明确失败 + `needsManual`，请用户手动粘贴。
「期望文本」= 稿件正文 + intent 的 `hashtags` 展开后缀（`#科技 #AI`），
所以内容脚本要解析自己页面 URL 里的 `hashtags`（见 `hashtagsFromUrl`）——
不知道 URL 带了哪些话题，就会把一次正常的预填补判成失配。

**URL 谁拼**：`plugin/background/platform-adapters.js` 的 `xIntentUrl`
（service worker 开页时调 `routeForPlatform(platform, {text, tags, autoInject})`）。
`PLATFORM_TABLE` 里那个 `https://x.com/compose/post` **保持不变**——
它是 popup「打开发布页」按钮用的（那边没有稿件正文），也是 `t_pubkit_skill.js`
镜像比对的基准。

**超 280 字不截断**：正文原样进 URL 的 `text`。两条理由：
① 静默截断是仓库红线，超限上报走 `composeText.overLimit` → SW 的 notes → 面板红条；
② 这里截了会让 X 预填截断版，回读校验必然失配 → 面板报「没有预填成功」，
一个与实情不符的失败。原样放至少让回读、面板字数、X 自己的字数环三者一致
（X 会自己提示超限）。

**手动模式（`autoInject:false` / `'manual'`）不带正文**：那一档的语义是
「只画预览卡、等用户点一键填入」，正文进 URL 会让用户还没点就看到发布框里有字。
代价是那一档在 X 上只能由用户自己粘贴——面板会把这句话说清楚
（`needsManual` 分支，状态「待你手动粘贴正文」）。

预填没成功（`fillBody` 回读失配，或页面上连 `hashtags` 都没带上）→ 整笔
`fillSlot` 判失败、`needsManual` 置位，面板状态「待你手动粘贴正文」，
按钮变「重新检查」——**不是**老那句「填入失败，可重试」：重试只会再读一次，
读不出来还是读不出来，让用户自己去粘贴才是唯一有意义的下一步。
**不存在「看着填上了其实没填上」的静默成功路径。**

其余步骤的判据与小红书一致（见 `XHS_DOM_ANALYSIS.md` §四）：图片
`imgRes.count < imgRes.files` → 失败；话题失败只进 `notes`；
`charCount > 280` → 面板「超长，需你精简或拆条」且正文原样保留；
一切正常 → 「已填好，待发布」+ 给 SW 回 `draftResult` 回执。幂等指纹同样是
`key + draftId + title + html`（不含 `writtenAt`）。

### 4.5 2026-11-17 真机复跑：四条旧结论作废 / 四处代码修好

**怎么做的**：ego lite（已登录账号）里用 CLI 整链投递真稿
（`skill/pubkit/cli.js publish … --platform x --browser ego`，1 张内联 dataURL 图 +
封面），内容脚本只读验证。**全程没有点击任何按钮、没有发布任何内容**；
探针只 `evaluate` 读 DOM，发布按钮的 `disabled` / `aria-disabled` 也只读。

**结论先行：Web Intent 预填本身一次都没坏过，坏的是插件自己的四个判断。**

| # | 旧结论（作废） | 真机实测 | 新结论 | 代码改动 |
|---|---|---|---|---|
| 1 | `fillBody` 的换行守卫：`wantLines === gotLines`，「换行数不等 = 预填坏了」 | 同一篇稿期望 **18** 个换行、读回 **27** 个，而段落完好：切成块之后两边都是 **10 块**、前 9 块逐字相同，只有最后一块因为 X 追加话题后缀而不同（`expectedText` 已经把这段后缀算进期望，所以块比过得去） | DraftJS 每段一块，`innerText` 在**块界**多插换行 → 换行条数必然偏多。判据换成**按块界归一的逐块比**（`blocksOf` 切块 + 丢空块 + 折块内空白 + 逐块比），不是把 `===` 改成 `>=` | `content-x.js` 的 `blocksOf` / `blocksEqual` / `fillBody` |
| 2 | 「等预填」的轮询放在 `fillBody` 里就够了 | 真机 receipt：`填入失败：页面上找不到：发布正文框、图片文件输入框`——槽到达时 composer 还没渲染；同一个 URL 过几秒再点「重新填入」一切都好 | 轮询必须挪到 `pickLayered` 这道**门里**（门自己等预填完成）。门只跑一次，跑的时候框没渲染出来就是硬失败，下游轮询一次都没机会跑 | `content-x.js` 的 `awaitLayered` + `fillSlot` |
| 3 | `htmlToPlainText` 只删 `<script>/<style>` 就够；X 的标题前插进正文首行是设计 | 测试稿 `<head><title>` 与正文 `<h1>` 同文，标题在发布框里出现 **3** 次 | `<head>/<title>/<!doctype>/注释` 要在剥标签**之前**连内容删掉（标签被整体剥掉、**标签间的内容留下**，所以标题文字会漏进纯文本）；标题已经写在正文首行时不再前插 | `fill-rules.js` 的 `htmlToPlainText` + 新增 `startsWithLine`；`platform-adapters.js` 的 `composeText` |
| 4 | 图片上传的等待：`setInputFiles` 后固定睡 `320ms` 就回读缩略图，「没看到缩略图 = 上传失败」 | 同一天第二轮复跑（p13 / p14 / p15 三个发布框）：面板说「上传前 0 张、上传后 0 张」，而同一个发布框里 `[data-testid="attachments"]` 在、blob 缩略图在（2304×1728、渲染 501×376、在 attachments 里）、`aria-label="Remove media"` 按钮在。两次只读轮询（100ms 间隔）量到缩略图分别在不晚于 2.8 秒 / 3.3 秒时已经在，而上传后 320ms 时三层计数全是 0——晚一个数量级 | 缩略图是「读文件 → 重编码 → 上传 → 出 blob 图」这条异步流水线的产物，不是 `change` 的同一帧。固定睡眠把**已经成功**的上传判成失败（用户被叫着「重试」，而重试只会再传一张）。换成有界轮询 `awaitThumbnails`（50 × 100ms，等到就返回，超时把「等了多久仍没多出来」一起报），增量判据不变 | `content-x.js` 的 `awaitThumbnails` + `fillImages` + 诊断文案 |

**真机量到的数（2026-11-17，同一篇 356 字测试稿，只读探针）：**

| 量 | 值 |
|---|---|
| intent URL `text` 参数解码后长度 | 406 字（修好后 356 字：去掉 2 遍重复标题） |
| 发布框读回长度 | 430 字（406 + X 追加的 ` #PubKit #实机测试`） |
| 期望换行数 / 读回换行数 | 18 / 27（块界各多一个，段落完好） |
| 切成块后期望 / 读回 | 10 / 10 |
| 块级差异 | 仅最后一块（话题后缀），`expectedText` 计入后逐块相同 |
| 标题出现次数（修之前） | 3 |
| `#PubKit` / `#实机测试` | 都在发布框里（X 自行追加） |
| `[data-testid="attachments"]` / `img[src^="blob:"]` | 0 / 0 —— **这一轮图片从未上传**（被第 1 条的假阴性连累：`fillSlot` 提前返回，上传代码没跑到）。第二轮复跑量到的是 `1 / 1`（缩略图迟到约 3 秒），见本节第 4 条 |
| `input[data-testid="fileInput"]` 的 `files.length` | 0 / 0（页面上两个 fileInput 都是） |

**为什么块比能同时抓住两类故障**（不是把 `===` 放松成 `>=`）：

- 块数变少 → 段落内容丢失，或多段被压成一段（压平后 10 块变 1 块）；
- 块数变多 → 段落被拆碎；
- 某一块内容不同 → 段落内容变了或顺序错（内容一块没少、只是换了位置，
  换行条数判据完全看不见，块比能抓住）；
- 块界多插换行、行尾多一个空格 → **不算**差异（真机读回正是这个形状）。

**为什么等待必须在门里**：`pickLayered` 这道门在 `fillSlot` 里只跑一次
（`BODY_LAYERS` / `FILE_LAYERS` 各一次）。SW 是「先 `tabs.create` 拿到 tabId、
再写分槽」，所以槽到达时 X 的 composer 可能还没渲染。旧代码把等待放在
`fillBody`（门的下游），门一失败整笔就返回了，等待一次都没跑。
现在 `awaitLayered` 在门里轮询：元素出现，且（仅 intent 页、且这篇稿有正文时）
框里已经有字；非 intent 页（手动模式的 `/compose/post`）没有「X 会预填」的承诺，
空框就是空框，仍然立即失败不空等。等待有界（24 × 200ms）。

**图片这一项为什么单独有第四条**（2026-11-17 第二轮）：修完前三条之后，图片上传
第一次真的落进了发布框，但插件仍然报「图片没落稳」——因为上传成功后只固定睡
320ms 就回读。X 的缩略图迟到秒级（两次只读轮询：分别不晚于 2.8 秒 / 3.3 秒
就已出现在发布框里），而 320ms 时三层计数全是 0。这里的教训和第 1、2 条是同一条：**「没看到」不等于
「没发生」，客户端渲染的产物必须等，而且等待要有界、要把等了多久报出来**。
轮询窗口取 5 秒（50 × 100ms）——实测迟到约 3 秒，留一倍余量；超时后诊断里
带 `（等了 N ms 仍没多出来）`，不再是「可能是媒体区还没渲染完」这种猜测。

**单测怎么钉的**（`tests/t_platform_content.js`）：第 18 组 X5 现在有对照组 +
四个变异组（A 压平 / B 整段丢失 / C 块界多插换行=真机形状 / D 顺序错），
另新增第 19 组钉「门自己等预填」三种时序（composer 晚到 600ms → 照常填好含图片；
composer 永远不来 → 有界等待 + 报「页面上找不到」而不是「没有预填成功」；
非 intent 页不空等）。第 15 组 F1/F2/F3 钉图片增量判据与**迟到缩略图**
（F3：缩略图 2.5 秒后才长出来 → 必须等到它再判成功，且真的等了 >= 2000ms）。
`tests/t_fillrules.js` 钉 `<head>/<title>/doctype/注释`
连内容删掉 + `startsWithLine`；`tests/t_platform_adapters.js` 钉「标题已在正文
首行 → 不前插」与完整文档形态下标题只出现一次。

---

## 五、E2E / 单测断言清单（假页）

**`tests/e2e/verify23.js`（真 Chrome + HTTPS 假页 + host-resolver 把 x.com 映射到本地，
2026-11-25 实跑：109 条全过）**
文件总数随小红书侧用例增长而变过（2026-11-15：47 → 57 → 79；当前 109），以
`发布检查清单` §三为准。其中与 X 相关的是下面 54 条：
③组 21 条（面板挂载、平台标 x、URL 确实是 Web Intent、
假页照 intent 预填（首行=折进来的标题 / 换行保留 / 换行条数 / hashtags 展开）、
拿到 tabId、槽写入、状态「已填好，待发布」、详情注明正文来源是 X 的 Web Intent
（路径 x:intent）、正文落进 composer（首行 + 正文行 + 换行保留 + 回读换行条数）、
缩略图 1 张、话题由 X 自己展开（#科技）、**Post 点击计数 = 0**、
正文命中层「语义·composer 可编辑框」、文件输入命中层「语义·图片文件输入」、
无脚本异常）+
④组 5 条（300 字 → 面板「超长，需你精简或拆条」、详情说明正文已原样填入（未截断）、
300 字原样在框里、Post 依旧 0 次、无异常）+
⑤组 4 条（登录页给登录提示、无 composer、没点 Post、无异常）+
⑥组 2 条（小红书页不消费 x 的槽、跨平台没点发布）+
⑨组 22 条（预填缺失/晚到三态：⑨-A 延后预填被 intent 页的 8×150ms 轮询吸收后报
「已填好，待发布」、⑨-B intent 页没预填 → 「待你手动粘贴正文」+ 期望/实际字数 +
媒体区 0 张、⑨-C 非 intent 页只读一次同样明确失败；三组都断言 Post 计数 = 0
且无脚本异常）。

**`tests/t_platform_content.js`（jsdom）**中与 X 相关的（**条数见
`发布检查清单` §三，本文不记总数**）：
第 4 组 X1（Web Intent 预填 → 只校验、**execCommand 计数 = 0**、路径 `x:intent`）、
第 4-b 组 X3（预填 + 图片照常上传）、第 5 组（超长提示文案 + 300 字不截断 +
发布键 0 次 + 同样零 execCommand）、第 8 组（xhs 脚本不消费 x 槽）、
第 10 组 X2（预填失败 → `needsManual` + 「请手动粘贴」+ 零 execCommand）、
第 10-b 组 X2b（intent 页但 X 没填上 → 同样明确失败）、
第 10-c 组 X1b（compose 页上框里已是这篇正文 → 零写入、路径 `x:prefilled`）、
第 12 组 X4（话题只校验、侧栏列表点击计数 = 0）、
第 12-b 组 X4b（话题没进框 → 进 notes，仍不点任何东西）、
第 13 组（联想下拉错容器时文字核对闸门仍在）、
第 15 组 F1/F2（图片增量判据，跑在 intent 预填页上）、
第 16 组 G1/G2/G3（两个 fileInput 时选最大 dialog 里那个）、
第 18 组 X5（段落结构判据：对照组 + 变异组 A 压平 / B 整段丢失 /
C 块界多插换行=真机读回形状 / D 顺序错，外加 `blocksOf` / `blocksEqual` 直钉）、
第 19 组（门自己等预填：composer 晚到 → 照常填好含图片；composer 永远不来 →
有界等待 + 报「页面上找不到」；非 intent 页不空等；元素已在场时零等待）。

> **2026-11-15 返工删掉的用例**：原第 10/11 组测的是「首次写入被 DraftJS 弄坏 →
> 两轮 execCommand 重写自愈」，原第 13 组测「逐字输入不在回退链上」。
> 两条路都已被真机否定（§四.3），连用例一起删——留着会让人以为还有这条路径。

---

## 六、已知不确定点（都是真机才能定的）

1. **`data-testid="tweetTextarea_0"` 的下标会变。** X 的多推文串会把第二个框叫
   `tweetTextarea_1`。第 2 层用的是 `[data-testid^="tweetTextarea"]`（前缀匹配）所以能吃住，
   但**同一页出现多个 composer（回复框 + 发布框 + 私信框）时**，`pickLargest` 与「第一个
   可见」可能选到回复框而不是发布框。真机若复现，需要按页面 URL（`/compose/post`）收窄 scope。
   **2026-11-15 部分解除**：compose 页上第 1 层（语义）和第 3 层（DraftJS 类名）都独立命中了
   同一个 composer，所以即使 `tweetTextarea_0` 的下标变了，这两层仍然能吃住；
   没解除的是「多 composer 时谁最大」——全页可见 `contenteditable` 是 2 个，
   另一个是什么、面积多少，探针只给了总数（`editablesAll`），没逐个记。
2. **`input[data-testid="fileInput"]` 可能一页多个。** 时间线里每个推文卡片都有自己的
   fileInput。第 1 层 `querySelector` 取第一个，可能命中别人的卡片。第 3 层「页面唯一
   file input」的假设在时间线页同样不成立。
   **2026-11-15 已量到**：compose 页上 `fileInputsAll: 2`，第 1 层与第 3 层都是
   `matchCount:2 / visibleCount:2`，也就是说「页面唯一」这条假设**在发布页本身就已不成立**，
   真值完全靠第 1 层的 `data-testid="fileInput"` 顶着。第 1 层取到的那个带 `fileInput`
   testid，本次没验它是不是发布框直属的那个（探针只报了选中的元素属性，没报它在 DOM 里的位置）。
3. ~~**真机上第 ① 级粘贴不落上——已量到，但「为什么」没挖。**~~ **2026-11-15 整条作废**：
   原文纠结「X 的 `onPaste` 为什么不认合成事件」，现在看这个问题没有意义——
   程序化写入**每一条路**都不可靠（§四.3），不只是粘贴。已实测排除：
   合成 paste、`insertText`、`insertHTML`、合成 `input` / `beforeinput` / `composition`、
   `textContent`。不要再从「补 `text/plain`」或「改 `InputEvent` 组合」方向复活它们，
   那条路的终点就是 §四.3 表格里那一行。
4. **`public-DraftEditor-content` 类名带 hash 后缀的可能。** DraftJS 默认不带，但若 X 用了
   CSS Modules，第 3 层的 `[class*="DraftEditor-content" i]` 仍能兜住。
5. **280 字是按 `text.length` 数的**，与 X 自己的计数规则（URL 恒占 23、CJK 记 2、
   emoji 记 2）不一致。所以「面板说不超长，X 侧可能仍超」是可能的——
   面板的超长提示是**保守下限**，不是平台精确计数。这是已知偏差，不在 G4 修。
   **2026-11-15 补**：现在有了字数环这个精确判据（`floor(len/280*100)`），
   理论上可以把面板的数字换成环的读数；没做的原因是环只在 composer 挂载后才出现，
   而面板要在填入**之前**就提示超限。留作以后的选择。
6. **图片上限 4 张** 与 X 的实际规则（一张图/一段视频）可能不同；视频类 `accept=video/*`
   不在本脚本范围内，本脚本只处理图片条目。
7. **话题联想下拉在真机上压根不出现**（2026-11-15 观察探针，五个时点全无下拉），
   所以原第 3 层的 220ms/160ms 点击时序已经不在 X 的主路径上（`applyTopics` 现在只校验）。
   保留的问题只有一个：**X 自己从 `hashtags` 参数展开话题时会不会弹下拉**——
   真机实测是没有（`#科技 #AI ` 直接以纯文本落在正文末尾），但只观测了 2 个话题。
   只读快照里第 3 层确实命中了一个页面固有的 `ul.css-g5y9jx[role="list"]`（348×196），
   说明宽松选择器在 X 发布页上会误命中侧栏/菜单列表——
   这也是「找不到下拉就不点」必须是正确结果的原因。
8. ~~**第 ③ 级逐字敲在真机上能不能用，未验。**~~ **2026-11-15 已答：不能用。**
   真机读回字数停在初始的 1，一个字都没进去（两次独立测试：一次在别次写入之后、
   一次在全新页面）。已从回退链上删除。
9. ~~**`execCommand('insertText')` 对多段文本没验。**~~ **2026-11-15 已答：不重要了。**
   多段文本走 Web Intent，换行完整保留（§四.4 实测表第 2 行）。
10. **填完之后 X 会不会弹「草稿已保存」之类的浮层盖住面板**，未验。
    **2026-11-17 复跑没看到**：整链投递后面板状态可读、`#pubkit-platform-root`
    的 `innerText` 正常返回，没有被浮层盖住的迹象（只读验证，未点任何按钮）。
11. **Web Intent 的长期可用性**：`/intent/post` 是 X 的公开接口，但不是文档化的承诺。
    真机已验证 9 组用例全过（§四.4）；哪天真机复测发现预填不出来了，
    症状会是面板报「没有预填成功（期望 N 字，实际 M 字）」——**这是设计好的失败形态**，
    不是静默假成功。届时按 §四.3 已排除清单重新找路，别回到 execCommand。
    **2026-11-17 复跑再次确认预填是好的**（356 字 10 段 + 话题后缀，逐块相同），
    见 §四.5。
12. ~~**换行条数能不能当「预填坏了」的判据。**~~ **2026-11-17 已答：不能。**
    真机读回的换行数必然多于期望（DraftJS 块界多插换行：18 → 27），而段落完好。
    旧判据是假阴性，已换成按块界归一的逐块比，见 §四.5。
13. **「等预填」的等待放在哪一层。** ~~放在 `fillBody` 里。~~ **2026-11-17 已答：
    必须放在 `pickLayered` 这道门里**——门只跑一次，放在门的下游救不了门本身。
    真机上竞争真的发生过一次，见 §四.5。
14. **`htmlToPlainText` 只删 `<script>/<style>` 够不够。** ~~够。~~ **2026-11-17 已答：
    不够**——`<head>/<title>/<!doctype>/注释` 的文字会漏进纯文本，标题因此在 X 发布框里
    出现 3 次。已在剥标签之前连内容删掉，见 §四.5。
15. **上传成功后等多久才回读缩略图。** ~~固定睡 320ms 就够。~~
    **2026-11-17（第二轮）已答：远远不够**——X 的缩略图是异步流水线的产物，
    开页起算实测 2.8 / 3.3 秒才长出来，320ms 时三层计数全是 0，一次**已经成功**的
    上传被判成「图片没落稳」。已换成有界轮询 `awaitThumbnails`（50 × 100ms），
    见 §四.5 第 4 条。
    **2026-11-18 补充**：同一族问题在小红书复现（那边的固定睡眠只有 320ms、
    缩略图迟到 1–3 秒，见 `docs/XHS_DOM_ANALYSIS.md` §3.8.2），所以轮询实现
    上提到 `platform-shell.js` 的 `shell.awaitCount` / `shell.awaitLayered` 两个
    有界轮询助手里，X 的 `awaitThumbnails` 与 `awaitLayered` 改为直接委托它们
    （**参数与判据一个字没动**：仍是 50 × 100ms、增量判据不变），小红书那边
    用的是 50 × 120ms。另外 `platform-shell.js` 的 `ensureImageExt` 现在会给
    没有扩展名的 File 名按 blob MIME / 源 URL 补一个——X 的图片注入走同一条
    `imageEntryToFile` 出口，所以这个修复对 X 一并生效（X 的 accept 白名单
    是否也按扩展名校验尚未单独实测）。

---

## 七、真机复核清单

**第一阶段（只跑探针）已于 2026-11-15 做完**：只读部分（探针的 S1–S8 结构快照）
+ 可选的 `window.__xProbe.writeTest()`（写测试字符 → 读回 → 清空，**没点任何按钮、没发布**）。
下表「判据」列里带 **【已答】** 的就是这次回贴给出的答案；没带的仍 **真机待验**。
原始工件见 §八。

分两阶段。**第一阶段只跑探针**（只读，几分钟搞定，不碰 Post）；
第二阶段等选择器按探针结论改完之后，再用插件灌真稿验证（需要登录态，见文末）。

### 7.1 第一阶段：跑探针（现在就能做）

怎么跑见 `docs/REAL_DOM_PROBE.md` §2.2：登录态打开 `https://x.com/compose/post`
→ F12 → Console → 整段粘贴 `tools/probe-x-publish.js` → 回车 → 按屏幕提示点两下发布框
→ 90 秒后回贴 `【S1】`~`【S9】`。**全程不点「Post」。**
想知道「粘贴到底能不能落进 DraftJS」就再跑一次可选的 `window.__xProbe.writeTest()`。

下表把本文的每个待核对项指向探针的具体输出段——**回贴回来按段号对答案**：

| # | 待核对项 | 看探针哪一段 | 判据 |
|---|---|---|---|
| 1 | composer 4 层哪层命中（`tweetTextarea_0` / `[role=textbox]` / `[aria-label]` / `.public-DraftEditor-content`） | `【S2】` 的 `winner.name` + `winner.el` | 赢家是第 1 层 = 语义层猜对；落在第 3/4 层 = 前两层与真机不符，要改。**【已答】**第 1 层胜出；四层命中同一个元素（`tweetTextarea_0`，516×96） |
| 2 | 页面上有几个可编辑区（多 composer 时 `pickLargest` 会不会选错） | `【S2】` 每层 `matchCount` + `【S6】` 的 `candidates.editables`（面积排行） | 出现面积接近的第二个可编辑区 → 按 URL（`/compose/post`）收窄 scope。**【已答】**可见 `contenteditable` 共 2 个，但另一个是什么、面积多少没逐个记 → 仍待验 |
| 3 | composer 的 `aria-label` / `role` / `spellcheck` / DraftJS 标记 | `【S2】` 的 `winner.el` + `【S6】` 的 `isDraftJSRoot` / `draftBlockCount` | `isDraftJSRoot === false` = 不是 DraftJS，粘贴整条路的前提要重新论证。**【已答】**`role="textbox"`、`aria-label="Post text"`，DraftJS 信号齐（`data-contents`/`DraftEditor-root`/`data-block`/`data-offset-key` 全在） |
| 4 | `ClipboardEvent(text/html)` 能否落进 DraftJS 内部状态 | `【S9】` 的 `writeTests[]`（可选跑 `window.__xProbe.writeTest()`） | 看 `firstWorkingLevel` 与每级的 `after.post.enabled`；`DOM 有字｜Post 仍禁用` = 内部状态没跟上。**【已答】**第 ① 级读回 0 字、结构不动、Post 仍禁用 → **不能落上**（见 §四） |
| 5 | `execCommand('insertText')` / 逐字敲在真机上能不能用 | 同上，`writeTests[]` 的 `②③` 两级 | 三级全 `没落上` → 需要新的落值方案。**【已答】**② 能落上且结构保留、Post 解禁；③ 在串联跑里不可判定（被清理污染），仍待验 |
| 6 | 文件输入 3 层哪层命中、`data-testid` 是不是 `fileInput`、`accept` 实际值 | `【S3】` 的 `winner.name` + `【S6】` 的 `candidates.fileInputs` | 时间线页出现多个 fileInput → 第 3 层「页面唯一」假设不成立。**【已答】**第 1 层胜出，`data-testid="fileInput"` 确认；第 2 层 0 命中；`fileInputsAll: 2` → 「页面唯一」在 compose 页就不成立 |
| 7 | 话题 `#` 联想下拉的容器与条目选择器 | `【S4】`（打 `#` 前，通常是空的）+ `【S8】` 的 `suggestions[]`（`selector` / `testid` / `itemCount` / `firstItems` / `matchedLayers`） | `matchedLayers` 为空 = 现有 3 层一条都没命中，要按真实容器补第 4 层。**未答**——这次没打 `#`，`suggestions[]` 是空的 |
| 8 | 话题 chip 回读（X 把 `#tag` 换成 DOM chip 后 `hasTopic` 还认不认） | `【S8】` 的 `interactions` 里 `type:'body-text'` 的 `chipCount` / `prefix` | `chipCount > 0` 且 `prefix` 里看不到 `#tag` 原文 → chip 分支要按真实类名改。**未答** |
| 9 | 字数计数器真实位置与上限 | `【S5】` 的 `counters[]`（`data-testid` / `role` / `aria-label` / 当前文本）+ `【S8】` 的 `counterSnapshot`（每打几个字记一次） | 两段合起来给出「打了 N 字后哪个元素显示什么」；据此改 `spec.textLimit` 的判据口径。**未答**——这次没回贴计数器段 |
| 10 | 登录态判定依据；未登录时发布页长什么样 | `【S1】` 的 `loginVerdict.via` / `loginLayers` / `bodyTextPrefix` | 未登录要能判出来；已登录 `loginVerdict` 必须是 `null`。**【部分已答】**已登录侧：两层登录层 0 命中 + `loginTextSeen:false`；未登录侧仍未验 |
| 11 | 登录态靠哪个 cookie 域（content script 能否常驻） | `【S1】` 的 `cookieNames` | 决定要不要在 SW 侧补通道。**未答** |
| 12 | Post 按钮的禁用态怎么表达（`disabled` 属性还是 `aria-disabled`） | `【S5】` 的 `publishControls[]` | 只读快照；`ariaDisabled === 'true'` 而 `disabled` 为 null → 落值后的「可用」判据要读 aria。**【已答】**两种都带：`disabled` 属性与 `aria-disabled` 同步变化；`tweetButton` 各 1 个、`button[type=submit]` 0 个 → denylist 覆盖真实 Post 键。另：`tweetButtonInline` 全程禁用，解禁判据读哪个按钮仍未定 |
| 13 | 缩略图计数 3 层哪层数得到 | `【S7】` 的 `thumbLayers[]` + `【S6】` 的 `imageSummary`（`blob` / `data` / `http` 各几张）+ `【S9】` 的 `dom.images[]` | 三层全 0 或 `srcKind` 全是 `http` 直链 → 第 3 层要改。**未答**（这次没传图） |
| 14 | 发布接口形态（是否必须页面内 token） | `【S8】` 的 `net[]` | 用户不发布就看不到；真发布前只在登录态观测，不做任何提交。**未答** |

跑完把 `【S1】`~`【S9】` 回贴即可；主控按上表逐条改选择器，改完同步
`docs/X_DOM_ANALYSIS.md` §三 与探针里那份逐字复制的分层定义。
（X 这一轮已于 2026-11-15 回贴，答案见上表【已答】与 §八 的工件清单。）

> ⚠️ **控制台读不到插件的全局变量。** DevTools Console 跑在页面主世界，content script
> 跑在隔离世界，所以在控制台里打 `globalThis.__pubkitX` 是 `undefined`。
> 探针因此自带一份从 `content-x.js` 逐字复制的分层定义，自己判定「哪一层命中」。
> （本清单早期版本写的「DevTools 里确认 `globalThis.__pubkitX.state === 'editor'`」
> 实际不可靠，已废弃，改为按探针输出核对。）

### 7.2 第二阶段：改完选择器后，用插件灌真稿（需要登录态）

选择器按探针结论改完之后再做，顺序依旧只观察、不点 Post：

- [x] 面板根元素上的 `data-pubkit-body-layer` / `data-pubkit-file-layer`
      两个属性值抄下来，与 §三 的表对齐 —— **2026-11-17 已做**：正文命中
      「语义·composer 可编辑框」、文件输入命中「语义·图片文件输入」，与 §三 一致
- [x] 灌一条「标题 + 100 字正文 + 2 个话题 + 2 张本地图」，确认面板「已填好，待发布」、
      composer 里首行是标题、换行保留、话题以 `#科技 #AI ` 形态落在正文末尾、缩略图 2 张
      —— **2026-11-17 两轮复跑**：标题首行（恰好 1 次）、段落逐块相同、话题落在正文末尾
      都验了；图片第一轮**从来没成功过**（§四.5 第 1 条：换行守卫假阴性让 `fillSlot`
      提前返回，上传代码没跑到），修之后真的落进了发布框（`attachments` + blob 缩略图 +
      Remove media 按钮都在），但面板仍报「图片没落稳」——那是第 4 条的固定睡眠假阴性，
      也已修（有界轮询），**待第三轮复跑确认面板转绿**
- [x] 在控制台打印 `__pubkitX.results`，看 `path` 字段——
      **按 2026-11-15 返工后的结论，X 上预期是 `x:intent`**（正文由 X 自己的
      Web Intent 预填，插件零写入）。只有「框里本来就已经是这篇正文」时才该出现
      `x:prefilled`；**出现 `x:execCommand` / `x:paste` / `x:type` 任何一个是代码回退的
      信号，直接当 bug 修**（那条路已被真机否定，见 §四.3）
- [ ] 灌一条 300 字正文，确认面板「超长，需你精简或拆条」且 300 字原样在框里
- [ ] 灌 6 张图，确认只填 4 张且面板说明多出 2 张
- [ ] 在 x.com 首页（时间线，非 compose 页）打开页面，确认脚本**没有**误填任何推文框
      或误点任何按钮
- [ ] 同一槽重发一次，确认正文没有变成两份、图片没变多
- [ ] 全流程盯 Post 按钮：**计数必须恒 0，插件绝不代点**
- [ ] 退出登录再开发布页，确认只出登录提示、不填
- [ ] 最后人工点一次 Post，确认填进去的内容能正常发出去（这是唯一由人完成的发布动作）
- [ ] （返工新增）手动模式（`autoInject:false`）灌一条，确认面板停在「待填入」、
      开的是**空**的 `/compose/post`（URL 里不带正文），点「一键填入」后面板说
      「待你手动粘贴正文」——这一档的语义就是「只画预览卡，等用户自己决定」

> **2026-11-17 复跑的产物**：真机只读探针的落盘输出与 CLI 回执都在
> `本机探针目录（原始输出未随仓库提供）/`（脚本）与
> `~/.pubkit/receipts/`（回执），量到的数汇总在 §四.5。
> 注意那一轮的浏览器窗口是 ego 的任务空间 121（扩展的 `chrome.tabs.create`
> 落在那个窗口），**只读验证，没有点过任何按钮**。

---

## 八、这次真机测量是怎么做的 / 工件清单

**方法（2026-11-15，已登录的 X 账号，ego-browser 里开 DevTools）**：

1. 登录态打开 `https://x.com/compose/post`，整段粘贴 `tools/probe-x-publish.js` 回车。
   探针的只读部分自己判定四组分层哪层命中、给 Post 按钮与 DraftJS 信号拍只读快照
   ——**这一步不写任何东西，也不点任何按钮**。
2. 跑可选的 `window.__xProbe.writeTest()`：往**空的**发布框里依次试三级落值
   （`ClipboardEvent(text/html)` → `execCommand('insertText')` → 逐字键盘），
   每级之间读回文本、看 Post 按钮有没有解禁，然后用 `execCommand('delete')` 清场。
   **它依旧不点任何按钮、不提交任何内容**（探针里没有任何 `click()` 调用，
   只在 composer 非空时拒绝运行，不动用户的草稿）。
3. 发现串联跑第 ② 级的结论可疑（结构像被毁过），**把第 ② 级单独拿到新加载的
   pristine composer 上复跑一次**，这才把结论定下来。
4. 收尾清空 composer，确认两个 Post 按钮都回到禁用态。**全程没有点击过 Post，
   没有任何内容被发布。**

**四个原始工件**（都在 `本机探针目录（原始输出未随仓库提供）/`，本文里每个数字都能在里面对上）：

| 文件 | 是什么 | 本文用到它答什么 |
|---|---|---|
| `x-read-s1-s8.txt` | 只读结构探针的落盘输出：`bodyLayers` / `fileLayers` / `suggestLayers` / `loginLayers` 四组分层明细（每层 `hit` / `matchCount` / `visibleCount` / 选中元素属性）、`publishControls`、`draftSignals`、`editablesAll`、`fileInputsAll`、`loginTextSeen`、`textHead` | §一 URL、§三 四组的命中层、状态总览里 composer/fileInput/登录/DraftJS/Post 四行 |
| `x-writetest.txt` | 探针 `writeTest()` 的完整输出：三级顺序跑，每级的 `before` / `after`（`htmlPrefix` / `draftBlockCount` / Post 控件态）/ `readback` / `landed` / `cleanup`，外加总结与 `firstWorkingLevel` | §四 第 ① 级「不落上」；以及 §四 那条**清理毁结构**的假象证据 |
| `x-level2-isolated.txt` | 第 ② 级在**新加载的 pristine composer 上单独复跑**：`pristine` / `afterExec`（`execReturned` / `hasContentsDiv` / `blockDivCount` / `offsetKeys` / `textContent` / `innerText`）+ 两个 Post 按钮的 `disabled` / `aria-disabled` | §四 第 ② 级「能落上且结构保留、Post 解禁」 |
| `x-cleanup.txt` | 收尾清理：delete 返回值、残留、`innerHTMLLen`，以及最终 composer 与两个 Post 按钮状态 | §四 末尾「已清空、两个 Post 按钮都回禁用、什么都没发布」 |

工件是**探针输出的原始记录**，不是转述；哪个数字有争议，回这几个文件对，不要凭记忆。

### 8.2 第二回合（2026-11-15 白天，Web Intent 返工）的工件

**方法**：ego-browser 里登录态打开，探针只读 / 只试，**不点发布**（同 8.1 第 ① 条）。
这一回合新增的判据是 **X 自己的字数环**：`[role="progressbar"]` 的 `aria-valuenow`
（`aria-valuemax = 100`）≈ `floor(len/280*100)`。用它当「X 内部到底认不认这段文字」
的裁判，DOM 读回不再算证据。

| 文件 | 是什么 | 本文用它答什么 |
|---|---|---|
| `x-firstwrite-15.txt` / `x-doubling-14.txt` | 第一次写入后，X 对同一段文字的四种反应（DOM 里有 / DOM 里重复 / 环不动 / `insertHTML` 文本翻四倍） | §四.3 「DOM 读回正确 ≠ 内部状态对」的第一手证据 |
| `x-mechanism-16.txt` | 结构层对比：写入前后 `data-contents` / `data-block` / `data-offset-key` 的变化 | §四.3 「为什么 DraftJS 不吃这套」 |
| `x-paths-24.txt` | 四条写入路径各试一遍（W1 单次 / W2 重复 / W3 合成事件 / W4 insertHTML），每条都看 1200 ms 后、真键盘 `Z`、Backspace 的结果，全部 `pass:false` | §四.3 那张「每条路径各自的下场」表 |
| `x-calibrate-28.txt` | 字数环标定：1/5/10/20/28/40/60 字真键盘输入对应的 `aria-valuenow`（0/1/3/6/9/13/21），外加 caretEnd / selectAll / textContent 三种写法的环值对比 | §四.3 的七点标定表 + 「环是唯一裁判」的论证 |
| `x-intent-29.txt` / `x-intent-30.txt` | Web Intent 四组用例（A 单段 / B 多段 / C 多段 + hashtags / D 再导航一次）+ 活性测试（聚焦、真键盘 Z、Backspace、Post 按钮态）+ 特殊字符 / 278 字 / emoji | §四.4 那张「Web Intent 实测通过」表 |
| `x-media-33.txt` | intent 页上的图片上传：两个 `input[data-testid="fileInput"]`（一个在 dialog 里、一个不在）→ 用 dialog 里那个 → `setOk:true`、`L3 blob/data 图片` = 1、`Remove media` 移除后回 0、再导航后文字还在 | §三.2 的「上传真机结论」 |
| `x-cleanup-31.txt` / `x-cleanup-32.txt` | 收尾：composer 清空、Post 按钮回禁用、**没有发布过任何内容** | §九 红线这一回合也成立 |

这一回合的结论是**排除性**的：它没有给 X 找到一条「插件自己写进编辑器」的路，
而是证明了唯一可用的路是让 X 自己写（Web Intent）。

---

## 九、红线复述

只填不发。`platform-shell.js` 的 `safeClick` 是唯一点击入口，命中
`[data-testid="tweetButton"]`、`[data-testid="tweetButtonInline"]`、`button[type="submit"]`
或文案 ≤12 字匹配 `/(发布|发表|立即发布|确认发布|投稿|post|publish|tweet)/i`
（aria-label ≤24 字同样判）的控件一律拒点并 `console.warn`。
X 脚本自身没有任何调用 Post 键的代码路径；`content-x.js` 与 `content-xhs.js`
各自只消费自己平台的槽（跨平台隔离在 `verify23.js` ⑥组断言）。

**这条红线在真机上同样成立，而且这次量到了它不是假想敌**：2026-11-15 的探针
只读 Post 按钮的 `disabled` / `aria-disabled`，**没有点过任何按钮、没有发布任何内容**
（`[data-testid="tweetButton"]`=1、`[data-testid="tweetButtonInline"]`=1、
`button[type="submit"]`=0 —— 前两个正是 denylist 里的条目）。
发布动作只能由人完成：人工点一次 Post，是整条链路里唯一的一次真实发布。
