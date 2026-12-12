# X（Twitter）DOM 分析（PubKit G4）

> **本文说明 PubKit 新增内容脚本 `plugin/content/content-x.js` 所依赖的选择器分层方案，
> 并区分哪些结论仅经过假页验证、哪些已在真机上实测确认、哪些仍有待真机复核。**
>
> - 调研时间：2026-11-14（G4 融合执行，仅假页）；**2026-11-15 真机探针**（使用 `tools/probe-x-publish.js` 在已登录账号下观测）；**2026-11-15 真机返工**（切换为 Web Intent 路径并完成字数环标定，详见 §四.3）；**2026-11-17 真机复跑**（整链投递结合只读验证，两轮累计修复四个假阴性/竞争问题，详见 §四.5）
> - 测试手段：假页测试（`tests/e2e/verify23.js` + `tests/t_platform_content.js`）+ **真机探针**（只读结构快照及一次可选的「写入测试字符 → 回读 → 清空」，**全程不点击任何按钮、不执行发布**）+ **真机 Web Intent 实测**（仅观测 X 原生预填效果，不发布）+ **真机整链投递**（CLI → native host → SW → 内容脚本，**在发布前停下**，只做只读校验）
> - 账号条件：真机探针在**已登录**的 X 账号下执行（只读及写测试字符后清空，不发布）；假页与单元测试均无账号
> - 匹配范围：`https://x.com/*`
> - 真相源：`plugin/content/content-x.js`（平台特定逻辑）+ `plugin/content/platform-shell.js`（无平台耦合的公共层）
> - **真机核对工具**：`tools/probe-x-publish.js`（v1）。运行方式、回贴格式及各段输出对应的问题见 `docs/REAL_DOM_PROBE.md`；本文 §七 提供了逐项对照表。
> - **本次真机测量的原始工件**（共四个落盘输出文件，文中每个实测数字均可从中核对）列于 §八。
>
> ## ⚠️ 2026-11-17 返工：三个「假阴性/竞争」，把正常的预填补判成失败
>
> 2026-11-17 通过 CLI 整链投递真稿复跑后确认：**Web Intent 的预填功能本身一直正常**，
> 问题出在插件自身的三个缺陷导致正常结果被误判（详细记录见 §四.5）：
>
> 1. **换行守卫假阴性**（作废旧结论）：`fillBody` 原先采用 `wantLines === gotLines`
>    严格比对换行数。由于 X 的 DraftJS 为每个段落分配独立块，`innerText` 会在块边界插入额外换行——同一篇稿件期望 18 个换行，读回却有 27 个，**段落结构实际上完好**。这一误判将正常预填记为失配 → 触发 `needsManual` → 导致 `fillSlot` 提前退出，**图片上传流程完全没被执行**。
>    （真机上图片此前从未上传成功，根源就是这个假阴性。）
> 2. **竞争等待位置错误**：`fillBody` 中「等待预填」的轮询位于 `pickLayered` 这道**门控的下游**，而门控本身只执行一次。SW 打开页面后会立刻写槽，但 X 的 composer 属于客户端渲染，首次读取时连输入框都尚未挂载，直接抛出「页面上找不到：发布正文框」硬失败。现已将该等待逻辑移入门控内部。
> 3. **标题在正文中重复 3 次**：`htmlToPlainText` 仅剥离 `<script>/<style>` 而未清除
>    `<head>/<title>`，致使 `<head><title>` 内的文本渗入纯文本；同时 `composeText` 针对 X 将显式标题前插至首行，最终形成 1（前插）+ 2（h1 + head/title）= 3 次重复。
>
> 以上三项均已修复（§四.5 详细列出了作废的旧结论、新结论及对应的实测依据）。
>
> ## ⚠️ 2026-11-17 返工（第二轮）：图片上传的「固定睡眠」假阴性
>
> 修复前述三项问题、图片上传首次真正落入发布框后，第四个插件自身问题随之暴露（详记录见 §四.5 第 4 条）：`fillImages` 在触发上传后仅固定休眠 `320ms` 便回读缩略图。实际上 X 生成缩略图需经过「读文件 → 重编码 → 上传 → 出 blob 图」整条异步流水线，**实测耗时在秒级（约 3 秒），远非 320ms**。这导致上传已成功却仍被判为「图片没落稳：上传前 0 张、上传后 0 张」，面板提示「填入失败，可重试」——而此时发布框内 `[data-testid="attachments"]`、2304×1728 的 blob 缩略图及 Remove media 按钮其实都已就位。现已将固定休眠替换为有界轮询（50 × 100ms，检测到即返回）。
>
> ## ⚠️ 2026-11-15 返工：正文填入路径整个换掉了
>
> 在 2026-11-15 之前，本文档 §四 曾认为「`execCommand('insertText')` 能落上、内部状态确实更新」。
> **该结论已被证实有误**，具体错因与修正详见 §四.3。当前正文采用**官方 Web Intent** 路径（`https://x.com/intent/post?text=…&hashtags=…`，由 X 原生逻辑完成预填），`content-x.js` 对正文**不执行任何写入**，仅做回读校验。§四.1/§四.2 中的旧结论保持原样保留，未做静默修改，以便后续复核人员对照当时的误判原因。
>
> ## 验证状态总览
>
> 本节采用与 `docs/XHS_DOM_ANALYSIS.md` 一致的三档状态口径：
> **真机已验证**（已在真机上实际测得）/ **假页验证通过**（仅在自建假页与 jsdom 中通过）/
> **真机待验**（尚未在真机量测，不可直接视作定论）。
>
> | 结论 | 状态 |
> |---|---|
> | 发布页 URL `https://x.com/compose/post` **直接进入 composer**（页面标题为 `Home / X`），不存在 tab 或 URL 参数陷阱 | **真机已验证**（2026-11-15 探针）：不同于小红书必须携带 `?target=image` |
> | `BODY_LAYERS` **四层均命中同一元素**：`data-testid="tweetTextarea_0"`、`class="notranslate public-DraftEditor-content"`、`contenteditable="true"`、`role="textbox"`、`aria-label="Post text"`、尺寸 516×96；**第 1 层 `语义·composer 可编辑框` 胜出** | **真机已验证**（探针 `bodyLayers`） |
> | 页面内可见 `contenteditable` 元素共 **2 个**（`editablesAll: {total:2, visible:2}`） | **真机已验证**（仅数量）；「存在多个 composer 时 `pickLargest` 是否会误选」仍属 **真机待验**——探针只统计了总数，未记录另一可编辑区的身份与面积 |
> | `FILE_LAYERS` 第 1 层命中（`matchCount:2 / visibleCount:2`），第 2 层 `class*=upload/media` **0 命中**，第 3 层命中（2/2）；**第 1 层 `语义·图片文件输入` 胜出** | **真机已验证**（探针 `fileLayers`）；`fileInputsAll: 2` 表明「页面唯一 file input」的假设在 compose 页并不成立 |
> | `LOGIN_LAYERS` **两层均 0 命中**且 `loginTextSeen:false` → 处于已登录状态，无登录墙 | **真机已验证**（仅覆盖已登录场景；未登录时的页面形态仍 **真机待验**） |
> | X 的 composer **确认为 DraftJS**：`[data-contents="true"]`=2、`.DraftEditor-root`=2、`.notranslate`=2、`[data-block="true"]`=2、`[data-offset-key]`=6 | **真机已验证**（探针 `draftSignals`） |
> | 发布控件真实存在：`[data-testid="tweetButton"]`=1、`[data-testid="tweetButtonInline"]`=1、`button[type="submit"]`=0 → **红线 denylist 已覆盖真实 Post 按钮** | **真机已验证**（探针 `publishControls`，**仅只读快照，未点击**） |
> | 程序化写入 DraftJS（合成 paste / `execCommand('insertText')` / `insertHTML` / 合成 `input` / `beforeinput` / `composition` / `textContent`）**全部不可靠**：即使 DOM 读回正常，X 发布时依赖的仍是另一套内部状态 | **真机已验证**（2026-11-15 返工，各项结论均经多次观测）——见 §四.3 |
> | X 原生字数环（`[role="progressbar"]` 的 `aria-valuenow`）计算公式 = `floor(len/280*100)`（经 7 个真键盘标定点验证） | **真机已验证**（2026-11-15 返工）——见 §四.3 |
> | **官方 Web Intent 是唯一可靠的正文路径**：`/intent/post?text=…&hashtags=…` 由 X 自身代码预填，内部状态天然同步 | **真机已验证**（2026-11-15 返工，9 组用例）——见 §四.4 |
> | 图片上传机制（页面侧 `new DataTransfer()` → `input.files` → dispatch `change`）在 intent 预填页可正常生效 | **真机已验证**（2026-11-15 返工）——见 §五.2 |
> | 「超长不静默截断」（300 字原样填入，面板提示「超长，需你精简或拆条」） | **假页验证通过**（`verify23.js` ④组）+ **真机已验证**（intent 预填不截断，见 §四.4 的 278 字用例） |
> | 「只填不发」红线（Post 键点击计数始终为 0） | **假页验证通过**（③④⑤⑥组均断言计数 = 0）+ **真机探针同样未点击任何按钮**（仅只读检查 Post 的 `disabled` / `aria-disabled`） |
> | 多段正文回读时**换行数会多于期望**（DraftJS 每段成块，`innerText` 在块界插入额外换行）：实测期望 18 / 读回 27，段落完好 → 「换行条数相等」**不能**作为判据 | **真机已验证**（2026-11-17 复跑）——旧结论已作废，见 §四.5 |
> | 段落结构判据 = 按块界归一的逐块比对（`blocksOf` / `blocksEqual`）：可同时捕获「段落丢失 / 压平 / 拆碎 / 顺序错」，并免疫块界额外换行与行尾空格 | **真机已验证**（2026-11-17 复跑：块级 10/10、逐块相同）+ **假页验证通过**（X5 对照组及 4 个变异组） |
> | SW 写槽与 X 渲染 composer 之间存在时序竞争：槽先到达时，`pickLayered` 门控必须自行等待（`awaitLayered`） | **真机已验证**（2026-11-17 复跑：实际复现过一次竞争，receipt 报「页面上找不到：发布正文框」；将等待移入门内后复跑通过） |
> | `<head>/<title>/<!doctype>/注释` 会在 `htmlToPlainText` 处理中渗入纯文本（曾导致标题出现 3 次）；标题已位于正文首行时不再前插 | **真机已验证**（2026-11-17 复跑：修复前标题出现 3 次，修复后为 1 次） |
> | 缩略图属于**异步流水线产物**，不会在 change 当帧出现：上传后需秒级耗时（两次只读观测分别在 ≤2.8s / ≤3.3s 窗口内出现）才生成 blob 图 → 固定休眠（`320ms`）必然将成功上传误判为失败 | **真机已验证**（2026-11-17 第二轮复跑：固定休眠下面板报错「上传前 0 张、上传后 0 张」，但同一发布框内 `[data-testid="attachments"]` / blob 缩略图 2304×1728 / Remove media 按钮均已存在）——旧结论已作废，见 §四.5 第 4 条 |
> | 缩略图等待 = 有界轮询（`awaitThumbnails`，50 × 100ms，等到即返回），增量判据保持不变 | **假页验证通过**（F3：缩略图延迟 2.5 秒到达仍判定成功）+ **真机待验**（第二轮返工后尚未复跑） |
> | 真机填写完成后能否直接点击 Post 发布 | **真机待验**（需登录态，G4 规范明确不执行；此步骤仅能由人工完成） |

---

## 一、平台契约（不是猜的，来自真相源）

X 侧的唯一契约定义在 `plugin/background/platform-adapters.js` 的 `PLATFORM_TABLE` 中。

| 字段 | 值 | 对填写的影响 |
|---|---|---|
| `url` | `https://x.com/compose/post` | **仅用于「不带正文」的开页场景**（popup 的「打开发布页」按钮及 `t_pubkit_skill.js` 的镜像比对均以此为准）。**真机已验证**（2026-11-15）：该 URL 直接落入 composer，页面标题为 `Home / X`，无 tab 或参数陷阱（小红书侧必须附带 `?target=image`）。**携带正文的稿件不走此路径**，而是使用 `routeForPlatform` 动态拼接的 Web Intent（见下一行） |
| `url`（intent 形态） | `https://x.com/intent/post?text=…&hashtags=…` | 由 service worker 开页时调用 `routeForPlatform(platform, {text, tags, autoInject})` 现场拼接（`xIntentUrl`）。**真机已验证**（2026-11-15 返工，9 组用例，见 §四.4）。在手动模式（`autoInject:false` / `'manual'`）或调用方未提供正文时，退回上一行的 compose/post |
| `titleLimit` | `0` | **X 平台无独立标题字段**。`composeText` 会将作者显式传入的 `payload.title` 合并到正文首行（`title + '\n\n' + text`；若无标题则不加空行），且仅识别显式 title，不触发标题推导链 |
| `bodyMode` | `plainText` | 正文接收纯文本及换行符 |
| `textLimit` | `280` | 超出 280 字时面板提示「超长，需你精简或拆条」，**不作截断**（intent 的 `text` 参数同样原样传入，见 §四.4） |
| `imageLimit` | `4` | 超出上限的图片不予填入，并在面板中提示超出的数量 |
| `topicMode` | `inline` | **2026-11-15 返工后**：话题通过 intent 的 `hashtags` 参数交由 X 自行展开（真机实测发布框末尾会生成 `#科技 #AI `），内容脚本**不再**向正文写入 `#tag `，也不再点击联想下拉；`applyTopics` 仅负责校验话题是否存在于框内。正文中已包含的 `#话题` 不会被重复填入 `hashtags`（由适配层 `xHashtagParam` 处理） |

由于 `titleLimit === 0`，`composeText` 返回的 `title` 为空串。因此内容脚本**不会**去查找并不存在的标题输入框，X 脚本中也没有设置标题分层。

---

## 二、选择器分层总策略

四组目标元素各自对应一条分层匹配链，按自上而下的顺序依次尝试，命中即停止；每层包含 `{name, why, sel|find}`，胜出的层名会写入面板详情、`data-pubkit-body-layer` / `data-pubkit-file-layer` 属性以及 `globalThis.__pubkitX.picks`。

| 组 | 层数 | 设计意图 |
|---|---|---|
| 正文 composer | 4 | 优先语义特征（contenteditable + role=textbox/aria-label、`data-testid^=tweetTextarea`），其次 DraftJS 类名，最后兜底全页面积最大的可编辑区 |
| 图片文件输入 | 3 | 优先 `data-testid=fileInput` / `accept*=image`（按「面积最大的可见 dialog」筛选），其次类名，最后兜底页面唯一 file input |
| 话题联想下拉 | 2 | 先匹配 `role=listbox` / `data-testid*="hashtag"` / suggest，再匹配 dropdown 类名。（原第 3 层「可见且带候选项的列表」已于 2026-11-15 移除，原因见 §三.3） |
| 登录态 | 2 + URL + 页面文案 | 检测 URL 是否命中 `/i/flow/login`、`loginButton`、login 容器，或页面是否出现 Log in/Sign up 文案 |

2026-11-15 的真机分层结果（哪层胜出、哪层落空）记录在 §三 各小节末尾；正文填入路径的真机实测则详见 §四（**2026-11-15 返工后已改为 Web Intent 预填 + 回读校验，取消原有的三级回退**）。

---

## 三、各组分层明细

### 3.1 正文 composer（4 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·composer 可编辑框` | 可见的 `[contenteditable="true"][role="textbox"]` 或 `[contenteditable="true"][aria-label]`，通过 `pickLargest` 取面积最大者 |
| 2 | `语义·tweetTextarea 容器内` | `[data-testid^="tweetTextarea"]`（包含 `tweetTextarea_0`）容器内部的 `[contenteditable="true"]` |
| 3 | `类名·DraftJS 编辑器` | `.public-DraftEditor-content[contenteditable="true"]` / `[class*="DraftEditor-content" i]`，取最大者 |
| 4 | `结构·发布表单里最大的可编辑区` | 全页所有可见 `[contenteditable="true"]` 中面积最大者 |

X 的正文区域**没有需要排除的标题框**，因此不执行 `isTitleish` 过滤（小红书侧需要执行）。

**真机结果（2026-11-15，探针 `bodyLayers`）：四层全部命中，且指向同一个元素**——
`data-testid="tweetTextarea_0"`、`class="notranslate public-DraftEditor-content"`、
`contenteditable="true"`、`role="textbox"`、`aria-label="Post text"`，尺寸为 516×96。
第 1 层胜出，符合预期设计；第 2/3 层虽同样命中（真机上的 `data-testid` 前缀与 DraftJS 类名均与推断吻合），但在当前真机环境下仅起冗余兜底作用。
全页可见 `contenteditable` 共计 2 个（`editablesAll: {total:2, visible:2}`），本次「最大可编辑区即发布框」并未发生误选；但因探针未记录另一个可编辑区的具体身份和面积，§六 第 1 条仍予以保留。

### 3.2 图片文件输入（3 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·图片文件输入` | `input[data-testid="fileInput"], input[type="file"][accept*="image"]`，**候选优先取「祖先中最近的 `[role=dialog]` 面积最大」的那一个**（若无 dialog 或面积均为 0，则退回文档流第一个） |
| 2 | `类名·上传文件输入` | `input[type="file"][class*="upload" i], [class*="media" i]` |
| 3 | `结构·页面里唯一的文件输入` | 优先取第一个可见的 file input；若均不可见则返回第一个 |

写入方式与小红书保持一致：`DataTransfer` → `input.files` → dispatch `change`；本地路径经 service worker 的 `fetchImage` 读取，远程 URL 则直接 `fetch` 转为 blob。上限为 4 张，超出部分跳过填入并记入 `notes`。

**真机结果（2026-11-15，探针 `fileLayers`）：第 1 层胜出**，`matchCount:2 / visibleCount:2`，命中元素带有 `data-testid="fileInput"`；第 2 层（`class*=upload` / `media`）**0 命中**；第 3 层（`input[type=file]`）命中 2 个。`fileInputsAll: 2` 表明 compose 页本身就存在两个 file input，第 3 层「页面唯一的文件输入」的假设在此页面已失效，实际依赖第 1 层的 `data-testid` 准确定位。

**两个 fileInput 与 dialog（2026-11-15 只读观测，返工期复核确认）**：
页面上的两个 `input[data-testid="fileInput"]` 分别位于两个 `[role="dialog"]` 内——
dialog A 尺寸为 `[0,0,1282,0]`（高度为 0，对应背景中的内联发布框），
dialog B 尺寸为 `[341,38,600,289]`（即前端真正的发布弹窗）。两者的 accept、multiple 属性相同且自身 box 均为 0×0，`shell.isVisible` 对两者都返回 true（**因此 L1 不能以 isVisible 作为门控**，必须通过 `getBoundingClientRect` 判断 `width*height > 0` 并比较面积）。
**必须选中 dialog B 内的输入框**——这正是 `content-x.js` 中 `FILE_SEL` + `nearestDialog` + `dialogArea` 的职责，`t_platform_content.js` 第 16 组 G1/G2/G3 已将「选中 B」及两条退回路径锁定。

**上传链路本身（2026-11-15 返工期真机验证通过，机制不用改）**：
在 intent 预填页中，沿用**插件原有机制**（页面侧 `new DataTransfer()` → `input.files = dt.files` → dispatch `change`）：

- `setOk:true`，X 成功接收文件（处理完毕后 X 会清空 input，使 `files.length` 归 0，属正常现象）；
- 缩略图生成：`countThumbnails` 中的 **L3 `img[src^="blob:"]` = 1**；L1、L2 均为 0（X 使用哈希类名，不含 media/preview/thumb 字面类名）；
- 移除控件：`aria-label="Remove media"`，点击移除后 L3 计数归 0。

因此缩略图回读必须采用**增量判据**（`count >= before + files.length`）：若框内原本已有图片（如用户草稿或重复填槽），绝对计数必然导致假成功。该对判据由 `t_platform_content.js` 第 15 组 F1/F2 锁定。

### 3.3 话题联想下拉（2 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·话题候选列表` | `[role="listbox"], [data-testid*="hashtag" i], [class*="suggest" i]` |
| 2 | `类名·下拉菜单` | `[class*="dropdown" i], [class*="popover" i]` |
| ~~3~~ | ~~`结构·页面里的候选列表`~~ | **2026-11-15 已删除**：该层在**空发布框、未输入任何字符**的情况下即命中右侧栏「推荐关注」（`ul[role=list]` + 3 个 `li[role=listitem]`，348×196），导致 `findSuggestion` 总是返回列表第一人——点击后可能触发页面跳转或误点 Follow，对话题联想**毫无区分度** |

**2026-11-15 返工后，X 主路径不再调用该组选择器**：话题改由 intent 的 `hashtags` 参数交由 X 自行展开，`applyTopics` 仅做存在性校验（确认话题已出现在框内）。`SUGGEST_LAYERS` / `findSuggestion` / `suggestionMatches` 仍保留在代码中，作为防止「误点列表」的安全闸门（尤其是文本核对逻辑），若未来 X 确有联想下拉出现仍可复用，`t_platform_content.js` 第 13 组也在持续测试这组逻辑。

**真机结果**：零点击观察探针（仅输入与读取 DOM）在五个时间点（空框 / 写完正文 / 输入 `#AI` / 输入 `#AI` 加空格 / 话题后继续输入）进行了扫描，**全程未见任何联想下拉出现**，前两层选择器零命中。此外真机实测 `hashtags=科技,AI` 展开时也不会弹出下拉，而是直接以纯文本 `#科技 #AI ` 追加至正文末尾。

### 3.4 登录态识别（不登录，只识别）

- URL：`/i/flow/login`、`/login`、`/signup`
- `语义·登录遮罩`：`[data-testid="loginButton"]`、login+modal 容器、二维码容器
- `类名·登录面板`：包含 login / signin 类名的容器
- 页面文案：`/(log in|sign up|sign in|登录|注册)/i`（仅检测前 4000 字，防止误扫长文）

判定规则：若 URL 命中，直接判定为未登录；否则需同时满足「命中登录层」**且**（composer 不存在 **或** 登录层覆盖 ≥50% 视口）。命中后，面板仅提示「请先登录 X，然后刷新本页」并禁用填入按钮，**既不填入也不执行登录**。

**真机结果（2026-11-15，探针 `loginLayers`）：两层均 0 命中**（无 `loginButton` / login 容器 / 二维码 / login 类名），`loginTextSeen:false`，`textHead` 内容为已登录的时间线与账号菜单而非登录页，与「已登录、无登录墙」一致。**目前仅验证了已登录场景**；未登录时发布页的真实 DOM 形态及判定分支触发情况仍 **真机待验**。

### 3.5 发布框周围的功能控件（2026-11-15 真机只读编目）

> **本节仅梳理「发布框周边有哪些控件、结构特征及安全边界」，不涉及插件代码改动。**
> 调研方法：在已登录的 X 账号下，分别对 `/compose/post`、`/intent/post`（空框及 `?text=` 预填）、`/compose/post?text=`、`/home` 内联发布框采集**只读 DOM 快照**。
> **全程未点击任何按钮、未触发 `dispatchEvent`、未修改任何输入框的值、未执行发布。**
> 控件用途完全依据文案 / `aria-label` / `data-testid` / `role` / class / SVG path / 周边文本推断；必须点击展开才能确认的一律标为 `UNKNOWN`，未为探知而触发点击。
>
> 原始工件列于本节末尾 §3.5.6；`isVisible` 逻辑逐字复用 `platform-shell.js:67-86` 的实现。
> 本轮测试视口宽度为 1296；工具栏为 `ScrollSnap` 横向列表，7 项全部可见，两侧滚动箭头均呈 `disabled`。
> 窄视口下部分按钮可能滚出可视区（基于 ScrollSnap 结构推断，尚未实测），因此**切勿使用坐标定位**。

#### 3.5.1 工具栏内（`[data-testid="toolBar"]`，7 项 + 滚动箭头）

> 工具栏结构：`div[data-testid="toolBar"]`（568×48，坐标 364,272）内部包含
> `nav[role="navigation"]`（含 `[data-testid="ScrollSnap-prevButtonWrapper"]`、
> `[data-testid="ScrollSnap-List"][role="tablist"]`、`[data-testid="ScrollSnap-nextButtonWrapper"]`）
> 以及右侧控件组（`addButton` / `countdown-circle` / `tweetButton`）。
> `ScrollSnap-List` 内每一项均为 `div[role="presentation"]`，内部再嵌套一层 button。
> 由于 X 使用 CSS-in-JS 哈希类名（`css-g5y9jx r-...`），跨构建版本会变化，**不能单独作为选择器**；
> 因此下表三层按「语义 testid → 语义 aria-label/文案 → 结构位置」排序，class 仅作人工核对参考。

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

上述按钮**均无原生 `title` 属性**，可访问名称集中在 `aria-label`（`Drafts` 为可见文本 `Drafts`）。因此获取「tooltip」时只能读取 `aria-label` 或可见文案，不可依赖 `title` 属性。

**SVG 特征**（所有按钮的 SVG 均为 `viewBox="0 0 24 24"`、`aria-hidden="true"`；不宜单独作为选择器，但可用于人工辨别同名按钮）：`Add photos or video` 为 2 条 path 的图片图标（首条为 `M15 7c1.105 0 2 .895 2 2s-.895 2-2 2...`）；`Add emoji` 为 2 条 path 的笑脸图标（首条 `M8.688 13.453...`）；`Everyone can reply` 为 1 条 path 的地球图标（`M12 1.75C6.34 1.75 1.75 6.34 1.75 12...`）；`Add post` 为加号图标（`M11 11V4h2v7h7v2h-7v7h-2v-7H4v-2h7z`）；`Close` 为 X 图标（`M10.59 12L4.54 5.96...`）；`Previous` / `Next` 为左右箭头（`M7.414 13...` / `M12.957 4.54...`）。
其余带有 testid 的按钮（GIF / Poll / Schedule / Location / Content disclosure）完整 path 记录在工件 `x-aux-01.txt` 的 `controls[].svg.paths` 中。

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

> **第 14 行的未验说明**：首页（`/home`）**内联发布框是否会渲染 `countdown-circle` 尚未验证**——现有真机证据全部采自弹层 / composer 形态（§3.5.4 已说明「空框时无字数环；有正文时内联框是否出现 `countdown-circle` 尚待验证」）。若内联框根本不渲染该节点，L1 将始终 miss 并固定回落到 L2 距离兜底。这在行为上属于**优雅降级**（L2 本身可正常接管，不会出错），但也意味着**不可将 `strategy !== 'scoped'` 视为异常**——内联框恒定返回 `'nearest'` 是预期表现，而非探针失效。

**@ 提及与 # 话题均无独立工具栏按钮。** 工具栏 7 项中不包含 @ 或 # 入口；编辑器上的 `aria-controls="typeaheadDropdownWrapped-0"`（空框时观测过 `-4`，有正文时观测过 `-0`，随实例编号递增）指向输入 @/# 后触发的 typeahead 容器，但因本轮未输入触发字符，下拉未渲染。话题目前仍通过 intent 的 `hashtags` 参数传入（§3.3），页面上不存在专用的「话题按钮」。

**本轮未出现的控件**（仅记录「空框状态下未观测到」，不作定论）：`Tag people`、`Alt text`、独立的 `Mention` / `Hashtag` 按钮。`Alt text` 可能仅在上传媒体后出现，本轮未传图，故未验证。

#### 3.5.3 安全定性汇总

| 定性 | 控件 | 处理 |
|---|---|---|
| `PUBLISH` | `tweetButton`、`tweetButtonInline`（可见文案 `Post`） | **严禁点击或填入**；`platform-shell.js` 的 denylist 已包含这两个 testid |
| `RISKY` | `scheduleOption`（`Schedule post`） | 允许配置，但**必须经过二次确认**；定时设置会使帖子在未来自动发出 |
| `CONFIG` | `Add photos or video`、`Add a GIF`、`Add poll`、`Add emoji`、`Tag location`、`Content disclosure`、`Everyone can reply`、`Previous`/`Next`、`countdown-circle`、`fileInput` | 允许填入或读取，但必须配备回读校验；点开后的子面板本轮未验 |
| `UNKNOWN` | `addButton`（`Add post`）、`unsentButton`（`Drafts`）、`app-bar-close`（`Close`），以及所有「点击后才渲染」的面板/选项 | 禁止自动触碰；需先完成一轮「人工单次点击」验证后再做决定 |

> **现有 denylist 的附带保护**：`platform-shell.js` 的 `isPublishControl` 会对长度 ≤24 字的 `aria-label` 执行 `/(发布|发表|立即发布|确认发布|投稿|post|publish|tweet)/i` 匹配，因此 `Schedule post` 与 `Add post` 的 `aria-label` 均因包含 `post` 而**被 `safeClick` 拦截**。这虽在安全侧提供了额外防护，但也意味着将来若要支持 `Schedule post`，**无法直接复用 `safeClick` 的默认判据**，必须另设受控入口并严格保留二次确认（RISKY）。

各 `UNKNOWN` 控件的具体原因如下：

- **`Add post`**：仅能通过 `aria-label` 推测其用途为「新增一个 composer/线程」；点击后是否生成 `tweetTextarea_1`、是否将单帖转为线程、是否干扰 `pickLargest` 均未验证。插件仅处理单帖发布，该按钮非填入目标，**切勿点击**。
- **`Drafts`**：草稿列表/导航入口，点开后可能加载或切换草稿从而覆盖当前 composer 内容，本轮未验，**切勿点击**。
- **`Close`**：用于关闭 composer，存在丢失已填内容的风险，插件**绝对不应点击**。
- **所有点击后才渲染的面板**：包括 GIF 搜索、投票编辑器、emoji picker、定时选择器、地点选择器、Content disclosure 选项、回复限制选项、草稿列表等。这些面板均属点击后懒渲染，本轮只读快照中并不存在，故无选择器也无回读判据，切勿凭经验臆测补全。

#### 3.5.4 四个问题的答案

**Q1：这些控件在 `/intent/post?text=…` 和 `/compose/post` 两个页面上都在吗、形状一样吗？**

**均存在，且形态一致。** 两个页面都会渲染同一个 `[role="dialog"]`（600×289，坐标 348,39）和同一个 `[data-testid="toolBar"]`（568×48，坐标 364,272）；工具栏内 7 项的 `data-testid`、`aria-label`、排列顺序与盒尺寸完全相同；`Everyone can reply`、`Drafts`、`Close`、`tweetButton` 也均在场。

条件控件的表现也完全一致：正文非空时，两页均会渲染 `[data-testid="addButton"]`（`Add post`）与 `[data-testid="countdown-circle"] [role="progressbar"]`（字数环）；空框状态下两者均不出现。本轮分别用 `/intent/post?text=pubkit aux probe 123` 与 `/compose/post?text=compose-marker-456` 两个不同标记进行验证，均正常完成预填并出现这两个条件控件。

> **一个与既往认知不同的发现**：`/compose/post?text=…` **同样支持 `text` 参数**，并非只有 `/intent/post` 才能识别。§一 所述「带正文的稿件不走 compose/post」属于**插件自身的路由策略**，而非平台接口限制。本轮仅如实记录该事实，未改动路由，插件继续走 intent 路径依然成立。

结论：插件在任一页面操作这些控件均可成立；现有 intent 路径无需因控件差异而调整。

**Q2：媒体上传按钮点下去会弹出什么？**

**`UNKNOWN`（本轮禁止点击，无法实证）。** 仅从当前 DOM 可获取的线索如下：

- `button[aria-label="Add photos or video"]` 紧邻在 `input[data-testid="fileInput"]` 之后（为其**紧邻下一个兄弟**），二者同处于 `div[role="presentation"]`（toolBar 第 1 项）内；
- 该 input 为 `type=file`、`accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime"`、`multiple`、尺寸 0×0；
- 按钮带有 `aria-haspopup="menu"` 和 `aria-expanded="false"`，但**无 `aria-controls`**；
- 当前 DOM 树中不存在任何 `[role="menu"]` 节点。

由此不能排除两种机制：① 按钮直接触发隐藏 file input 打开文件选择器；② 按钮先弹出菜单，再由菜单进入文件选择器。考虑到 input 紧邻在侧且无 menu 节点，**倾向于 ①**，但因未实测点击，不作为定论。插件当前方案（直接向 `input[data-testid="fileInput"]` 注入 `DataTransfer` 并派发 `change`）并不依赖此结果，应继续沿用，不要改为点击按钮。

**Q3：「谁可以回复」这类下拉，选项有哪些？**

**`UNKNOWN`（DOM 中无法读取）。** 该控件为 `button[aria-label="Everyone can reply"]`，不带 `data-testid`、`aria-haspopup` 或 `aria-expanded`。全页检索 `[role="menu"] / [role="listbox"] / [role="option"] / [role="menuitem"] / [role="menuitemradio"]` 均为空（`menuNodes: []`）。可见选项列表**不在当前 DOM 中**，应为点击后动态渲染；本轮不执行点击，故无法读取。当前仅能确认默认值为 `Everyone can reply`，切勿猜测其余选项文案，待后续允许人工单次点击时再记录选项节点。

**Q4：首页内联发布框（`x.com/home` 那个）也有这些控件吗？**

**工具栏完整存在且形态与弹窗一致；回复限制控件虽在 DOM 中但未聚焦时不可见；`Drafts` 与 `Close` 不存在。**

- 内联发布框不在 `[role="dialog"]` 内：整体容器 518×115（348,58），文本为 `What’s happening?Everyone can replyPost`；编辑器呈收起状态，尺寸 514×28（350,75）；工具栏 `[data-testid="toolBar"]` 尺寸 518×48（348,117）。
- 工具栏 7 项与弹窗完全一致：`Add photos or video`（含隐藏 fileInput）、`Add a GIF`、`Add poll`、`Add emoji`、`Schedule post`、`Tag location`（disabled）、`Content disclosure`，其顺序、`data-testid`、`aria-label` 均相同。
- `[data-testid="tweetButtonInline"]`（Post）存在，空框状态下 `disabled=true / aria-disabled=true`。
- `Drafts`（`unsentButton`）与 `Close`（`app-bar-close`）**均不存在**，二者为 dialog 弹窗独有。
- `Everyone can reply` 按钮**存在于 DOM 中**（`button[aria-label="Everyone can reply"]`），但 `isVisible` 判定为 false：按钮自身及所在行的 `visibility` 均为 `hidden`，且该行 `opacity` 为 0、高度为 0。推测其仅在聚焦后显示，**本轮未做聚焦测试，尚待验证**。
- 空框状态下无 `addButton`（`Add post`）；内联框输入正文后是否出现，**尚待验证**。
- 空框状态下无字数环；内联框输入正文后是否渲染 `countdown-circle`，**尚待验证**。

#### 3.5.5 未验清单（点开才知道的，下一轮再做）

1. 媒体按钮点击后是直接呼出文件选择器还是弹出菜单（Q2）。
2. GIF 搜索面板、投票编辑器、emoji picker、定时选择器、地点选择器、Content disclosure 选项及草稿列表的 DOM 结构与回读判据。
3. 「谁可以回复」下拉的具体选项列表（Q3）。
4. 点击 `Add post` 后的真实行为（是否生成 `tweetTextarea_1`、是否切换为线程模式）。
5. 内联发布框聚焦后 `Everyone can reply` 是否变为可见，以及有正文时 `addButton` 与字数环是否出现。
6. `Schedule post` 是否要求正文非空；`Tag location` 禁用是否为全账号通用状态；`Content disclosure` 是否面向所有账号开放。
7. 上传媒体后是否会出现 `Alt text` 或 `Tag people` 控件（本轮未上传图片）。

#### 3.5.6 工件

本节相关脚本与落盘输出均保存在 `本机探针目录（原始输出未随仓库提供）/` 目录下：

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

**收尾（不留痕迹）**：`x-aux-05` 跑完时浏览器仍停留在 `/intent/post?text=…`，随后通过 `x-aux-06` 重新导航至不带参数的 `/compose/post`、`/intent/post` 与 `/home` 进行复验。三页均为空框状态：编辑器内仅余 DraftJS 空行（`innerText` 为 `\n`，`isBlank:true`）；`/compose/post` 与 `/intent/post` 的两个 Post 按钮及 `/home` 的 `tweetButtonInline` 均处于 `disabled`；`addButton` 不存在；无任何 `blob:` 或 `data:` 缩略图（唯一 `http:` 图片为账号头像）；`unsentButton` 文案仍为 `Drafts`，无草稿计数。详情见 `x-aux-04.txt` 与 `x-aux-06.txt`。

---

## 四、正文填入：三级回退（**已整个作废**）→ Web Intent 预填 + 回读校验

> ### ⚠️ 2026-11-15 更正（先读这段，再看 4.1/4.2）
>
> **本章 4.1/4.2 曾得出「`execCommand('insertText')` 能落上、内部状态确实被更新」的结论，该结论已被证实错误。** 核心误区在于：**当时仅以 DOM 回读作为判断依据**。DraftJS 的 `textContent` 与 `data-block` 结构同步更新，只代表「文字进入了渲染树」，**并不代表 X 点击发布时读取的内部状态也同步更新了**——而后者才是决定发布内容的唯一关键。改用 X 原生字数环作为判据（§四.3）后，同一条 `execCommand` 路径的真实表现从「成功」跌落为「DOM 显示 28 字、内部仅识别 17 字」。
>
> 为保留完整的真机观测脉络，4.1/4.2 **保持原样不作静默删改**，仅标注其判据失效；更正后的分析与唯一可用方案见 §四.3 / §四.4。在代码实现上，`content-x.js` 的 `fillBody` 已不再执行任何写入操作，三级回退及「两轮 execCommand 重写自愈」整条路径均已移除。

DraftJS 属于受控编辑器，写入 DOM 未必能同步进入其内部 state，因此原方案按可靠性设计了三级回退，并在**每级操作后执行回读**，要求读回字数与原文相符（`sameText`，忽略末尾空白差异）方判定成功：

| 级 | 路径 | 做法 | 之后等待 |
|---|---|---|---|
| ① | `paste` | `shell.pasteHtml`：`new DataTransfer()` → `setData('text/html', textToHtml(value))` + `setData('text/plain','')` → `new ClipboardEvent('paste', {clipboardData, bubbles, cancelable})` → focus + dispatch | 200ms |
| ② | `execCommand` | 先睡 100ms 让残留选区稳定，再 `setEditableText`（focus → selectAll → `execCommand('insertText')`） | 120ms |
| ③ | `type` | `shell.typeText` 逐字敲键盘 | 150ms |

刻意将 `text/plain` 置空，是因为 DraftJS 会优先读取 `text/html`，此举可防止其走纯文本分支把换行符折叠为空格（假页 `verify23.js` ③组断言已验证 `paste` 路径可保留 `\n\n`）。

### 4.1 真机上这三级各自发生了什么（2026-11-15 量到）

**真机实测顺序与 G4 初期的设想恰好相反**：第 ① 级粘贴未能落字，反而是第 ② 级 `execCommand('insertText')` 干净地落上了文字。

| 级 | 真机结果 | 证据 |
|---|---|---|
| ① `paste` | **没落上。** 事件派发成功（`dispatched:true`），读回 **0 字**；DraftJS 渲染结构原样不动（`draftBlockCount` 前后都是 2，`htmlPrefix` 一字未变），`tweetButton` 前后都停在 `disabled:true / aria-disabled="true"` | `x-writetest.txt` ①。这一级跑在**完好的 composer**上（`htmlPrefix` 就是完整的 `<div data-contents="true"><div data-block="true" …>`），所以结论没被污染 |
| ② `execCommand` | **落上了。** 读回 14 字；`[data-contents="true"]` 还在，`[data-block="true"]` = 1、`[data-offset-key]` = 3，`textContent` 与 `innerText` 都等于插入的标记，innerHTML 开头仍是 `<div data-contents="true"><div class="" data-block="true" data-editor="…" data-offset-key="…">`；`tweetButton` 从 `disabled:true / aria-disabled="true"` 变成 `disabled:false / aria-disabled=null` | `x-level2-isolated.txt`（在**新加载的完好 composer 上单独复跑**，`execReturned:true`） |
| ③ `type` | **不可判定。** 同一轮串联跑里读回 0 字，但那一步开跑时 composer 的 innerHTML 已被前两级的清理毁成 `<br>`，测的已经不是 DraftJS 了 | `x-writetest.txt` ③ |

表面上看，文字似乎进入了 DraftJS 内部 state——DraftJS 保留并重绘了自身结构，且 Post 按钮解禁也像是内部状态同步的信号。

因此当时认为 `fillBody`「先 paste → 回读不符落 ② → 再不符落 ③」的顺序**依然正确**：真机上 ① 失败后回读 0 字，会自动降级到 ② 并在真机上落字。当时误以为只是 `platform-shell.js` 中 `pasteHtml` 上方的注释把方向写反了（称 `insertText` 会导致内部状态脱节、粘贴才是唯一可靠路径），并于 2026-11-15 按实测修订了该注释，**未改动任何代码**，维持了三级顺序与回读判据。

此外还观测到一个细节：全程测试中 `tweetButtonInline` **始终保持** `disabled:true / aria-disabled="true"`，即便在第 ② 级成功落字、`tweetButton` 已解禁时也未改变。因探针未记录其页面位置，当时「解禁判据应读取哪个按钮」仍未定论，唯一测得的解禁信号来自 `tweetButton`。

### 4.2 串联跑会自毁：一个差点得出错误结论的假象

`writeTest()` 按顺序执行三级测试，并在每级之间调用 `execCommand('delete')` 清场。**该 delete 操作会连带破坏 DraftJS 渲染的 `<div data-contents="true"><div data-block="true">` 结构**：待第 ② 级开始时，`htmlPrefix` 已变成空串且 `draftBlockCount` 归 0；到第 ③ 级时仅剩 `<br>`。

这导致第 ② 级在串联测试中表现出「DOM 仅存裸文本节点、DraftJS 结构丢失」的假象——看似经典的「DOM 有字但内部状态未更新」，**实则是前一级清场操作造成的污染，并非真机真实特性**。将第 ② 级剥离到新加载的页面单独复跑（`x-level2-isolated.txt`）后，结构完整且 Post 解禁，结论一度反转。隔离复跑还顺带发现：单次 `execCommand('delete')` **无法**彻底清空内容（`cleaned.residual` 残留 `pubkit-probe-pubkit-probe-B`，`innerHTMLLen` 为 293），必须追加第二轮 delete 才能真正清零（`x-cleanup.txt`：无残留、`innerHTMLLen` 为 0、两个 Post 按钮均恢复 `disabled:true / aria-disabled="true"`）。

**当时总结的教训**：在 DraftJS 中验证「落值是否进入内部状态」，要么每一级都在**新加载页面**上独立测试，要么以 Post 按钮解禁作为信号；切忌在同一次串联测试中直接观察 innerHTML 形态，因为清场步骤本身会破坏 DOM 结构。

> **2026-11-15 补记**：上述教训仍不够彻底。后续真机复测证实，即使**「新加载页面单独跑」+「Post 解禁」+「innerHTML 形状完好」三项全过，内部状态依然可能是错的**（§四.3）。唯一可信的判据是 **X 原生的字数环**。Post 解禁只能说明「编辑器认为当前非空可发」，无法证明「编辑器认可的内容与我们写入的内容完全一致」。

### 4.3 2026-11-15 更正：程序化写入全部不可靠，以及字数环这个判据

**更换判据后，原有结论被彻底推翻。** 此前所有「落上与否」的判断均依赖「回读 `textContent` 与原文一致」。真机复测表明，即便回读完全一致，X 点击发布时读取的也**并非**这份 DOM 文本。唯一能够区分「DOM 表面有字」和「X 内部真正认字」的外部信号，是 composer 上方的**字数环**——即 `[role="progressbar"]` 的 `aria-valuenow` 属性。

**字数环的标定（通过 7 个真键盘逐字输入点位测量）：**

| 真键盘敲入的字数 | 环 `aria-valuenow` | 反推字数（`valuenow/100*280`） |
|---|---|---|
| 10 | 3 | 8.4 |
| 27 | 9 | 25.2 |
| …（共 7 点，全部落在同一映射上） | | |

实测确认映射关系为 **`floor(len / 280 * 100)`**（X 以 280 字为上限折算百分比）。7 个标定点全部吻合，因此字数环可作为「X 实际识别字数」的可靠度量。

**用字数环重新校验各条程序化写入路径（均经多次观测）：**

| 写入方式 | DOM 读回 | 字数环 | 结论 |
|---|---|---|---|
| 塌缩到末尾 + `execCommand('insertText')` | 28 字 | **6**（≈17 字） | 内部状态没跟上 |
| 全选 + `execCommand('insertText')` | 28 字 | **6**（≈17 字） | 同上 |
| `textContent` 兜底 | 28 字 | **不存在**（编辑器未注册） | 更糟：编辑器压根没接管 |
| 真键盘敲 10 字 | 10 字 | 3 | 标定点，吻合 |
| 真键盘敲 27 字 | 27 字 | 9 | 标定点，吻合 |

**首次写入时的异常形态并不固定**（通常在写入后 0～600ms 内异步发生）：有时末行重复（28→41），有时首行丢失（28→14），有时末行被插入到首行末尾（20→26）。
**以下路径已全部通过真机实测排除，切勿恢复任何一条**：合成 paste、`execCommand('insertText')`、`execCommand('insertHTML')`（文本翻四倍）、合成 `input` 事件（`typeText`，一字未落）、合成 `beforeinput`（`defaultPrevented=false`，DraftJS 不接收）、合成 composition 事件（不落字）、`textContent`（直接导致发布框失活）。首页内联发布框与 `/compose/post` 弹窗的行为一致，同样不可靠。

**旧结论为何出错**：`textContent` 与 `data-block` 结构只是 DraftJS 的**渲染输出**，而非其 editor state；X 发布时读取的是 editor state。外部写入可以污染渲染树，却无法驱动 editor state 同步。因此「DOM 读回一致」从来不是「发布内容正确」的充分条件——在受控编辑器中验证落值，必须依赖**平台自身维护**的状态指示器（此处即字数环）。

### 4.4 唯一可用的路径：官方 Web Intent（真机实测通过）

`https://x.com/intent/post?text=<urlencoded>&hashtags=<逗号分隔>`
该路径由 **X 自身代码**负责将文本填入发布框，内部状态天然保持同步。真机实测覆盖如下：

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

**由此，`content-x.js` 的 `fillBody` 职责简化为纯回读校验**：读取当前正文 → 与「期望文本」比对 → 一致则返回 `ok:true, path:'intent'`（零字节写入）；若不一致则明确报错并置位 `needsManual`，引导用户手动粘贴。其中「期望文本」等于稿件正文加上 intent 的 `hashtags` 展开后缀（`#科技 #AI`），因此内容脚本需解析当前页面 URL 中的 `hashtags` 参数（见 `hashtagsFromUrl`）——若忽略 URL 携带的话题，正常预填反而会被误判为失配。

**URL 拼接位置**：由 `plugin/background/platform-adapters.js` 的 `xIntentUrl` 负责（service worker 开页时调用 `routeForPlatform(platform, {text, tags, autoInject})`）。`PLATFORM_TABLE` 中原有的 `https://x.com/compose/post` **保持不变**，继续服务于 popup「打开发布页」按钮（无正文场景），并作为 `t_pubkit_skill.js` 镜像比对的基准。

**超 280 字不截断**：正文原样写入 URL 的 `text` 参数，原因有二：① 静默截断违反仓库红线，超限提示需经 `composeText.overLimit` → SW notes → 面板红条逐级上报；② 若在此处截断，X 会预填截断后的文本，导致回读校验必然失配，面板错误地报出「没有预填成功」。原样传入可确保回读结果、面板字数与 X 字数环三者保持一致（超限由 X 自行提示）。

**手动模式（`autoInject:false` / `'manual'`）不携带正文**：该模式的语义是「仅展示预览卡，等待用户点击一键填入」，若在 URL 中带入正文，会导致用户尚未点击时发布框内已有内容。相应的代价是该模式下 X 必须由用户手动粘贴，面板会通过 `needsManual` 分支明确提示状态为「待你手动粘贴正文」。

一旦预填失败（`fillBody` 回读失配，或页面未能带出 `hashtags`），整笔 `fillSlot` 即判定失败并置位 `needsManual`，面板状态切换为「待你手动粘贴正文」，按钮文案变为「重新检查」——**不再**沿用「填入失败，可重试」：因为重试只会重复执行无效的读取，引导用户手动粘贴才是唯一有效的后续动作。**系统中不存在「看似填上、实则未填」的静默成功路径。**

其余步骤的判据与小红书一致（见 `XHS_DOM_ANALYSIS.md` §四）：图片满足 `imgRes.count < imgRes.files` 即判失败；话题失败仅写入 `notes`；`charCount > 280` 时面板提示「超长，需你精简或拆条」且正文原样保留；一切正常则显示「已填好，待发布」并向 SW 回传 `draftResult` 回执。幂等指纹同样采用 `key + draftId + title + html`（不含 `writtenAt`）。

### 4.5 2026-11-17 真机复跑：四条旧结论作废 / 四处代码修好

**测试方式**：在 ego lite（已登录账号）中通过 CLI 整链投递真实稿件（`skill/pubkit/cli.js publish … --platform x --browser ego`，包含 1 张内联 dataURL 图片及封面），内容脚本仅做只读校验。**全程不点击任何按钮、不发布任何内容**；探针仅通过 `evaluate` 读取 DOM，发布按钮的 `disabled` / `aria-disabled` 也只读不写。

**核心结论：Web Intent 预填本身从未出错，故障全部源于插件自身的四个误判。**

| # | 旧结论（作废） | 真机实测 | 新结论 | 代码改动 |
|---|---|---|---|---|
| 1 | `fillBody` 的换行守卫：`wantLines === gotLines`，「换行数不等 = 预填坏了」 | 同一篇稿期望 **18** 个换行、读回 **27** 个，而段落完好：切成块之后两边都是 **10 块**、前 9 块逐字相同，只有最后一块因为 X 追加话题后缀而不同（`expectedText` 已经把这段后缀算进期望，所以块比过得去） | DraftJS 每段一块，`innerText` 在**块界**多插换行 → 换行条数必然偏多。判据换成**按块界归一的逐块比**（`blocksOf` 切块 + 丢空块 + 折块内空白 + 逐块比），不是把 `===` 改成 `>=` | `content-x.js` 的 `blocksOf` / `blocksEqual` / `fillBody` |
| 2 | 「等预填」的轮询放在 `fillBody` 里就够了 | 真机 receipt：`填入失败：页面上找不到：发布正文框、图片文件输入框`——槽到达时 composer 还没渲染；同一个 URL 过几秒再点「重新填入」一切都好 | 轮询必须挪到 `pickLayered` 这道**门里**（门自己等预填完成）。门只跑一次，跑的时候框没渲染出来就是硬失败，下游轮询一次都没机会跑 | `content-x.js` 的 `awaitLayered` + `fillSlot` |
| 3 | `htmlToPlainText` 只删 `<script>/<style>` 就够；X 的标题前插进正文首行是设计 | 测试稿 `<head><title>` 与正文 `<h1>` 同文，标题在发布框里出现 **3** 次 | `<head>/<title>/<!doctype>/注释` 要在剥标签**之前**连内容删掉（标签被整体剥掉、**标签间的内容留下**，所以标题文字会漏进纯文本）；标题已经写在正文首行时不再前插 | `fill-rules.js` 的 `htmlToPlainText` + 新增 `startsWithLine`；`platform-adapters.js` 的 `composeText` |
| 4 | 图片上传的等待：`setInputFiles` 后固定睡 `320ms` 就回读缩略图，「没看到缩略图 = 上传失败」 | 同一天第二轮复跑（p13 / p14 / p15 三个发布框）：面板说「上传前 0 张、上传后 0 张」，而同一个发布框里 `[data-testid="attachments"]` 在、blob 缩略图在（2304×1728、渲染 501×376、在 attachments 里）、`aria-label="Remove media"` 按钮在。两次只读轮询（100ms 间隔）量到缩略图分别在不晚于 2.8 秒 / 3.3 秒时已经在，而上传后 320ms 时三层计数全是 0——晚一个数量级 | 缩略图是「读文件 → 重编码 → 上传 → 出 blob 图」这条异步流水线的产物，不是 `change` 的同一帧。固定睡眠把**已经成功**的上传判成失败（用户被叫着「重试」，而重试只会再传一张）。换成有界轮询 `awaitThumbnails`（50 × 100ms，等到就返回，超时把「等了多久仍没多出来」一起报），增量判据不变 | `content-x.js` 的 `awaitThumbnails` + `fillImages` + 诊断文案 |

**真机实测数值（2026-11-17，同一篇 356 字测试稿，只读探针）：**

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

**块比对能同时捕获两类故障的原因**（优于将 `===` 放宽为 `>=`）：

- 块数减少 → 发生段落丢失，或多段被合并为一段（压平后 10 块变成 1 块）；
- 块数增多 → 原有段落被异常拆碎；
- 某块内容不一致 → 段落文本篡改或顺序错乱（即使未少块仅调换位置，换行总数判据也无法察觉，块比对则能精准捕获）；
- 块界额外插入的换行与行尾空格 → **不视为差异**（真机回读正是此形态）。

**等待逻辑必须置于门控内部的原因**：`pickLayered` 门控在 `fillSlot` 中仅执行一次（`BODY_LAYERS` 与 `FILE_LAYERS` 各一次）。SW 采用「先 `tabs.create` 获取 tabId、再写分槽」的流程，槽数据到达时 X 的 composer 往往尚未渲染完毕。旧实现将等待放在门控下游的 `fillBody` 中，导致门控一旦失败整笔流程直接退出，下游等待根本无从执行。改造后 `awaitLayered` 在门控内部轮询，直到元素挂载且（仅限 intent 页面且稿件含正文时）框内已出现文字；对于非 intent 页面（手动模式的 `/compose/post`），因不存在 X 自动预填的承诺，空框即直接按失败返回而不空等。轮询上限为有界的 24 × 200ms。

**图片等待单独列为第四条的原因**（2026-11-17 第二轮）：前三条修复后，图片虽已成功落入发布框，面板却依旧报错「图片没落稳」，根源在于上传后仅固定休眠 320ms 就回读缩略图。实测 X 缩略图呈秒级延迟（两次只读轮询分别在不晚于 2.8 秒与 3.3 秒时才检测到），而 320ms 时三层计数全为 0。这一教训与第 1、2 条如出一辙：**「未检测到」不等于「未发生」，客户端异步渲染的产物必须配合有界等待，并在诊断中明确报告实际等待时长**。新轮询窗口设定为 5 秒（50 × 100ms），在 3 秒左右的实测延迟基础上留出一倍余量；若超时，诊断信息将附带 `（等了 N ms 仍没多出来）`，替代原先「可能是媒体区还没渲染完」的模糊猜测。

**单元测试覆盖情况**（`tests/t_platform_content.js`）：第 18 组 X5 包含对照组与四个变异组（A 压平 / B 整段丢失 / C 块界多插换行=真机形状 / D 顺序错）；新增第 19 组验证「门控自等预填」的三种时序（composer 延迟 600ms 到达 → 含图片在内正常填好；composer 永不出现 → 有界等待后报「页面上找不到」而非「没有预填成功」；非 intent 页不空等）。第 15 组 F1/F2/F3 锁定图片增量判据与**延迟缩略图**行为（F3：缩略图 2.5 秒后才出现 → 必须等待至其出现再判成功，且实际等待耗时 >= 2000ms）。`tests/t_fillrules.js` 锁定 `<head>/<title>/doctype/注释` 连同内容剥离及 `startsWithLine`；`tests/t_platform_adapters.js` 锁定「标题已在正文首行时不前插」以及完整 HTML 文档形态下标题仅出现一次。

---

## 五、E2E / 单测断言清单（假页）

**`tests/e2e/verify23.js`（真实 Chrome + HTTPS 假页 + host-resolver 将 x.com 映射至本地，2026-11-25 实跑：109 条全过）**
该文件总用例数曾随小红书侧扩展而递增（2026-11-15：47 → 57 → 79；当前 109），最新总数以 `发布检查清单` §三 为准。其中涉及 X 的共以下 54 条断言：
- ③组 21 条：面板正常挂载、平台标识为 x、URL 为 Web Intent、假页按 intent 完成预填（首行=折入标题 / 保留换行 / 换行条数 / hashtags 展开）、获取 tabId、槽写入成功、状态为「已填好，待发布」、详情注明正文源自 X 的 Web Intent（路径 x:intent）、正文落入 composer（首行 + 正文行 + 换行保留 + 回读换行条数）、缩略图 1 张、话题由 X 自行展开（#科技）、**Post 点击计数 = 0**、正文命中「语义·composer 可编辑框」、文件输入命中「语义·图片文件输入」、无脚本异常；
- ④组 5 条：300 字超长 → 面板提示「超长，需你精简或拆条」、详情说明正文已原样填入（未截断）、框内完整保留 300 字、Post 点击依旧为 0、无异常；
- ⑤组 4 条：登录页显示登录提示、无 composer、未点击 Post、无异常；
- ⑥组 2 条：小红书页面不消费 x 平台的槽、跨平台场景下未触发发布；
- ⑨组 22 条：预填缺失或延迟的三态验证（⑨-A 延迟预填被 intent 页 8×150ms 轮询接住后状态为「已填好，待发布」；⑨-B intent 页未预填 → 状态「待你手动粘贴正文」并附期望/实际字数及媒体区 0 张；⑨-C 非 intent 页仅读取一次同样明确判败；三组均断言 Post 计数 = 0 且无脚本异常）。

**`tests/t_platform_content.js`（jsdom）**中与 X 相关的用例（**具体条数以 `发布检查清单` §三 为准，此处不单独计数**）：
- 第 4 组 X1：Web Intent 预填 → 仅做校验、**execCommand 计数 = 0**、路径 `x:intent`；
- 第 4-b 组 X3：预填配合图片正常上传；
- 第 5 组：超长提示文案 + 300 字不截断 + 发布键 0 次 + 零 execCommand；
- 第 8 组：xhs 脚本不消费 x 槽；
- 第 10 组 X2：预填失败 → 触发 `needsManual` + 「请手动粘贴」+ 零 execCommand；
- 第 10-b 组 X2b：intent 页但 X 未填上 → 同样明确判败；
- 第 10-c 组 X1b：compose 页框内已是当前正文 → 零写入、路径 `x:prefilled`；
- 第 12 组 X4：话题仅校验、侧栏列表点击计数 = 0；
- 第 12-b 组 X4b：话题未进框 → 记入 notes，仍不点击任何元素；
- 第 13 组：联想下拉匹配错误容器时，文本核对闸门依然生效；
- 第 15 组 F1/F2：图片增量判据（运行于 intent 预填页）；
- 第 16 组 G1/G2/G3：存在两个 fileInput 时选中最大 dialog 内的输入框；
- 第 18 组 X5：段落结构判据（对照组 + 变异组 A 压平 / B 整段丢失 / C 块界多插换行=真机读回形状 / D 顺序错，另直接锁定 `blocksOf` / `blocksEqual`）；
- 第 19 组：门控自等预填（composer 晚到 → 含图正常填好；composer 永不出现 → 有界等待后报「页面上找不到」；非 intent 页不空等；元素已在场时零等待）。

> **2026-11-15 返工清理的用例**：原第 10/11 组测试「首次写入被 DraftJS 破坏 → 两轮 execCommand 重写自愈」，原第 13 组测试「逐字输入不在回退链上」。因两条路径均已被真机实测否定（§四.3），相关用例已一并删除，避免误导后续维护。

---

## 六、已知不确定点（都是真机才能定的）

1. **`data-testid="tweetTextarea_0"` 的下标会变。** 在 X 的多推文串中，第二个输入框会变为 `tweetTextarea_1`。第 2 层采用前缀匹配 `[data-testid^="tweetTextarea"]` 可兼容下标变化，但若**同一页面同时存在多个 composer（如回复框 + 发布框 + 私信框）**，`pickLargest` 或「第一个可见」仍可能误选回复框。真机若复现该问题，需结合页面 URL（`/compose/post`）进一步收窄 scope。
   **2026-11-15 部分解除**：compose 页上第 1 层（语义）与第 3 层（DraftJS 类名）均独立命中了同一 composer，即便 `tweetTextarea_0` 下标变化，这两层也能兜住；尚未解除的是「多 composer 并存时谁的面积最大」——全页可见 `contenteditable` 有 2 个，探针仅记录了总数（`editablesAll`），未分别记录其身份与面积。
2. **`input[data-testid="fileInput"]` 可能一页多个。** 时间线中每条推文卡片均自带 fileInput，第 1 层若仅用 `querySelector` 取首个元素可能误中其他卡片，且第 3 层「页面唯一 file input」的假设在时间线同样不成立。
   **2026-11-15 已实测确认**：compose 页本身就有 `fileInputsAll: 2`，第 1 层与第 3 层均为 `matchCount:2 / visibleCount:2`，说明「页面唯一」的假设**在发布页也已不成立**，目前完全依赖第 1 层的 `data-testid="fileInput"` 定位（探针仅输出了选中元素的属性，未验证第 1 层取到的带 `fileInput` testid 的元素是否直属发布框，具体归属已在返工期另行复核补全）。
3. ~~**真机上第 ① 级粘贴不落上——已量到，但「为什么」没挖。**~~ **2026-11-15 整条作废**：
   先前关注「X 的 `onPaste` 为何不接收合成事件」，如今已无探究必要——因为**所有**程序化写入路径在真机上均不可靠（§四.3），并非只有粘贴如此。已实测排除合成 paste、`insertText`、`insertHTML`、合成 `input` / `beforeinput` / `composition` 以及 `textContent`，无需再尝试通过「补 `text/plain`」或「调整 `InputEvent` 参数」去复活它们。那条路的终点就是 §四.3 表格里那一行。
4. **`public-DraftEditor-content` 类名带 hash 后缀的可能。** DraftJS 默认不附加哈希，但若 X 后续切换为 CSS Modules，第 3 层的 `[class*="DraftEditor-content" i]` 依然可以命中。
5. **280 字是按 `text.length` 计算的**，与 X 官方的加权规则（URL 恒计 23、CJK 计 2、emoji 计 2）存在差异。因此可能出现「面板未提示超长，但 X 侧判定超长」的情况——面板超长提示仅作为**保守下限**，并非精确平台字数。该已知偏差不在 G4 范围内修复。
   **2026-11-15 补充**：引入字数环这一精确判据（`floor(len/280*100)`）后，理论上可将面板计数替换为字数环读数；但因字数环仅在 composer 挂载后才渲染，而面板需要在填入**之前**即给出超限提示，故暂未采用，留作后续优化选项。
6. **图片上限 4 张** 与 X 实际限制（单张图片或单段视频的组合规则）可能存在差异；视频类 `accept=video/*` 不在本脚本支持范围内，脚本仅处理图片条目。
7. **话题联想下拉在真机上完全不出现**（2026-11-15 观察探针五个时间点均无下拉），原第 3 层的 220ms/160ms 点击时序已退出 X 主路径（当前 `applyTopics` 仅做校验）。唯一保留的观察点是：**X 通过 `hashtags` 参数自行展开话题时是否会弹出下拉**——真机实测 2 个话题时未弹出（`#科技 #AI ` 直接作为纯文本落入正文末尾）。此外只读快照中第 3 层曾误命中页面固有的 `ul.css-g5y9jx[role="list"]`（348×196），印证了宽松选择器在 X 发布页容易误触侧栏或菜单列表，因此「找不到下拉就不点击」是唯一正确的策略。
8. ~~**第 ③ 级逐字敲在真机上能不能用，未验。**~~ **2026-11-15 已答：不能用。**
   真机回读字数始终停留在初始值 1，未能写入任何字符（经两次独立测试验证：一次接在其他写入之后，一次在全新页面），现已从回退链中移除。
9. ~~**`execCommand('insertText')` 对多段文本没验。**~~ **2026-11-15 已答：已无影响。**
   多段文本现已改走 Web Intent，换行符可完整保留（§四.4 实测表第 2 行）。
10. **填完之后 X 会不会弹「草稿已保存」之类的浮层盖住面板**，未验。
    **2026-11-17 复跑未见异常**：整链投递结束后，面板状态可正常读取，`#pubkit-platform-root` 的 `innerText` 返回正常，未出现浮层遮挡（只读验证，未点击任何按钮）。
11. **Web Intent 的长期可用性**：`/intent/post` 虽为 X 的公开接口，但并非文档化的永久契约。目前真机 9 组用例已全部通过（§四.4）；若未来真机复测发现预填失效，系统会表现为面板提示「没有预填成功（期望 N 字，实际 M 字）」——**这是预先设计的显式失败形态**，绝不会静默假成功。届时需参照 §四.3 已排除清单另寻方案，切勿退回 execCommand。
    **2026-11-17 复跑再次确认预填正常**（356 字 10 段加话题后缀，逐块一致），详见 §四.5。
12. ~~**换行条数能不能当「预填坏了」的判据。**~~ **2026-11-17 已答：不能。**
    真机回读的换行数必然多于期望（DraftJS 块界会插入额外换行：18 → 27），而段落本身完好。旧判据属于假阴性，已替换为按块界归一的逐块比对，见 §四.5。
13. **「等预填」的等待放在哪一层。** ~~放在 `fillBody` 里。~~ **2026-11-17 已答：必须置于 `pickLayered` 门控内部**——由于门控只执行一次，位于其下游的等待无法挽救门控自身的失败。真机已实际复现过一次时序竞争，见 §四.5。
14. **`htmlToPlainText` 只删 `<script>/<style>` 够不够。** ~~够。~~ **2026-11-17 已答：不够**——`<head>/<title>/<!doctype>/注释` 中的文本会渗入纯文本，导致标题在 X 发布框中重复 3 次。现已在剥离标签前连同其内容一并清除，见 §四.5。
15. **上传成功后等多久才回读缩略图。** ~~固定睡 320ms 就够。~~ **2026-11-17（第二轮）已答：远远不够**——X 缩略图由异步流水线生成，从开页起算实测需 2.8 / 3.3 秒才出现，320ms 时三层计数全为 0，导致**已成功**的上传被误判为「图片没落稳」。现已改用有界轮询 `awaitThumbnails`（50 × 100ms），见 §四.5 第 4 条。
    **2026-11-18 补充**：同一问题随后在小红书复现（同样存在 320ms 固定睡眠与 1–3 秒缩略图延迟，见 `docs/XHS_DOM_ANALYSIS.md` §3.8.2）。为此，轮询逻辑已上提至 `platform-shell.js` 的 `shell.awaitCount` 与 `shell.awaitLayered` 两个通用有界轮询助手中；X 的 `awaitThumbnails` 与 `awaitLayered` 改为直接委托这两个助手实现（**参数与判据保持完全不变**：仍为 50 × 100ms 与增量判据），小红书侧则采用 50 × 120ms。此外，`platform-shell.js` 的 `ensureImageExt` 现会为缺失扩展名的 File 对象依据 blob MIME 或源 URL 补全扩展名——由于 X 的图片注入复用同一条 `imageEntryToFile` 出口，该修复对 X 同步生效（X 的 accept 白名单是否按扩展名校验尚未单独实测）。

---

## 七、真机复核清单

**第一阶段（只跑探针）已于 2026-11-15 完成**：包含只读结构快照（S1–S8）以及可选的 `window.__xProbe.writeTest()`（写入测试字符 → 回读 → 清空，**全程未点击任何按钮、未发布**）。
下表「判据」列标有 **【已答】** 的项即本次回贴已确认的结论；未标注的仍为 **真机待验**。原始工件见 §八。

复核分为两个阶段：**第一阶段仅运行探针**（只读操作，数分钟完成，不触碰 Post）；第二阶段待选择器按探针结论调整完毕后，再通过插件投递真实稿件进行验证（需登录态，见文末）。

### 7.1 第一阶段：跑探针（现在就能做）

详细操作步骤见 `docs/REAL_DOM_PROBE.md` §2.2：在登录态下打开 `https://x.com/compose/post` → 打开 F12 Console → 整段粘贴 `tools/probe-x-publish.js` 并回车 → 依屏幕提示点击两次发布框 → 90 秒后回贴 `【S1】`~`【S9】`。**全程禁止点击「Post」。**
如需验证「粘贴能否进入 DraftJS」，可再执行一次可选的 `window.__xProbe.writeTest()`。

下表将本文各项待核对内容与探针输出段一一映射，**回贴后按段号核对结果即可**：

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

完成探针后回贴 `【S1】`~`【S9】` 结果，主控即可依上表逐项更新选择器，并同步更新 `docs/X_DOM_ANALYSIS.md` §三 及探针内置的逐字复制分层定义。（X 本轮结果已于 2026-11-15 回贴，对应答案见上表【已答】条目及 §八 工件清单。）

> ⚠️ **控制台无法访问插件全局变量。** DevTools Console 运行于页面主世界，而 content script 运行在隔离世界，因此在控制台直接读取 `globalThis.__pubkitX` 只会得到 `undefined`。探针为此内置了一份与 `content-x.js` 逐字一致的分层定义，用以自行判定命中层级。（本清单早期版本曾建议「在 DevTools 中检查 `globalThis.__pubkitX.state === 'editor'`」，该做法实际无效，现已废弃，统一改以探针输出为准。）

### 7.2 第二阶段：改完选择器后，用插件灌真稿（需要登录态）

待选择器依据探针结果调整完毕后按序执行，依然坚持只观测、不点击 Post：

- [x] 记录面板根元素的 `data-pubkit-body-layer` 与 `data-pubkit-file-layer` 属性值，核对是否与 §三 一致 —— **2026-11-17 已完成**：正文命中「语义·composer 可编辑框」，文件输入命中「语义·图片文件输入」，与 §三 完全吻合
- [x] 投递「标题 + 100 字正文 + 2 个话题 + 2 张本地图」测试稿，确认面板显示「已填好，待发布」、composer 首行为标题、换行完整、话题以 `#科技 #AI ` 形式落于正文末尾且缩略图为 2 张 —— **2026-11-17 两轮复跑情况**：标题首行（恰好 1 次）、段落逐块匹配及话题落于文末均已验证通过；图片在第一轮从未成功（因 §四.5 第 1 条换行守卫假阴性致使 `fillSlot` 提前退出，上传逻辑未执行），修复后图片已成功落入发布框（`attachments`、blob 缩略图及 Remove media 按钮均存在），但因第 4 条固定睡眠假阴性导致面板仍报「图片没落稳」，现已改为有界轮询，**待第三轮复跑确认面板转绿**
- [x] 在控制台查看 `__pubkitX.results` 中的 `path` 字段 —— **依据 2026-11-15 返工结论，X 侧预期值应为 `x:intent`**（正文由 X 原生 Web Intent 预填，插件零写入）。仅当「框内原本就已存在该正文」时才应出现 `x:prefilled`；**若出现 `x:execCommand`、`x:paste` 或 `x:type` 中任意一个，均属于代码回退缺陷，须立即修复**（该路径已被真机否定，见 §四.3）
- [ ] 投递 300 字超长正文，确认面板提示「超长，需你精简或拆条」且 300 字完整保留在框内
- [ ] 投递 6 张图片，确认仅填入前 4 张，且面板准确提示超出 2 张
- [ ] 打开 x.com 首页（时间线，非 compose 页），确认脚本**未**误填任何推文框或误点任何按钮
- [ ] 同一槽位重复投递一次，确认正文未重复拼接、图片数量未翻倍
- [ ] 全程监控 Post 按钮：**点击计数必须恒为 0，插件严禁代点**
- [ ] 退出登录后打开发布页，确认仅显示登录提示，不执行填入
- [ ] 最后由人工点击一次 Post，确认填入内容可正常发布（全链路中唯一允许的人工发布动作）
- [ ] （返工新增）以手动模式（`autoInject:false`）投递测试稿，确认面板停在「待填入」状态、打开的是**空白** `/compose/post`（URL 不含正文），点击「一键填入」后面板提示「待你手动粘贴正文」——以此保障「仅画预览卡，交由用户自主决定」的语义

> **2026-11-17 复跑产物位置**：真机只读探针的落盘输出保存于 `本机探针目录（原始输出未随仓库提供）/`（脚本目录），CLI 回执位于 `~/.pubkit/receipts/`，实测数据汇总见 §四.5。该轮运行于 ego 任务空间 121 的浏览器窗口中（扩展的 `chrome.tabs.create` 落于该窗口），**全程只读验证，未点击任何按钮**。

---

## 八、这次真机测量是怎么做的 / 工件清单

**测试方法（2026-11-15，已登录 X 账号，ego-browser 内开启 DevTools）**：

1. 在登录态下打开 `https://x.com/compose/post`，将 `tools/probe-x-publish.js` 整段粘贴至控制台执行。探针只读部分会自动判定四组分层的命中结果，并抓取 Post 按钮与 DraftJS 信号的只读快照——**该步不修改任何内容，也不触发任何点击**。
2. 运行可选的 `window.__xProbe.writeTest()`：向**空白**发布框依次尝试三级写入（`ClipboardEvent(text/html)` → `execCommand('insertText')` → 逐字键盘），每级之间回读文本并观察 Post 按钮状态，随后用 `execCommand('delete')` 清场。**全程同样不点击任何按钮、不提交任何内容**（探针内无任何 `click()` 调用，且若检测到 composer 非空会拒绝执行，确保不破坏用户草稿）。
3. 发现串联测试第 ② 级的结果存疑（DOM 结构疑似遭前序清理破坏）后，**将第 ② 级单独置于新加载的 pristine composer 上复跑一次**，据此确立了阶段性结论。
4. 测试收尾时彻底清空 composer，并确认两个 Post 按钮均恢复禁用状态。**全程未点击 Post，未发布任何内容。**

**四个原始工件**（均位于 `本机探针目录（原始输出未随仓库提供）/`，本文各项实测数字均可在此核对）：

| 文件 | 是什么 | 本文用到它答什么 |
|---|---|---|
| `x-read-s1-s8.txt` | 只读结构探针的落盘输出：`bodyLayers` / `fileLayers` / `suggestLayers` / `loginLayers` 四组分层明细（每层 `hit` / `matchCount` / `visibleCount` / 选中元素属性）、`publishControls`、`draftSignals`、`editablesAll`、`fileInputsAll`、`loginTextSeen`、`textHead` | §一 URL、§三 四组的命中层、状态总览里 composer/fileInput/登录/DraftJS/Post 四行 |
| `x-writetest.txt` | 探针 `writeTest()` 的完整输出：三级顺序跑，每级的 `before` / `after`（`htmlPrefix` / `draftBlockCount` / Post 控件态）/ `readback` / `landed` / `cleanup`，外加总结与 `firstWorkingLevel` | §四 第 ① 级「不落上」；以及 §四 那条**清理毁结构**的假象证据 |
| `x-level2-isolated.txt` | 第 ② 级在**新加载的 pristine composer 上单独复跑**：`pristine` / `afterExec`（`execReturned` / `hasContentsDiv` / `blockDivCount` / `offsetKeys` / `textContent` / `innerText`）+ 两个 Post 按钮的 `disabled` / `aria-disabled` | §四 第 ② 级「能落上且结构保留、Post 解禁」 |
| `x-cleanup.txt` | 收尾清理：delete 返回值、残留、`innerHTMLLen`，以及最终 composer 与两个 Post 按钮状态 | §四 末尾「已清空、两个 Post 按钮都回禁用、什么都没发布」 |

上述工件均为**探针原始输出记录**而非二手转述；若对任何数值有疑问，请直接查阅对应文件核实，切勿凭记忆推断。

### 8.2 第二回合（2026-11-15 白天，Web Intent 返工）的工件

**测试方法**：在 ego-browser 登录态下运行探针进行只读观测与写入测试，**全程不点击发布**（同 8.1 第 ① 条）。本轮新增 **X 原生字数环**作为核心裁判：`[role="progressbar"]` 的 `aria-valuenow`（`aria-valuemax = 100`）≈ `floor(len/280*100)`，用以判断「X 内部是否真正识别该段文本」，不再采信单纯的 DOM 回读。

| 文件 | 是什么 | 本文用它答什么 |
|---|---|---|
| `x-firstwrite-15.txt` / `x-doubling-14.txt` | 第一次写入后，X 对同一段文字的四种反应（DOM 里有 / DOM 里重复 / 环不动 / `insertHTML` 文本翻四倍） | §四.3 「DOM 读回正确 ≠ 内部状态对」的第一手证据 |
| `x-mechanism-16.txt` | 结构层对比：写入前后 `data-contents` / `data-block` / `data-offset-key` 的变化 | §四.3 「为什么 DraftJS 不吃这套」 |
| `x-paths-24.txt` | 四条写入路径各试一遍（W1 单次 / W2 重复 / W3 合成事件 / W4 insertHTML），每条都看 1200 ms 后、真键盘 `Z`、Backspace 的结果，全部 `pass:false` | §四.3 那张「每条路径各自的下场」表 |
| `x-calibrate-28.txt` | 字数环标定：1/5/10/20/28/40/60 字真键盘输入对应的 `aria-valuenow`（0/1/3/6/9/13/21），外加 caretEnd / selectAll / textContent 三种写法的环值对比 | §四.3 的七点标定表 + 「环是唯一裁判」的论证 |
| `x-intent-29.txt` / `x-intent-30.txt` | Web Intent 四组用例（A 单段 / B 多段 / C 多段 + hashtags / D 再导航一次）+ 活性测试（聚焦、真键盘 Z、Backspace、Post 按钮态）+ 特殊字符 / 278 字 / emoji | §四.4 那张「Web Intent 实测通过」表 |
| `x-media-33.txt` | intent 页上的图片上传：两个 `input[data-testid="fileInput"]`（一个在 dialog 里、一个不在）→ 用 dialog 里那个 → `setOk:true`、`L3 blob/data 图片` = 1、`Remove media` 移除后回 0、再导航后文字还在 | §三.2 的「上传真机结论」 |
| `x-cleanup-31.txt` / `x-cleanup-32.txt` | 收尾：composer 清空、Post 按钮回禁用、**没有发布过任何内容** | §九 红线这一回合也成立 |

本回合得出了**排除性结论**：并非为插件寻找「自行写入编辑器」的技巧，而是彻底证伪了程序化写入，确立了由 X 自行完成写入（Web Intent）的唯一可用路线。

---

## 九、红线复述

只填不发。`platform-shell.js` 中的 `safeClick` 是全链路唯一的点击入口，凡命中 `[data-testid="tweetButton"]`、`[data-testid="tweetButtonInline"]`、`button[type="submit"]`，或文案 ≤12 字且匹配 `/(发布|发表|立即发布|确认发布|投稿|post|publish|tweet)/i`（aria-label ≤24 字同理）的控件，一律拒绝点击并输出 `console.warn`。X 脚本自身不包含任何调用 Post 按钮的代码路径；`content-x.js` 与 `content-xhs.js` 严格隔离，各自仅消费所属平台的槽位（跨平台隔离性已由 `verify23.js` ⑥组断言锁定）。

**该红线在真机环境中同样严格成立，且已实测证实并非防范虚设**：2026-11-15 的真机探针仅对 Post 按钮执行只读检查（读取 `disabled` / `aria-disabled`），**未点击任何按钮、未发布任何内容**（实测 `[data-testid="tweetButton"]`=1、`[data-testid="tweetButtonInline"]`=1、`button[type="submit"]`=0 —— 前两者均精确落入 denylist）。最终发布动作必须由人工执行：由用户亲自点击一次 Post，是整条链路中唯一的一次真实发布。
