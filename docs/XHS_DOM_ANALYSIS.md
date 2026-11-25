# 小红书创作服务平台 DOM 分析（PubKit G4）

> **本文档描述的是 PubKit 新写的内容脚本 `plugin/content/content-xhs.js` 实际依赖的选择器分层，
> 以及哪些结论只经过假页验证、哪些必须在真机上复核。**
>
> - 调研时间：2026-11-14（G4 融合执行，只假页）；**2026-11-15 补充真机探针**（`tools/probe-xhs-publish.js`，已登录账号下**只读**观测 S1–S8）；**同日再补 §3.5「正文下方功能控件编目」**（纯只读轮，不上传、不点击，控件清单的类名/文案来自平台 bundle 只读扒取，真机 DOM 复核方法见 §3.5.6）；**2026-11-18 再补 §3.8「图片上传链路的三个真机 bug」**（ego lite 只读注入探测 + CLI 真机投递复验，`~/ego/xhs-upload-inject-20261118/` 与 `~/ego/xhs-upload-fix-20261118/`）；**2026-11-22 重写 §3.4 话题**（B 子集：旧实现把纯文本 `#tag` 当成功、L3 命中 @ 用户列表、尾空格提前关面板——按真机 bundle 的 `a.tiptap-topic[data-topic]` 原子节点与 `allowSpaces:false` 修正）
> - 工具：假页（`tests/e2e/verify23.js` + `tests/t_platform_content.js`）+ **真机探针**（已确认「URL 落在哪个 tab」「没传图时表单不在 DOM」「传图之后标题/正文命中哪一层」「**传过图的页面上文件输入全变隐藏节点、上传路径失效**」——最后一轮 2026-11-15 补齐）+ **真机注入探测**（2026-11-18：注入的 File 名字**必须带扩展名**、缩略图 **1–3 秒**才渲染、SW 开页后约 2 秒内容脚本就跑完了 fill 而上传区还没出现）
> - 账号：真机探针用了**已登录**的小红书账号（只读观测，不发布）；假页与单测无账号
> - 匹配范围：`https://creator.xiaohongshu.com/*`
> - 真相源：`plugin/content/content-xhs.js`（平台知识）+ `plugin/content/platform-shell.js`（无平台知识的公共层）
> - **真机核对工具**：`tools/probe-xhs-publish.js`（v2）。怎么跑、回贴什么、每段输出答什么问题，
>   见 `docs/REAL_DOM_PROBE.md`；本文 §七 有一一对应表。
> - **正文下方功能控件**（地点 / @ / 话题 / 表情 / 定时发布 / 原创声明 / 可见范围 / 评论权限 / 群聊 / 发布键…）
>   的编目见 **§3.5**；那一节是 2026-11-15 的**纯只读轮**产物——真机只读只能看到「未传媒体时没有表单」，
>   控件清单的类名与文案来自平台自己的 JS bundle 只读扒取，**安全定性已按文案判完，DOM 特征待真机复核**
>   （复核脚本 `xhs-aux-06.mjs`，见 §3.5.6）。
>
> ## 验证状态总览
>
> | 结论 | 状态 |
> |---|---|
> | 发布页 **URL 必须带 `?target=image`** 才落在「上传图文」tab | **真机已验证**（2026-11-15 探针）：裸 `/publish/publish`、`?source=official`、`?type=image` 全落在「上传视频」tab，只有 `?target=image` 落在「上传图文」 |
> | 「上传图文」tab 是**渐进披露**：没传图时标题框/正文区**不在 DOM 里**（只有上传区） | **真机已验证**（探针 `【S2】`/`【S3】` 标题 5 层 + 正文 3 层 matchCount 全 0、`【S6】` editables/textInputs 皆空）→ `fillSlot` 已改成「先传图 → 等表单 → 再填标题/正文」 |
> | 图文 tab 的**文件输入**：accept `.jpg,.jpeg,.png,.webp`、`multiple:true`、类名 `upload-input` | **真机已验证**（2026-11-15 探针 `【S4】`）：**全新页**上 `input.upload-input` `hidden=false`、真 `isVisible=true`，`FILE_LAYERS` 第 1 层（认扩展名后的新选择器）直接命中；**传过图之后**三个 `input[type=file]` 全部 `isVisible=false`（两个 `hidden=true`、第三个 0×0 无 rect），类名全空 → `pickLayered` 返回 null。视频 tab 的文件输入 accept 是 `.mp4,.mov,…`，第 1 层不命中 |
> | 选择器分层的**机制**（逐层命中、命中层名可读、层全部落空时报「页面上找不到：…」） | **假页验证通过**（`verify23.js` ①组 + `t_platform_content.js` 第 1/2/3/6 组） |
> | **传图之后**标题 / 正文选择器是否真的命中（真机） | **真机已验证**（2026-11-15）：标题命中 `语义·标题输入框`（`input.d-text`，placeholder「填写标题会有更多赞哦」，500×24）；正文命中 `语义·contenteditable 正文区`（`isTitleish` + `pickLargest` 选中 `div.tiptap.ProseMirror`，632×140）；`setEditableText` 主路径成立（`insertText` 返回 true、未触发 `textContent` 兜底、落成两个真正的 `<p>`、blur 之后没被吃掉） |
| **传过图的页面上再传图**（增量上传 / 「已经有图」怎么办） | **真机已验证「不生效」**（2026-11-15）：见 §3.3 末尾——文件输入全变隐藏节点，隐藏 input 上的 change 小红书完全不响应；内容脚本因此比增量 + 给「关掉重开」的准确诊断 |
| **注入的 File 名字必须带扩展名**（无扩展名 → 被判成 gif 拒收 + 一条 toast） | **真机已验证**（2026-11-18，§3.8）：`pubkit-image-1` 无任何反应 + toast「检测到原图为gif格式，不支持gif及其转化的图片」；改名 `card-1.png` → 1–2s 内 `1/18` + 标题框 + ProseMirror 全出。**平台只认扩展名在白名单里，不校验魔数**（`.png` 的字节命名成 `card-1.jpg` 也收） |
| 注入机制本身（DataTransfer → 直接赋值 `input.files` → 派发 change） | **真机验证有效**（2026-11-18，§3.8）：页面是 Vue 3，**不需要**原生 setter、**不需要** drop 路径。2026-11-17 把上传失败归因为「小红书不响应注入」是**错的**，同一机制在全新页上有效 |
| 缩略图渲染延迟 | **真机实测 1–3 秒**（2026-11-18，§3.8）：固定睡 320ms 就回读会把一次**已经成功**的上传判成失败（假阴性）→ 已改成有界轮询（`shell.awaitCount`，120ms 一轮 / 上限 5s） |
| SW 开页后内容脚本与上传区的渲染竞争 | **真机实测**（2026-11-18，§3.8）：SW 开页后约 2 秒内容脚本就跑完了 fill，上传区还没出现 → 报「找不到图片文件输入框」，同一个 URL 过几秒点「重新填入」一切正常 → 找文件输入那道门改成有界轮询（`shell.awaitLayered`） |
> | 「未登录 → 只给登录提示、不填」 | **假页验证通过**（`verify23.js` ②组、`t_platform_content.js` 第 6 组）；真机登录态探针判 `MAYBE`（不在登录页，需人工确认） |
> | 登录态判定的**具体依据**（URL / 登录容器 / 页面文案哪条真机成立） | **真机待验**——探针 `【S1】` 段逐层给出命中情况 |
> | `document.execCommand('insertText')` 在真机正文区是否可用 | **真机待验**——探针 `【S1】` 段的 `capabilities` 直接答（只查询，不写入）；真机正文区要等传图后才出现，尚未实测写入 |
> | 「只填不发」红线（发布键点击计数恒 0） | **假页验证通过**（两组测试都断言发布按钮计数 = 0） |
> | 真机上填充后**能否直接点发布成功** | **真机待验**（需要登录态，G4 明确不做） |
| **发布 / 暂存离开 两个键在 `xhs-publish-btn` 的闭阴影 DOM 里**，普通 CSS 选择器选不到；只能读宿主元素的 `submit-text` / `submit-disabled` 等属性 | **bundle 推断（2026-11-15 只读扒 `project-publish-components.287b8717.js`）**，**真机待验**——`attachShadow({mode:"closed"})`，见 §3.5.5 |
| 正文下方那排控件（`话题` / `用户(@)` / `表情` / `时间点`）与「内容设置 / 添加组件 / 更多设置」三个分区的控件清单、类名、安全定性 | **bundle 推断（2026-11-15）**，见 §3.5；**真机 DOM 待验**（未传媒体时表单不在 DOM，复核脚本 `xhs-aux-06.mjs` 见 §3.5.6） |

---

## 一、平台契约（不是猜的，来自真相源）

`plugin/background/platform-adapters.js` 的 `PLATFORM_TABLE` 是小红书侧的唯一契约，
内容脚本的 `spec()` 直接读它；适配层缺失时才退回硬编码默认值。

| 字段 | 值 | 对填写的影响 |
|---|---|---|
| `url` | `https://creator.xiaohongshu.com/publish/publish?target=image` | 由路由层决定开哪个页，内容脚本自己不跳转；`?target=image` 真机实测必需（否则落在上传视频 tab），脚本另有点「上传图文」tab 兜底 |
| `titleLimit` | `20` | 标题超 20 字**截断 + 面板明说**（不是静默截断） |
| `bodyMode` | `plainText` | 正文吃纯文本 + 换行，不喂 HTML |
| `textLimit` | `1000` | 超过 1000 字面板报「超长，需你精简或拆条」，**不截断** |
| `imageLimit` | `18` | 多出的图片不填，面板说明多出几张 |
| `topicMode` | `inline` | 话题写成正文内 `#tag`（**不带尾空格**——话题 suggestion 是 `allowSpaces:false`，尾空格会提前关面板），只在联想面板里找到**文字对得上**的条目时才点；纯文本 `#tag` 不算话题，必须回读到 `a.tiptap-topic[data-topic]` 才算落成（2026-11-22 复核，见 §3.4） |

`composeText` 对小红书的产出：`title`（未截断的标题，截断由内容脚本做）、
`text`（`htmlToPlainText(html)` 的结果）、`tags`（显式 `payload.tags` 优先，
否则从正文里 `extractTags`）、`overLimit`（正文超限只上报，不截断）。

---

## 二、选择器分层总策略

五组元素各自一条**分层链**，从上到下依次尝试，命中即停；每层都带
`{name, why, sel|find}`，命中层名会写进面板详情、`data-pubkit-*-layer` 属性和
`globalThis.__pubkitXhs.picks`。平台改版后「为什么没填上」看命中层名就能定位。

| 组 | 层数 | 设计意图 |
|---|---|---|
| 标题输入框 | 5 | 先语义（placeholder/aria/maxlength/字段名），再类名，最后结构兜底 |
| 正文编辑区 | 3 | 先语义（可见 contenteditable、排除标题框），再编辑器类名，最后全页最大可编辑区 |
| 图片文件输入 | 3 | 先 `accept*=image`，再类名，最后表单里唯一 file input |
| 话题联想面板 | 1 组选择器 + 文字闸 | 只认 `topic-dropdown/popover/list/item/row` 与 `suggest` 类名（后者必须排除 @ 用户列表）；条目文字归一化后必须**等于** tag（或 tag 后紧跟分隔符），没有匹配项就返回 `null`，**绝不点第一个** |
| 缩略图计数 | 3 | 先文件输入容器，再 preview/thumb 类名，最后新出现的 blob/data 图片 |

分层的公共实现在 `platform-shell.js`：`pickLayered(layers, scope)` 按序跑
`layer.sel`（`querySelector`）或 `layer.find(scope)`，跳过不可见元素，
返回 `{el, layer, why}`；`pickLargest(cands)` 给「最大的那个」当裁决器。

---

## 三、各组分层明细

### 3.1 标题输入框（5 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·标题输入框` | `input[placeholder*="标题"], textarea[placeholder*="标题"], input[aria-label*="标题"]` |
| 2 | `语义·maxlength=20` | `input[maxlength="20"], textarea[maxlength="20"]` —— 20 是小红书标题硬上限，这个特征是强信号 |
| 3 | `语义·标题类 name/aria` | `input[name*="title" i], textarea[name*="title" i]` |
| 4 | `类名·title-input` | `input[class*="title" i], textarea[class*="title" i], .title-input, .d-text[placeholder*="标题"]` |
| 5 | `结构·正文区上方的输入框` | 找到正文区后上溯 `form` / `[class*="publish" i]` / 父元素，取其中第一个可见 text input / textarea（排除正文区自身及其后代） |

标题不是 contenteditable 就走 `shell.setInputValue`（走原生 value setter，
React 受控组件也能收到），是 contenteditable 就走 `shell.setEditableText`。

### 3.2 正文编辑区（3 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·contenteditable 正文区` | 所有可见 `[contenteditable="true"]`，用 `isTitleish()` 排除「像标题框的」（placeholder/aria/类名带 title），`pickLargest` 取最大 |
| 2 | `类名·富文本编辑器` | `.ql-editor, .contentEditable, .draft-editor, [class*="editor-kit" i]`，同样过滤 + 取最大 |
| 3 | `结构·发布表单里最大的可编辑区` | 放宽到 `[contenteditable]` 里属性值为 `true` 的，取最大 |

写入：`shell.setEditableText` = focus → selectAll → `execCommand('insertText', false, text)`。
**plainText 模式下不走 paste**：纯文本 + 换行用 insertText 最稳（见 §六不确定点）。

### 3.3 图片文件输入（3 层）

| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·图片文件输入` | `input[type="file"][accept*="jpg" i], [accept*="jpeg" i], [accept*="png" i], [accept*="webp" i], [accept*="image" i], [accept*="picture" i]`（**真机实测 2026-11-15**：小红书的 accept 是 `.jpg,.jpeg,.png,.webp`，**不含 "image" 子串**——只写 `accept*="image"` 的这一层在真机上永远是死层，所以按真实扩展名补；image/picture 保留作超集） |
| 2 | `类名·上传文件输入` | `input[type="file"][class*="upload" i], [class*="image" i], [class*="picture" i]` |
| 3 | `结构·发布表单里的文件输入` | 第一个可见 file input；都不可见就返回第一个（上传 input 常被 `display:none` 挡着） |

写入：`shell.setInputFiles` = `new DataTransfer()` → `items.add(file)` →
`input.files = dt.files` → dispatch `change`。**本地路径**（`C:\…` / `\\UNC\…`）
先 `pathToFileUrl` 转 `file://`，再走 service worker 的 `fetchImage`
（SW 持 `file:///*` host permission，https 页面自己 fetch 不了 file://）；
**远程 URL** 直接 `fetch` → blob。两条路都失败会进 `notes` 明说哪张没进去。

**注入的 File 名字必须带扩展名（真机实测 2026-11-18，详见 §3.8.1）**：平台按文件名
扩展名校验格式（accept 白名单 `.jpg,.jpeg,.png,.webp`，不含 gif），**不校验魔数**。
名字没扩展名 → 被判成 gif 拒收，只弹一条 toast，缩略图/标题框/正文编辑器全不出现。
兜底做在 `platform-shell.js` 的 `ensureImageExt`（一处修好，xhs / x + 两条兜底路全覆盖）。

**这条上传路径只在「全新页」上成立（真机实测 2026-11-15）**：发布页一旦传过图，
页面上的文件输入全部变成隐藏节点（`hidden=true`、类名为空，accept 仍是
`.jpg,.jpeg,.png,.webp`），往隐藏 input 上 `setInputFiles` 虽然返回 `true`、
`input.files` 0→1，可 10 秒后缩略图仍 1 张、页面计数仍 `1/18`、blob 图片仍 3 张——
**小红书完全不响应隐藏 input 上的 change**。由此内容脚本有两条对应设计：

- `fillImages` 取上传前的缩略图基线 `before`，判定用**增量**
  （`count >= before + files`）；拿绝对数量比会把「页面本来就有图」判成
  「这次传成功了」——假成功；
- `fillSlot` 在 `pickLayered(FILE_LAYERS)` 落空时，先用不依赖 fileInput 的缩略图计数
  区分「页面已经有图」与「页面一张图都没有」：前者给「已经有 N 张图，插件不再往上传，
  请关掉发布页重新打开」的准确诊断，后者才说「选择器分层全部落空，平台可能改版了」。
  （新开 `?target=image` 不会恢复草稿，所以「关掉重开」对用户是干净可操作的。）

### 3.4 话题（真实 chip + 联想面板，2026-11-22 按真机 bundle 重写）

**话题是原子节点，纯文本不算。** 小红书编辑器是 tiptap/ProseMirror，选中联想项后
正文里落的是：

```html
<a class="tiptap-topic" data-topic='{"id":"…","name":"日常","link":"…","value":"日常"}'>#日常<span class="content-hide">[话题]#</span></a>
```

- 只有 `a.tiptap-topic[data-topic]`（或正文内带 `data-topic` 的 `a`）才算话题；
  `data-topic` 是 JSON，`name` 是话题名。**正文里的纯文本 `#日常` 不算**。
- `@` 提及是另一种原子节点（`a.tiptap-at[data-user]`），**绝不算话题**。
- 旧 `hasTopic` 只要正文含 `#tag` 就返回 true，这是 2026-11-22 复核抓到的
  **假成功**：下拉一次没点、正文里只是一串普通文字，面板却报话题已落。

**联想面板的容器与条目：**

| 项 | 规则 |
|---|---|
| 容器 | `[class*="topic-dropdown" i]` / `topic-popover` / `topic-list` / `topic-item` / `topic-row`，以及 `[class*="suggest" i]`（改版兜底） |
| **@ 用户列表排除** | 容器或条目 class 含 `mention` / `user`、条目/祖先带 `data-user`、条目文本含 `@` + `Follow` / `关注` → 整块跳过 |
| 条目文字归一化 | 去前导 `#`、空白、尾部「n人浏览 / n 参与 / Follow」等元数据（`#日常 1.2万人浏览` → `日常`） |
| 匹配 | 归一化后**等于** tag；「以 tag 开头」只在 tag 后紧跟空白/分隔符时接受（避免「日常穿搭」误配「日常」） |
| 没有匹配 | 返回 `null`，**绝不点第一个** |

> ⚠️ **@ 用户列表是旧 L3 的陷阱。** 旧 `SUGGEST_LAYERS` 第 3 层「正文区附近最近的
> 可点击列表」在真机**空发布框**上就命中右侧「推荐关注」列表（3 个 `li`，文本形如
> 「示例用户@demo_userFollow…」），四个时点（空框 / 写完正文 /
> 追加 `#AI` / 追加空格）全是它。工件：
> `~/ego/xhs-x-probe-20261115/x-suggest-17.txt`。点它可能导航走、可能点到 Follow。

**流程（`applyTopics`）：**

1. 正文末尾追加 `#tag`，**不带尾空格**。话题 suggestion 配置是 `allowSpaces:false`，
   尾空格会在等待之前就把面板关掉（旧代码 `'#' + tag + ' '` 的假成功来源）。
2. 等 **400ms**（旧 220ms 太短，真机面板可能更慢）让面板出现。
3. `findSuggestion(document, tag)` 找**文字对得上**的条目；只有匹配项才
   `safeClick`，点完等 **200ms**。
4. 回读 `hasTopic`：只有 `a.tiptap-topic[data-topic]` 的 `name` 精确匹配才算
   `applied`；纯文本 `#tag` 不算。点空 / 面板没开 / 只有不匹配项 → `missing`。
5. **话题上限 10 个**（bundle 证据「正文最多添加10个话题」；部分类型是 3 个）。
   超过 10 个只处理前 10 个，其余进 `missing` 并在 notes 说明。
6. 命名预检：不允许 `#` / `@` / 空白，最多 30 字节；不满足直接进 `missing`，
   不往正文追加。
7. 失败时正文里可能留下纯文本 `#tag`：**不删**（删除范围难控，可能动到用户正文），
   保留并在 notes 说明「未落成话题，正文里留了纯文本」。整体 `ok` 的判据不因此放宽。

### 3.5 正文下方功能控件编目（2026-11-15 纯只读轮，接在 §3.4 之后）

> **证据等级声明（先读这段，再看表）**
>
> 本轮**纯只读**：不点击任何按钮、不 `dispatchEvent`、不改任何输入框的值、不切 tab、
> 不发布、不上传（红线见 `docs/REAL_DOM_PROBE.md` §五）。因此下表分两种证据：
>
> - **【真机】** = 已登录态下只读 DOM 快照直接看到的（本轮 + 2026-11-15 前几轮）。
> - **【bundle】** = 从小红书自己的 JS bundle 只读扒出来的类名 / 文案 / 组件结构
>   （`project-publish-vue.d001adc9.js` + `project-publish-components.287b8717.js`，
>   版本 `window.xsecappvers = 1.42.0`）。**类名与文案是平台真实代码，但没在真机 DOM
>   上复核过**——平台随时可能改。
>
> **为什么大部分只能给【bundle】：** 发布页是**渐进披露**的（§验证状态总览第 2 行），
> 未传媒体时标题框 / 正文区**根本不在 DOM 里**，正文下方那排控件是正文编辑器的子组件，
> 自然也一起不渲染。本轮不上传（上传 = 改页面状态 + 会在草稿箱留痕），所以拿不到真机 DOM。
> 补真机复核的办法：按 `docs/REAL_DOM_PROBE.md` §2.1 第 3 步由**用户手动传一张图**，
> 然后再跑一次只读快照（脚本模板见 §3.5.6）。
>
> **安全定性是本节最重要的列。** 判定规则：文案命中
> `发布/群发/发表/上线/提交/发送/保存并群发/预览并发表` → `PUBLISH`（绝对不许碰）；
> 文案含 `定时/预约/scheduled` → `RISKY`（可配但插件必须二次确认）；
> 其余看起来是配置的 → `CONFIG`；拿不准 → `UNKNOWN`。
> 黑名单出处：`plugin/content/content.js:5737` 的 `SAVE_DRAFT_FORBIDDEN`。

#### 3.5.1 发布页表单的布局骨架（【bundle】）

控件不是平铺的，它们挂在 `ImageLayout` / `VideoLayout` / `AudioLayout` 三个布局组件的
**具名 slot** 里，每个 slot 是一个带标题、可「收起 / 展开」的分区。插件要填某个控件，
先得知道它在哪个分区——分区被收起时内容仍在 DOM 里（只是容器加 `collapsed` 类），
**按可见性找元素仍能找到，但按坐标点击会点空**。

```
div.publish-page-container
└── div.publish-page
    ├── div.publish-page-content
    │   ├── div.publish-page-content-media             「图片编辑 / 视频」slot media-area
    │   ├── div.publish-page-content-base              slot base  ← 标题框 + 正文编辑器在这
    │   │   └── div.edit-container
    │   │       ├── （标题输入框）
    │   │       ├── （正文编辑器 div.tiptap.ProseMirror）
    │   │       └── div.bottom-wrapper                 ← **正文下方那排控件**
    │   │           ├── div.btns                       话题 / 话题模版 / 用户(@) / 表情 / 时间点
    │   │           └── div.editor-length-wrapper      字数 N /1000
    │   ├── div.publish-page-content-setting           「内容设置」slot content-settings
    │   │   └── div.publish-page-content-setting-content
    │   ├── div.publish-page-content-component         「添加组件」slot component
    │   │   └── div.publish-page-content-component-content
    │   ├── div.publish-page-content-activity          「关联活动」slot activity
    │   ├── div.publish-page-content-business          「商业组件」slot business
    │   ├── div.publish-page-content-settings          「更多设置」slot settings
    │   │   └── div.publish-page-content-settings-content
    │   └── xhs-publish-btn                            ← 发布 / 暂存离开（**闭阴影 DOM**，见 3.5.5）
    ├── div.publish-page-preview                       手机预览
    └── div.publish-page-assistant                     创作助手
```

每个分区的标题行是 `div.publish-page-content-*-header > div.title`（文案分别是
「图片编辑」「内容设置」「添加组件」「关联活动」「商业组件」「更多设置」），
标题行右侧是 `div.collapse-toggle`（文案「收起」/「展开」）+ `div.collapse-arrow`。

#### 3.5.2 控件编目表

> 三层候选的写法与 §3.1–§3.4 一致：**语义层优先、类名层兜底、结构层最后**。
> 标【bundle】的层名没在真机上跑过，改版即失效；真机复核时按 §3.5.6 的脚本重判。

**A. 正文框正下方那一排（`div.bottom-wrapper > div.btns`）**

| 控件名（页面原文） | DOM 特征（3 层候选） | 类型 | 安全定性 | 回读判据 | 依赖 / 前置 |
|---|---|---|---|---|---|
| `话题` | L1 `button#topicBtn`（id 全页唯一，最强信号）<br>L2 `button.contentBtn.topic-btn`<br>L3 `.bottom-wrapper .btns .topics button` 取第一个 | 按钮 | `CONFIG` | bundle 里这个按钮的处理是 `editor.commands.insertContent("#")`——**它只是替用户打一个裸 `#`**，和 §3.4 现有「正文末尾 append `#tag `」是同一条路。插件**不需要点它**，点了反而多一次点击 | 先有正文编辑器（=先传媒体） |
| `话题模版`（只有 ArrowDown 图标，无文案） | L1 `button.topicTemplate`<br>L2 `.template-topic-popover button`<br>L3 `.bottom-wrapper .btns .topics > *:last-child button` | 按钮 | `CONFIG` | 点开是 `div.topicTemplatePopover`，两条入口：「新建话题模版」「使用/管理话题模版」。都只是往正文灌话题文本 | 先有正文编辑器 |
| `用户`（= @提到好友） | L1 `button#userBtn`<br>L2 `button.contentBtn:not(.topic-btn):not(.emoticons)`<br>L3 `.bottom-wrapper .btns .btn-container button` 取第一个 | 按钮 | `CONFIG` | bundle 处理是 `editor.commands.insertContent("@")`——**@ 和 # 走同一个 tiptap suggestion 插件**（同一份 `char` 触发逻辑里同时处理 `#` 与 `@`）。选中后正文落一个原子节点 `a.tiptap-at[data-user]`（`parseHTML` 认 `a[data-user]`），文本形如 `@昵称`。**插件要 @ 某人，照 §3.4 的思路 append `@` 即可，不用点这个按钮** | 先有正文编辑器 |
| `表情` | L1 `button#emoticonsBtn`<br>L2 `button.contentBtn.emoticons`<br>L3 `.bottom-wrapper .btns .btn-container:nth-of-type(2) button` | 按钮 | `CONFIG` | 面板用 Teleport 挂到 `body` 下，容器类名 `.emoticons-container`（bundle 里用 `document.querySelector(".emoticons-container")` 做外点关闭）。选中后落 `img[data-emoji]` | 先有正文编辑器 |
| `时间点`（**仅播客 tab**） | L1 `button#timestampBtn`<br>L2 `button.contentBtn`（`.btns` 里第四个）<br>L3 `.bottom-wrapper .btns .btn-container:last-child button` | 按钮 | `CONFIG` | 只在 `publishType === Audio` 时渲染。插入 `{type:"instant"}` 节点 + 文案「 播客的精彩瞬间」 | 播客 tab + 已传音频 |
| 字数 `N /1000` | L1 `div.editor-length-wrapper`<br>L2 `.bottom-wrapper > div:not(.btns)`<br>L3 叶子文本匹配 `/^\d+\s*\/\s*1000$/` | 只读文本 | `CONFIG`（只读，不填） | 超 1000 时容器加 `length-error` 类。⚠️ **计数口径与插件不一致**：小红书自己的 `descLength` 是加权长度（非 ASCII 与 `^` 每个记 2，再 `ceil(总/2)`），纯英文正文只按半个字计。面板按 `text.length` 判「超长」是**保守下限**（同 X 侧字数环那个坑，见 `X_DOM_ANALYSIS.md` §四.3） | 先有正文编辑器 |

**B. 「内容设置」分区（`div.publish-page-content-setting-content`）**

| 控件名（页面原文） | DOM 特征（3 层候选） | 类型 | 安全定性 | 回读判据 | 依赖 / 前置 |
|---|---|---|---|---|---|
| `原创声明` | L1 `div.original-wrapper` 里的开关行（文案「原创声明」）<br>L2 `.publish-page-content-setting-content` 内文本含「原创声明」的开关<br>L3 `[class*="switch" i]` 附近文本含「原创声明」 | 开关 | `CONFIG` | 开启后开关 `checked`；**联动**：开启会禁用「内容类型声明 → 来源转载」选项（tooltip「已声明原创不可选择"来源转载"」），见 §3.5.4。视频时长 <10s 时开关本身被禁用（tooltip「视频时长小于10s，暂不支持原创声明」） | 分区展开（默认展开） |
| `添加内容类型声明` | L1 `[lass="declaration-wrapper"]`（见下方备注，平台自己拼错了属性名）<br>L2 `.publish-page-content-setting-content select`（`placeholder="添加内容类型声明"`）<br>L3 `.publish-page-content-setting-content [role="combobox"]` 取第一个 | 下拉 | `CONFIG` | 选中后 Select 显示选项文案，下方 `div.notation` 显示派生文案（如「拍摄于…」「信息转载于…」）。选项（bundle 原文）：`虚构演绎，仅供娱乐` / `笔记含AI合成内容` / `内容包含营销广告` / `内容来源声明`（子项 `自主拍摄`、`来源转载`）。选 `自主拍摄` / `来源转载` 会各弹一个模态要补信息 | 分区展开 |
| `合集` | L1 `div.collection-plugin`<br>L2 `.collection-plugin-popover-content`（弹层容器，bundle 里直接 `querySelector` 它）<br>L3 `.publish-page-content-setting-content` 内文本含「合集」 | 下拉 / 弹层 | `CONFIG` | 选中后卡片显示合集名（`未命名合集` 是空值兜底文案） | 分区展开 |
| `共创` | L1 `div.co-creation-plugin` / 文本「添加共创」<br>L2 `.publish-page-content-setting-content` 内文本含「共创」<br>L3 结构兜底 | 按钮 / 弹层 | `CONFIG` | 已添加时文案变「已添加」；`已添加 N 人`。⚠️ 会改作者署名，插件填它应让用户确认 | 分区展开 |
| `章节`（仅视频） | L1 文本「添加章节」/`div.add-chapter-title`<br>L2 `.publish-page-content-setting-content` 内 `noteType=Video`<br>L3 结构兜底 | 按钮 | `CONFIG` | — | 视频 tab |
| `添加短剧`（仅视频） | L1 文本「添加短剧」<br>L2 同上分区内<br>L3 结构兜底 | 按钮 | `CONFIG` | — | 视频 tab |

**C. 「添加组件」分区（`div.publish-page-content-component-content`）**

| 控件名（页面原文） | DOM 特征（3 层候选） | 类型 | 安全定性 | 回读判据 | 依赖 / 前置 |
|---|---|---|---|---|---|
| `添加地点`（选中后显示地名） | L1 `div.address-card-wrapper > select.address-card-select`（`placeholder="添加地点"`）<br>L2 `[class*="address" i] select`<br>L3 `.publish-page-content-component-content select` 第一个 | 下拉（可搜索、远程） | `CONFIG` | 选中后 Select 显示地点名；清空后回到 `添加地点`。空态文案「请先输入并搜索地点」，loading 态「加载中」。⚠️ 聚焦时平台会调 `navigator.geolocation.getCurrentPosition`（3s 超时）拿附近 POI——**插件 focus 它会触发一次定位授权请求**，要么先要用户授权，要么别 focus | 分区展开；多 POI 时「暂不支持多POI修改，前往小红书APP操作」 |
| `选择群聊` | L1 `div.group-card-wrapper > select.group-card-select`（`placeholder="选择群聊"`）<br>L2 `[class*="group-card" i] select`<br>L3 分区内第二个 select | 下拉 | `UNKNOWN` | 空态文案「暂无群聊 / 请在app端消息-发现群聊-创建群聊后使用」；选项分组「我创建的群聊」「我管理的群聊」。**为什么拿不准**：文案「选择群聊」不命中黑名单也不含定时词，按规则该是 `CONFIG`；但它的语义是**把笔记绑定到群聊**（改分发面），只读看不出来「绑定」会不会推给群成员。**建议按 RISKY 对待、插件不要自动填** | 分区展开 |
| `投票` | L1 `div.vote-block` / `div.vote-modal`（弹层）<br>L2 文本「添加投票」所在按钮<br>L3 分区内 | 按钮 + 模态 | `CONFIG` | 弹层 `div.vote-modal__title-text` 文案「添加投票」，页内摘要显示「N 个选项」。约束（bundle）：问题必填、选项 2–5 个；「笔记发布后，投票问题和选项不支持修改」 | 分区展开 |
| `关联直播预告` | L1 `div.live-preview-wrapper`<br>L2 `div.setting-card-wrapper` 内文本「关联直播预告」<br>L3 分区内 | 卡片按钮 | `UNKNOWN` | 卡片文案：未绑定时「关联直播预告」，绑定后「M月D日 HH:mm 标题」。**为什么拿不准**：它关联的是外部直播计划，只读看不出来关联会不会给已预约用户发通知 | 分区展开 |
| `预约下一场直播` | L1 `div.livenotice-info-text`（文案「预约下一场直播」）所在卡片<br>L2 `div.setting-card-wrapper` 内文本「预约下一场」<br>L3 分区内 | 卡片开关 | `CONFIG` | bundle 自带 tooltip 把后果说清了：「开启后，用户可以在当前笔记中看到"预约下一场"按钮」——纯笔记内展示，不涉推送 | 分区展开 |
| `添加小红圈` | L1 `div.red-circle-plugin` / `div.red-circle-select`<br>L2 分区内文本「添加小红圈」<br>L3 结构兜底 | 下拉 | `CONFIG` | 空态「暂无可选的小红圈」/「加载中」/「加载失败，点击重试」 | 分区展开 |
| `关联笔记` | L1 文本「关联笔记」/「暂无关联笔记」<br>L2 分区内<br>L3 结构兜底 | 按钮 + 弹层 | `CONFIG` | — | 分区展开 |
| `关联播客` | L1 文本「关联播客」<br>L2 分区内<br>L3 结构兜底 | 按钮 + 弹层 | `CONFIG` | — | 分区展开 |
| `添加路线` | L1 `div.travel-wrapper`<br>L2 `div.setting-card-wrapper` 内文本「路线」<br>L3 分区内 | 卡片按钮 | `CONFIG` | 已设置时卡片显示「路线名」+「包含N个地点」；清除路线后才允许添加地点（bundle 文案「清除路线设置后可添加地点」） | 分区展开 |
| `添加文件` | L1 文本「文件」<br>L2 分区内<br>L3 结构兜底 | 按钮 | `CONFIG` | — | 图文 / 播客 tab |
| `添加游戏` | L1 `div.game-image-preview`<br>L2 分区内<br>L3 结构兜底 | 按钮 | `CONFIG` | — | 分区展开 |
| 图片 / 视频「标记」 | L1 `div.marker-wrapper`<br>L2 分区内<br>L3 结构兜底 | 按钮 | `CONFIG` | — | 分区展开 |

**D. 「更多设置」分区（`div.publish-page-content-settings-content`）**

| 控件名（页面原文） | DOM 特征（3 层候选） | 类型 | 安全定性 | 回读判据 | 依赖 / 前置 |
|---|---|---|---|---|---|
| `定时发布` | L1 `div.post-time-wrapper > div.post-time-switch-container` 里的开关（文案「定时发布」）<br>L2 文本含「定时发布」的开关行<br>L3 `.publish-page-content-settings-content [class*="switch" i]` 按序 | 开关 | **`RISKY`** | 开关打开后：① 同容器下出现 `div.date-picker-container > ` DatePicker（`placeholder="选择日期和时间"`，格式 `YYYY-MM-DD HH:mm`）；② **底部发布键文案从「发布」变成「定时发布」**（见 §3.5.3 第 3 条）。tooltip 原文：「定时发布采用北京时间，支持选择未来 1 小时～14 天内的任意时间」。**用户已明确决定：这类可以配，但插件必须有二次确认** | 分区展开；时区非 UTC+8 时页面会先警示 |
| `允许正文复制` | L1 `.publish-page-content-settings-content` 内文本含「允许正文复制」的 `div.wrapper`<br>L2 同分区内 `[class*="switch" i]` 按文本匹配<br>L3 结构兜底 | 开关 | `CONFIG` | — | 图文 / 播客 tab |
| `允许合拍` | L1 `.publish-page-content-settings-content` 内文本含「允许合拍」的 `div.wrapper`<br>L2 同分区内 `[class*="switch" i]` 按文本匹配<br>L3 结构兜底 | 开关 | `CONFIG` | — | 图文 / 播客 tab |
| `评论权限` | L1 `div.collection-container > select.select`（`placeholder="评论权限"`）<br>L2 `select` 且 placeholder 含「评论」<br>L3 分区内第一个 select | 下拉 | `CONFIG` | 选项（bundle 原文）：`所有人可评论` / `仅互关好友可评论` / `仅粉丝可评论` / `仅自己可评论` | 分区展开 |
| `公开可见`（= 可见范围） | L1 `div.permission-card-wrapper`<br>L2 分区内文本匹配 `/(公开可见|仅自己可见|仅互关好友可见|只给谁看|不给谁看)/` 的卡片<br>L3 分区内第二个下拉卡片 | 下拉 + 模态 | `CONFIG` | 选中后面卡显示当前选项；选项（bundle 原文）：`公开可见` / `仅自己可见` / `仅互关好友可见` / `只给谁看` / `不给谁看`（后两个带右箭头、点开 `SelectUserModal` 选人，标题分别是「不给谁看」「只给谁看」）。**联动**：内容合作订单会把它锁成公开（见 §3.5.4） | 分区展开 |
| `专业审核通道` | L1 `.publish-page-content-settings-content` 内文本含「专业审核通道」的 `div.wrapper`<br>L2 同分区内 `[class*="switch" i]` 按文本匹配<br>L3 结构兜底 | 开关 | `CONFIG` | desc 原文：「作品发布前可快速获取准确的违规审核建议，避免发后违规处置错过流量窗口」 | 分区展开 |
| `允许向我送礼物`（赞赏） | L1 `.publish-page-content-settings-content input.thumb-input`<br>L2 同分区内文本含「允许向我送礼物」的开关<br>L3 `div.thumb-popover-content` | 开关 + 输入框 | `CONFIG` | 开关 `checked`；留言输入框 `placeholder="请输入给读者的留言"`。⚠️ 改留言会弹「将更新所有笔记的礼物留言，确认修改吗？」——**跨笔记生效**，插件不要自动改 | 分区展开 |

> ⚠️ **`div.wrapper` 是个陷阱类名，别裸用。** 2026-11-15 用 `xhs-aux-06.mjs` 在**未传图的真机页面**上
> 复跑时，`div.wrapper` 命中的是上传区外壳（`div.wrapper < div.drag-over < div.upload-wrapper < …`，
> 990×414）——发布页至少有三处独立组件都用 `div.wrapper` 当根类名（上传区、地点卡、可见范围卡、
> 各个开关行）。**所有 L1 都必须先用分区容器（`.publish-page-content-settings-content` 等）或
> 文本收窄，再找 `div.wrapper`。** 同理 `div.notation` / `div.wrapper` 也不能单独当判据。
>
> ⚠️ **「内容类型声明」的 Select 在 bundle 里属性名拼错了**：写的是 `lass:"declaration-wrapper"`
> （少一个 `c`），所以 `class="declaration-wrapper"` **不会**出现在 DOM 上，而是以
> `lass="declaration-wrapper"` 的属性形态落在 Select 组件的根元素上。真要按这个定位就用
> `[lass="declaration-wrapper"]`，但更稳的是按分区 + `placeholder="添加内容类型声明"`。

**E. 底部操作条与页级控件（【真机】+【bundle】）**

| 控件名（页面原文） | DOM 特征（3 层候选） | 类型 | 安全定性 | 回读判据 | 依赖 / 前置 |
|---|---|---|---|---|---|
| `发布` / `定时发布`（红色主按钮） | **在 `xhs-publish-btn` 的闭阴影 DOM 里**，普通 CSS 选择器**选不到**它。唯一可从浅色 DOM 读到的是宿主元素的属性：<br>L1 `xhs-publish-btn` 的 `submit-text` 属性（`"发布"` 或 `"定时发布"`）<br>L2 `xhs-publish-btn` 的 `submit-disabled` / `submit-loading` 属性<br>L3 阴影内的真实结构（已知但选不到）：`div.publish-page-publish-btn > button.ce-btn.bg-red`，`aria-disabled` / `aria-busy` | 按钮 | **`PUBLISH`** | 见 §3.5.5。**插件绝对不许点、不许填** | 表单渲染后 |
| `暂存离开` | 同上，宿主属性 `save-text` / `save-disabled`；阴影内是 `div.publish-page-publish-btn > button.ce-btn.white` | 按钮 | **`UNKNOWN`**（2026-11-15 复核改判，原为 `CONFIG`，理由见右） | 文案不命中 `SAVE_DRAFT_FORBIDDEN`，按文案规则该是 `CONFIG`。⚠️ **但它会把当前内容写成草稿存进草稿箱**——是一次真实的状态写入，不是纯配置。插件应当作「不可点击」处理，只在诊断里读它的 `disabled` 态。<br>**为什么按文案规则该是 `CONFIG` 却归 `UNKNOWN`**：`CONFIG` 的定义是「可以填/读，但必须有回读」，而这个定义套在一个会写草稿箱的按钮上会给出**错误的许可**——它让人以为「填它顶多没回读」，实际后果是往用户的草稿箱里落一份内容。`UNKNOWN` 这一级的用途正是「语义拿不准的不自动碰」，哪怕文案规则说它是配置。归 `UNKNOWN` 后它与 §3.5.4 里 `选择群聊` / `关联直播预告` 同级，插件不自动碰，只在被显式请求时给一句「语义未定」的诊断（设计裁定见 `docs/CONTROLS_ENVELOPE.md` §3.3） | 表单渲染后 |
| `上传图文` / `上传视频` / `写长文` / `发播客`（tab 栏） | L1 `div.creator-tab`，选中项带 `active` 类<br>L2 `div.header-tabs > div.creator-tab`<br>L3 文本匹配 tab 名 | tab | `CONFIG` | 选中项 `class` 含 `active`。**【真机】verified**：`?target=image` → 第 3 个 tab（上传图文）active；`?target=video` / 未知 target → 第 1 个（上传视频）active；`?target=article` → 写长文；`?target=audio` → 发播客。tab 文案不带 `role`/`aria-selected`/`data-testid`，**只能靠 `active` 类和文本认** | 无需登录也能看到 |
| `上传图片` / `文字配图`（图文 tab 未传图时） | L1 `div.image-upload-buttons > button`（两个）<br>L2 `button` 文本等于「上传图片」/「文字配图」<br>L3 `div.drag-over button` | 按钮 | `CONFIG` | **【真机】verified** | 图文 tab |
| `上传视频`（视频 tab 未传视频时） | L1 `div.upload-content button`<br>L2 文本「上传视频」<br>L3 `div.drag-over button` | 按钮 | `CONFIG` | **【真机】verified** | 视频 tab |
| `打开创作助手` | L1 `button.chat-fab`（`aria-label="打开创作助手"`）<br>L2 `div.chat-fab-wrap > button`<br>L3 右下角固定按钮 | 按钮 | `CONFIG` | **【真机】verified** | 无需登录 |
| `收起` / `展开`（分区折叠） | L1 `div.collapse-toggle`<br>L2 `div.publish-page-content-*-header > div.collapse-toggle`<br>L3 文本「收起」/「展开」 | 按钮 | `CONFIG` | 折叠时对应 `div.publish-page-content-*-content` 加 `collapsed` 类；**控件仍在 DOM 里**，只是不可见 | 表单渲染后 |

#### 3.5.3 本轮要回答的三个问题

**① 未登录态下这些控件长什么样？——`UNKNOWN`，且大概率是「不适用」。**

- 本轮**没有登出、没有清 cookie**（那本身就是破坏性操作），所以拿不到未登录态的真机快照。
- 但有一条硬事实足以回答问题：**四个 tab 全部是「先传媒体才出表单」**（见 ②）。
  未登录根本传不了媒体，所以「正文下方那排控件」在未登录态下**压根不会出现在 DOM 里**，
  不存在「登录遮罩盖在控件上、控件还在 DOM 里且可见」这个形态。
- 旁证：发布 bundle 与外壳 bundle（`index.ee084460.js` / `library-launcher.35569672.js`）
  里**搜不到** `扫码登录` / `未登录` / `请登录` / `login-modal` / `login-container` /
  `qrcode` 等任何登录门槛文案或容器——登录门槛不在发布页组件自己身上（在更外层的壳或 SSR）。
- 结论：现有 §3.7（原 §3.6）的 `LOGIN_LAYERS` 对**这些新控件不构成额外风险**；
  插件判登录态的现有逻辑不用改。真要复核，得由用户手动登出后再开一次发布页。

**② 「上传图文 / 上传视频 / 写长文 / 发播客」各自下方的控件一样吗？——不一样，且
**四个 tab 全都「先传媒体才出表单」**（【真机】verified，靠 URL 参数切换，没有点任何 tab）。**

| tab（`?target=`） | 未传媒体时页面上有什么 | 表单何时出现 |
|---|---|---|
| `image`（上传图文） | `上传图片` / `文字配图` 两个按钮 + `input.upload-input`（不可见） | 传至少 1 张图之后（§验证状态总览第 2 行已验证） |
| `video`（上传视频） | 只有 `上传视频` 一个按钮 | 传视频之后（**未验证**，本轮不传） |
| `article`（写长文） | `导入链接` / `长文合集` / `新建长文合集`（`div.article-wrapper` 落地页） | 点「新建长文合集」之类的入口之后（**未验证**，本轮不点） |
| `audio`（发播客） | `上传音频` / `通过RSS导入音频` / `添加RSS订阅`，外加一个可关闭的 `div.podcast-collection-tip` 播客合集提示条 | 传音频之后（**未验证**） |

- **对插件的含义**：`fillSlot` 现有的「先传图 → 等表单 → 再填」顺序对图文 tab 是对的；
  另外三个 tab 也都是同一形状（先媒体、后表单），所以「先传媒体」这个前置可以推广成通用规则。
- **`写长文` tab 的控件集与图文不同**（bundle 里它是独立的长文编辑器，底部是
  `button.save-btn`「暂存离开」+ `button.next-btn`「下一步 / 排版中」，还有
  `div.char-count`「字数：N」和 `div.auto-save-time`「自动保存于 HH:mm」；
  多步流程里 `button.submit` 的文案会在「下一步」和「发布」之间切换）。
  **插件目前不支持长文 tab，也不要去点它的 `next-btn`**——那是通往发布的第二步。
- `新生代创作大赛`（`I.d9.Activity`）是第五个 tab，但有条件才显示，本轮真机没出现。

**③ 有没有「填了之后就立刻改变页面状态」的控件？——有，至少 4 处，都会影响回读判据。**

| 触发 | 立刻发生的页面状态变化 | 对回读判据的影响 |
|---|---|---|
| `定时发布` 开关打开 | ① 同容器冒出 `div.date-picker-container` + DatePicker；② **底部红色主键文案从「发布」变成「定时发布」**（`xhs-publish-btn` 的 `submit-text` 属性跟着变） | 回读「定时发布设上了没有」最稳的判据是**宿主属性 `submit-text === "定时发布"`**（阴影 DOM 里的按钮选不到）。同时这条变化会让任何按 `/发布/` 匹配的守卫把主键当成发布键——正好是要拦的那一个 |
| `原创声明` 开关打开 | 「内容类型声明」下拉里的 `来源转载` 选项被禁用，tooltip 变成「已声明原创不可选择"来源转载"」 | 回读「内容类型声明」时不能假设选项全集；选了原创声明后 `来源转载` 读不到是正常的 |
| 绑定内容合作订单 | 可见范围被锁成「公开可见」，提示「内容合作笔记仅支持公开可见，修改可见性后继续操作」 | 可见范围的回读要容忍「被平台锁住、改不动」这种状态，别判成插件填失败 |
| 开启薯条加热 | 可见范围卡片出现警示「薯条加热中，受限可见性将影响推广效果」，且出现「如需修改可见范围，可前往小红书App端」 | 同上，警示文案是**附加**的，不影响原选项文本 |

#### 3.5.4 安全定性汇总（本节最重要的一张表）

| 定性 | 控件 |
|---|---|
| `PUBLISH`（绝对不许碰） | `发布` / `定时发布` 主键（`xhs-publish-btn` 阴影内的 `button.ce-btn.bg-red`）；长文流程里的 `button.submit`（「下一步 / 发布」）与 `button.next-btn` |
| `RISKY`（可配，但插件必须二次确认） | `定时发布` 开关 + 其 DatePicker（文案含「定时」，命中用户既定规则） |
| `UNKNOWN`（拿不准，插件先别自动填） | `选择群聊`（绑定群聊 = 改分发面，看不出会不会推给群成员）、`关联直播预告`（关联外部直播计划，看不出会不会通知已预约用户）、`暂存离开`（见下方备注） |
| `CONFIG` | 其余全部：正文下方的 `话题` / `话题模版` / `用户(@)` / `表情` / `时间点`、字数计数，`原创声明`、`添加内容类型声明`、`合集`、`共创`、`章节`、`添加短剧`、`添加地点`、`投票`、`预约下一场直播`、`添加小红圈`、`关联笔记`、`关联播客`、`添加路线`、`添加文件`、`添加游戏`、`标记`、`允许正文复制`、`允许合拍`、`评论权限`、可见范围、`专业审核通道`、`允许向我送礼物`、tab 栏、上传区按钮、`打开创作助手`、`收起/展开` |

> ⚠️ **`暂存离开` 为什么不按文案规则落 `CONFIG`**（2026-11-15 复核改判，原为 `CONFIG`）：它文案不碰黑名单，按文案规则该是 `CONFIG`；但它是**唯一一个「看起来是配置、其实是真实写入」的控件**——点它会把当前内容存成草稿进草稿箱（本轮开始前页面上就挂着「草稿箱(1)」，跑完还是 1，说明只读轮没添草稿）。**`CONFIG` 的定义（「可以填/读，但必须有回读」）套在一个会写草稿箱的按钮上会给出错误的许可**——它让人以为「填它顶多没回读」，实际后果是往用户的草稿箱里落一份内容。`UNKNOWN` 这一级的用途正是「语义拿不准的不自动碰」，哪怕文案规则说它是配置，所以归 `UNKNOWN`（设计裁定见 `docs/CONTROLS_ENVELOPE.md` §3.3）。它与 §3.5.2 E 行同一条证据链：和 `发布` 同住 `xhs-publish-btn` 的**闭阴影 DOM** 里（阴影内是 `div.publish-page-publish-btn > button.ce-btn.white`，CSS 选择器穿不透，见 §3.5.5），浅色 DOM 只能读宿主属性 `save-text` / `save-disabled`——插件应当作「不可点击」处理，只在诊断里读它的 `disabled` 态。归 `UNKNOWN` 后它与 `选择群聊` / `关联直播预告` 同级：插件不自动碰，只在被显式请求时给一句「语义未定」的诊断。

#### 3.5.5 发布 / 暂存离开 在闭阴影 DOM 里（对插件影响最大的一条）

bundle 里 `registerPublishBtnCE()` 用 `window.customElements.define` 注册了
`xhs-publish-btn`，实现是 `class extends HTMLElement`，并且在 `connectedCallback` 里
`this._sr = this.attachShadow({mode: "closed"})`，再把一个 Vue 应用挂进阴影里的 `div`。

**后果（两条，一条好一条坏）：**

1. **好**：`document.querySelector('button.ce-btn.bg-red')` 永远返回 `null`，
   CSS 选择器（包括 ego-browser / Playwright 的那套）**穿不透 closed shadow root**。
   所以 `platform-shell.js` 的 `isPublishControl()` / `safeClick()` 那圈
   「遍历 `document.querySelectorAll('button, [role="button"]')` 再按文案拦发布键」的守卫，
   **结构上就看不见这两个键**——不可能误点。这条红线是被平台的实现免费保证的。
2. **坏**：插件也**读不到**发布键的状态（`disabled` / 文案是「发布」还是「定时发布」）。
   唯一还能从浅色 DOM 读到的是宿主元素 `xhs-publish-btn` 上的属性：
   `is-publish` / `is-save-draft` / `submit-text` / `save-text` /
   `submit-disabled` / `submit-loading` / `save-disabled`
   （`attributeChangedCallback` 会把它们同步进 Vue props，Vue 侧也会在 `submitText`
   变化时更新宿主属性）。**要回读「定时发布设上了没有」，就读
   `document.querySelector('xhs-publish-btn')?.getAttribute('submit-text')`。**

> ⚠️ 这一条是【bundle】推断，**没在真机上验证过**（本轮不传图、拿不到发布页表单）。
> 真机复核时要专门验：`xhs-publish-btn` 这个标签在不在、`submit-text` 属性读不读得到、
> 打开定时发布后它变不变。这条值得单独列一条待验项。

#### 3.5.6 怎么补真机复核（下一轮探针照这个写）

沿用 `docs/REAL_DOM_PROBE.md` §2.1 的协议：**由用户手动传一张图**（探针不上传），
然后跑一份纯只读快照。脚本已落在
`本机探针目录（原始输出未随仓库提供）/xhs-aux-06.mjs`，
输出 `xhs-aux-06.txt`；跑法是 `ego-browser nodejs < xhs-aux-06.mjs`。
它做这些事（全部只读）：

1. 复判 §3.5.2 表里每一条的 L1 / L2 / L3 命中情况（命中层名可读）；
2. 逐个输出控件的 `data-testid` / `aria-label` / `role` / 类名 / 可见性 / 尺寸 / 祖先链；
3. 专测 §3.5.5：`xhs-publish-btn` 在不在、`submit-text` 等属性读不读得到；
4. 专测 §3.5.3 ③：打开「原创声明」后「内容类型声明 → 来源转载」是不是真的被禁用
   （**只读 `disabled` / tooltip，不点开关——所以这条只能等用户手动开一次再复跑**）；
5. 复判 tab 栏（`div.creator-tab` 的 `active` 类）。

### 3.6 缩略图计数（3 层，用于回读「图片真的进去了吗」）
| # | 层名 | 匹配方式 |
|---|---|---|
| 1 | `语义·文件输入所在容器` | `fileInput.closest(...)` 容器里的 `img` |
| 2 | `类名·预览/缩略图容器` | 带 preview / thumb / upload 类名容器里的 `img` |
| 3 | `结构·新出现的 blob/data 图片` | 全页 `img[src^="blob:"], img[src^="data:"]` |

**真机实测（2026-11-18）**：全新页上第 1 层数不到（`input.upload-input` 被移除后
`closest()` 没有锚点），命中第 2 层；那一层会把页面上带 preview / thumb / upload
类名的**所有** `<img>` 一起数进来（一次成功的单图上传读到 17），所以面板详情里的
「图片 0 → 17 / 应传 1 张」是**层计数**而不是张数——张数以页面右上角的 `N/18`
计数器为准。判据因此只比**增量**（见 §四），不比绝对数。

### 3.7 登录态识别（不登录，只识别）

- URL 命中 `/login` / `/sign_?in`
- `语义·登录遮罩`：可见登录容器 / 二维码容器
- `类名·登录面板`：带 login 类名的容器
- 页面文本命中 `/(扫码登录|登录后|请先登录|立即登录|手机号登录)/`

判定：URL 含 login → 直接算登录态；否则要「命中登录层」**且**（正文编辑区不存在
**或** 登录层盖住 ≥50% 视口）才算。命中后面板只显示
「请先登录小红书创作服务平台，然后刷新本页」+ 关掉填入按钮，**不填任何东西、
不去登录**。

### 3.8 图片上传链路的四个真机 bug（2026-11-18，ego lite 只读注入探测 + CLI 真机投递复验）

这一节是 2026-11-18 的产物：先在同一套注入机制上做**只读**变体对照（同一个
DataTransfer → 直接赋值 `input.files` → 派发 `change` 的机制，只改 File 名字），
再用 CLI 投递真稿复验修完之后的链路。探针脚本
`~/ego/xhs-upload-inject-20261118/round-01…08.mjs`，复验脚本
`~/ego/xhs-upload-fix-20261118/round-01…17.mjs`。

#### 3.8.1 Bug 1（主因，一行）：注入的 File 名字没有扩展名

| 变体 | 结果 |
|---|---|
| File 名 `pubkit-image-1`（**无扩展名**） | **无任何反应** + 一条 toast「检测到原图为gif格式，不支持gif及其转化的图片」（约 1.4s 弹出、3.5s 消失）。没有缩略图、没有标题框、没有 ProseMirror |
| File 名 `card-1.png` | 1–2s 内：计数 `1/18` + 标题框 + ProseMirror **全出** |
| 3 张 `card-1/-2/-3.png` | 计数 `3/18`（约 3s） |
| `.png` 的字节命名成 `card-1.jpg` | **照样收**——平台只认扩展名在白名单里，**不校验魔数** |

`input.upload-input` 的 accept 是 `.jpg,.jpeg,.png,.webp`（**不含 gif**），上传区文案
也明说「不支持 gif、live 及其转化后的图片」。所以无扩展名的名字被平台归到「不认识 /
疑似 gif」一档，整个拒收，**只弹 toast、不渲染任何东西**。

**修法（一处修好，全覆盖）**：`plugin/content/platform-shell.js` 新增
`ensureImageExt(name, mime, url)`——传入的 name 没有扩展名时按 blob 的 MIME 补
（`image/png`→`.png`、`image/jpeg`→`.jpg`、`image/webp`→`.webp`…），MIME 认不出来时
从来源 URL 的路径末段取；已经有扩展名的名字**原样返回**。它挂在 `dataUrlToFile` 与
`fetchDirect` 两条造 File 的路上，所以 **xhs / x 两侧 + 两条兜底路都覆盖**，没有在三个
调用点各写一遍。（本地封面图走 `fetchViaBackground` → dataUrl 路，SW 的 `fetchImage`
可能把 `file://` 的 Content-Type 报成 `application/octet-stream`，所以来源 URL 也一路
传进 `dataUrlToFile`，那一级兜底专门接它。）

#### 3.8.2 Bug 2：320ms 固定睡眠把成功的上传判成失败（假阴性）

`fillImages` 原来 `setInputFiles` 后只 `await shell.sleep(320)` 就数一次缩略图，
而真机实测缩略图要 **1–3 秒**才渲染 → 320ms 时计数还是上传前的 0 张 → `out.ok`
恒 false → 面板「填入失败，可重试」，用户照着提示重试只会再往发布页里塞一张。
**假阴性比假成功更隐蔽**：内容其实已经进发布页了。

**修法**：改成有界轮询，与 X 侧共用 `platform-shell.js` 的
`shell.awaitCount(read, need, {polls, every})`（120ms 一轮、上限 50 轮 ≈ 5s，覆盖实测
1–3s 再加余量），等到就返回；超时把**最后一次观测值 + 实际等了多久**交回去。等了多久
是量出来的，写进 notes（「缩略图轮询实际等待 N ms（上限 6000 ms）」）与 detail
（「缩略图等待 N ms」）——真机复验读到 **240 ms**（那一轮平台很快），1–3s 是慢时的区间。

#### 3.8.3 Bug 3：上传成功后 `input.upload-input` 会从 DOM 里被移除

真机实测：上传成功后平台把 `input.upload-input` 移除、再建一个新的。所以 `fillImages`
**每次上传前都重新 `pickLayered(FILE_LAYERS)`**，不缓存调用方给的那个元素——缓存的节点
下一次 `setInputFiles` 会落在一个已经脱离页面的 input 上，页面什么反应都没有（连 change
的监听者都没有）。

#### 3.8.4 Bug 4（复验时才抓到）：SW 开页后内容脚本比上传区先跑

第一次真机投递（2026-11-18 12:31，回执 `20261118-123132-0702`）报的是
「页面上找不到：图片文件输入框（选择器分层全部落空，平台可能改版了）」——而同一个 URL
过几秒点「重新填入」一切正常。量了一下：CLI 落盘到回执总共 2.7s，内容脚本 boot →
拿到槽 → 跑 fill 全在前面，上传区还没渲染出来。这与 X 侧 2026-11-17 的 composer 竞争
（`content-x.js` 的 `awaitLayered`）是**同一类竞争**。

**修法**：`fillSlot` 找文件输入那道门改成有界轮询（`shell.awaitLayered`，轮询本体
2026-11-18 起提到 `platform-shell.js`，xhs / x 共用一份），只拿 `FILE_LAYERS` **前两层**
当门——第 3 层「发布表单里唯一的文件输入」在视频 tab 上命中的是视频输入，拿它当门等于
永远等得到，「点上传图文 tab」那道兜底就永远不跑。等不到再走 `ensureImageTab` 兜底、
再等一轮，最后才退回整套（「页面已经有图 → 文件输入全是隐藏节点」那条诊断要靠它落空）。

> ⚠️ **改完内容脚本必须重载扩展**：Chromium 把 content script 缓存在扩展进程里，
> 直接改磁盘上的文件、只刷新页面**不生效**（表现为「代码明明改了，行为还是旧的」）。
> 本次就是先在 `chrome://extensions` 点了一次「重新加载」才复验成功的。

#### 3.8.5 作废的旧推断（依据是哪次实测）

| 旧推断 | 作废依据 |
|---|---|
| 「上传失败是因为小红书不响应程序化注入 / 需要原生 setter 或 drop 路径」（2026-11-17 结论） | **2026-11-18 变体对照**：同一个机制只把 File 名字从 `pubkit-image-1` 改成 `card-1.png`，就从「完全无反应」变成「1–2s 出 `1/18` + 标题框 + ProseMirror」。机制本身有效，Vue 3 页面上**直接赋值 `input.files` 就生效**，不需要原生 setter、不需要 drop |
| 「`fillImages` 固定睡 320ms 足够等缩略图」 | **2026-11-18 真机实测**：缩略图 1–3s 才渲染，320ms 读到的是上传前的基线 → 假阴性 |
| 「内容脚本跑起来时上传区一定已经在 DOM 里」（渐进披露只被理解成「没传图时没有标题/正文」） | **2026-11-18 回执 `20261118-123132-0702`**：SW 开页后约 2 秒内容脚本就跑完了 fill，上传区还没出现 |
| 「上传失败时面板说『平台可能改版了』就够了」 | **2026-11-18**：格式被拒和平台改版在面板上长得一模一样。现在把平台的 toast 原文读进 notes（`readToasts`），读不到也照实写「页面上没读到提示 toast」，不编一个平台提示 |

#### 3.8.6 真机复验结果（2026-11-18 12:41，回执 `20261118-124142-acee`）

标题 17 字（≤ 20 上限，不截断）+ 391 字正文 + 2 个话题 + 1 张本地封面
（`landing/article-img/gen/card-1.png`，2304×1728，70138 字节），CLI `--browser ego` 投递：

- 计数 `1/18`；上传区出现 2304×1728 的 blob 缩略图
- 标题框 value = `PubKit 实机测试稿 1118`（与投递标题逐字一致，17 字）
- ProseMirror 在 DOM 里，正文含首段「这是 PubKit 的自动填充测试稿…」与全部三段
- 话题 2/2（`#PubKit`、`#实机测试` 落在正文末尾）
- 面板「已填好，待发布」，detail：`标题 17 字｜正文 391 字｜图片 0 → 17 / 应传 1 张｜
  缩略图等待 240 ms｜话题 2/2 个｜缩略图命中层：类名·预览/缩略图容器｜
  正文命中层：语义·contenteditable 正文区`，notes：`缩略图轮询实际等待 240 ms（上限 6000 ms）`
- 命中层：标题 `语义·标题输入框`、正文 `语义·contenteditable 正文区`、文件 `语义·图片文件输入`
- 回执 `ok:true`（`state: injected`、`detail: 已填入小红书发布页`）；**没有**任何假的
  「图片没落稳」/「图片没有进去」
- 页面仍停在发布页，无发布成功提示，「发布」键一次没点（见 §八红线）

---

## 四、填入与回读校验判据

`fillSlot(slot, ctx)` 的顺序（2026-11-15 按真机**渐进披露**重排；2026-11-18 再把
「找文件输入」那道门改成有界轮询）：**有界地等图片文件输入出现**（只等 `FILE_LAYERS`
前两层；第 3 层在视频 tab 上命中的是视频输入，拿它当门会让 tab 兜底永远不跑）→
等不到再万一落在「上传视频」tab 就点一下「上传图文」兜底、重找 → **先传图** →
有界地等标题/正文渲染出来（上传整体失败时只给短宽限，不傻等）→ 等之后再找标题/正文 →
缺失即失败返回（`detail` 列出「页面上找不到：正文区 / 标题输入框」）→
标题 → 正文 → 话题 → 汇总回读。每一步的判据：

| 步骤 | 判据 | 失败时 |
|---|---|---|
| 标题写入 | `readInputValue(el).length === title.length` | `ok:false`，detail「标题回读校验失败：期望 N 字，实际 M 字」 |
| 标题截断 | `title.length > spec.titleLimit` → 截到前 20 字 | 不失败，`notes` 明写「标题超出小红书上限（20 字），已截断为前 20 字」 |
| 正文写入 | `sameText(readEditableText(el), body)`（忽略尾部空白差异） | `ok:false`，detail「正文回读校验失败：期望 N 字，实际 M 字」 |
| 话题 | 每个 tag 必须回读到真实 chip（`a.tiptap-topic[data-topic]` 的 `name` 精确匹配）；纯文本 `#tag` **不算**。追加不带尾空格、等 400ms、只点文字匹配项、点完等 200ms | 点空/面板没开/只有不匹配项 → 进 `missing` 并写 notes；正文里留下的纯文本 `#tag` 不删，notes 明说「未落成话题，正文里留了纯文本」；超 10 个 / 命名预检失败也进 `missing`。`applied.length` 用于判定正文是否被话题改动过 |
| 图片 | `files` 全部 set 成功后**有界轮询**等缩略图增量（`shell.awaitCount`，120ms 一轮 / 上限 5s；真机 1–3s），**比增量**：`imgRes.count < imgRes.before + imgRes.files` → `ok:false`（`before` 是上传前的缩略图基线）。上传前重新查一次文件输入（上传成功后平台会把 `input.upload-input` 移除重建） | 超出上限的进 `notes`（「多出的 N 张没有填入」）；单张失败的进 `notes`；实际等了多久进 `notes`（「缩略图轮询实际等待 N ms（上限 6000 ms）」）；增量不达标时 `notes` 明写「图片没有进去：上传前 N 张 → 上传后 M 张（轮询 N ms 仍没多出来，这次要传 K 张）」+ **平台 toast 原文**（读不到就写「页面上没读到提示 toast」）+ 两种已知成因（扩展名被拒 / 页面已经有图） |
| 整体 ok | 正文读回 = 原文（或确有话题改动）**且**图片增量对齐 | 否则 `ok:false` |

返回值里的 `charCount` / `limit` 交给面板判超长：`charCount > limit` 时状态是
**「超长，需你精简或拆条」**，正文**原样填入，不截断**。一切正常时面板状态是
**「已填好，待发布」**，并由内容脚本给 SW 回一条 `draftResult` 回执（`ok:true`）。

### 幂等
`platform-shell.js` 的 slot pipeline 用
`key + draftId + title + html` 做指纹（**不含 `writtenAt`**），命中
「已填过」集合（`FILLED_KEEP=50`）或 5 秒内刚到达过（`DEDUP_MS`）就跳过。
同一槽重复到达不会把正文填成两份、图片不会变多、发布键依旧不点
（`verify23.js` ①组后三条断言）。

---

## 五、E2E / 单测断言清单（假页）

**`tests/e2e/verify23.js`（真 Chrome + HTTPS 假页 + host-resolver 映射，109 条全过，2026-11-25 实跑）**
。小红书假页已按真机**渐进披露**搭：一开始只有上传区，标题/正文/话题/发布由
`pageScript` 在传图后才渲染——**填入顺序错了会在这里现形**（旧假页一上来全摆出来，
所以错误的顺序也能蒙混过关）。假页文件输入的 accept 用真机的
`.jpg,.jpeg,.png,.webp`（不是 `image/*`——旧假页写 `image/*` 正好让 `FILE_LAYERS`
第 1 层在假页上命中、在真机上死亡）。中与小红书相关的：①组（面板挂载、平台标 xhs、拿到 tabId、
槽写入、状态「已填好，待发布」、标题落框、缩略图 1 张、
**话题落成唯一真实 chip（`a.tiptap-topic[data-topic]`，`name=日常`；正文里的纯文本
`#日常` 不算）**、**发布计数 = 0**、
三层命中层名分别是「语义·标题输入框」/「语义·contenteditable 正文区」/
「语义·图片文件输入」、重复到达幂等、无脚本异常）+ ②组（登录页给登录提示、
无发布表单、没点发布、无异常）+ ⑥组（小红书页不消费 x 的槽、跨平台没点发布）
+ **⑦组（落到「上传视频」tab 时，插件自己点「上传图文」兜底，最终文件输入命中
「语义·图片文件输入」层、发布计数仍 0）**
+ **⑧组（「页面已经有图」，2026-11-15 真机结论入账）**：
  ⑧-A 假成功守门——预先渲染 1 张缩略图、`change` 之后不加图（复刻真机隐藏 input 的
  行为），填入**不得**报「已填好，待发布」，诊断要说清「图片没有进去」、详情要有
  「N → M / 应传 K 张」增量（防 `thumbs.count >= files.length` 绝对数量复辟）；
  ⑧-B 已有图诊断——文件输入 `hidden` + 类名为空 + 真机形状 accept（复刻真机页面状态 B），
  诊断必须归因「页面上已经有图」并让用户关掉重开，且**不得**出现「平台可能改版了」。

**`tests/t_platform_content.js`（jsdom，全过）**中与小红书相关的：
第 1 组（完整填入 + 三层命中 + 回执 + 幂等）、第 2 组（标题截断到 20 字且等于
前 20 字）、第 3 组（话题只认真实 chip：已有 chip 不重复追加、纯文本不算、
@ 用户列表零点击、尾空格不弹面板、不匹配项绝不点第一个、面板缺失/只有不匹配项
→ `missing` 且 `ok=false`、超 10 个话题与命名预检）、
第 6 组（登录页不填不点）、第 7 组（别人的 tabId 的槽不消费）、
第 8 组（xhs 脚本不消费 x 槽）、第 9 组（`autoInject:'manual'` 只出预览卡片，
点「一键填入」才填，且依旧不点发布），
+ **⑳ 组（2026-11-18 图片上传链路，§3.8 的回归）**：
  H0 `ensureImageExt` 纯函数判据（无扩展名按 MIME 补、已有扩展名原样返回、MIME 认不出
  来按来源 URL 补、都认不出来不瞎编）+ H0-b/H0-c 走完整条 `imageEntryToFile` /
  `dataUrlToFile` 出来的 File **名字带扩展名**；
  H1 缩略图迟到 2.5s 也要等到（假阴性回归，顺带钉「注入的 File 名字 = `pubkit-image-1.png`」）；
  H2 `input` 被平台移除重建后重新查到新的那个（旧的脱离页面的节点一个文件都不收）；
  H3 图被拒时平台 toast 进 notes（格式被拒与平台改版能分开）+ H3-b 读不到 toast 也照实收尾；
  H4 上传区晚到 900ms 也能填好（渲染竞争回归）。

---

## 六、已知不确定点（都是真机才能定的）

1. **第 5 层「结构·正文区上方的输入框」可能抓错。** 它假设标题框和正文区在同一个
   `form` / `[class*="publish"]` 容器里、且是其中第一个可见 text input。真机若发布页把
   标题放在弹层里、或第一个 input 其实是别的字段，就会命中错的框。
2. **`maxlength=20` 是强信号但可能变。** 平台若改成 `maxlength` 不带值或用
   `maxLength` 属性由 JS 设置，第 2 层失效，退到第 3/4 层。
3. **正文区第 1 层靠 `pickLargest` 猜「最大的可编辑区就是正文」。** 若真机在发布页
   同时渲染一个被隐藏/极小的 contenteditable（比如评论区草稿箱），体积比较可能反转；
   `isVisible` 已挡掉不可见的，但「可见但很小」仍可能干扰。
4. **话题时序（400ms / 200ms）是拍的。** 真机若联想更慢，会点空；点空只会进
   `notes`，不会误发布，但话题就落不上。**注意尾空格会提前关面板**
   （`allowSpaces:false`）——追加必须用 `#tag`，不能用旧代码的 `#tag `。
5. **话题 chip 的真实 DOM 形状已按 bundle 钉死**（`a.tiptap-topic[data-topic]`，
   `data-topic` 是 JSON、`name` 是话题名），但**还没在真机 DOM 上复核**：若平台
   改类名或把 `name` 换成别的字段，`hasTopic` 会判失败（安全侧失败：只报 notes，
   不误判成功）。@ 提及是 `a.tiptap-at[data-user]`，绝不算话题。
6. **缩略图计数第 3 层**按 `blob:` / `data:` 前缀认新图。若平台用
   `https://sns-img…` 直链，第 3 层数不到，会退化成 `count < files` → `ok:false`
   （表现是「填了但面板说失败」，不会误发）。**2026-11-18 真机**：命中的是第 2 层，
   且它把页面上带 preview / thumb / upload 类名的所有 `<img>` 一起数进来（单图上传
   读到 17），所以面板里的「图片 0 → 17」是层计数，张数以 `N/18` 计数器为准。
7. **上传是否触发平台侧压缩/校验**（比如张数上限提示弹窗）完全没验——需要登录态。
8. **多图上传没在真机验过**：2026-11-18 的探针只跑到 3 张（`3/18`，约 3s），
   CLI 复验只投了 1 张封面。18 张上限、超限提示、以及多图时缩略图轮询要等多久
   （3 张约 3s，18 张会不会线性变长）都还没实测。

---

## 七、真机复核清单

分两阶段。**第一阶段只跑探针**（只读，几分钟搞定，不碰发布）；
第二阶段等选择器按探针结论改完之后，再用插件灌真稿验证（需要登录态，见文末）。

### 7.1 第一阶段：跑探针（现在就能做）

怎么跑见 `docs/REAL_DOM_PROBE.md` §2.1：登录态打开
`https://creator.xiaohongshu.com/publish/publish?target=image` → F12 → Console →
整段粘贴 `tools/probe-xhs-publish.js` → 回车 → 按屏幕提示点四个框 → 90 秒后回贴
`【S1】`~`【S9】`。**全程不点「发布」。**

下表把本文的每个待核对项指向探针的具体输出段——**回贴回来按段号对答案**：

| # | 待核对项 | 看探针哪一段 | 判据 |
|---|---|---|---|
| 1 | 发布页精确 URL 是不是 `/publish/publish`；登录后入口在哪 | `【S1】` 的 `url` / `entryLinks` / `stateGlobals` | `url` 与 `PLATFORM_TABLE.url` 逐字比对 |
| 2 | 标题 5 层哪层命中、命中的是哪个元素 | `【S2】` 的 `winner.name` + `winner.el` + 每层 `matchCount` / `candidates` | 赢家是第 1 层 = 语义层猜对；落在第 5 层 = 前 4 层与真机不符，要改 |
| 3 | 标题框 `maxlength` 实际值（20 会不会变） | `【S2】` 里标题候选元素的 `maxlength` | 不是 `20` 就把第 2 层改掉或降级 |
| 4 | 标题框是 input 还是 textarea、是不是 contenteditable | `【S2】` 的 `tag` / `contentEditable` | 决定走 `setInputValue` 还是 `setEditableText`（代码两个分支都有，但要确认真机走哪支） |
| 5 | 正文区 3 层哪层命中；`pickLargest` 在跟谁比 | `【S3】` 的 `winner.name` + `【S6】` 的 `candidates.editables`（面积排行 + `titleish` 标记） | **已答（2026-11-15）**：赢家是第 1 层（`isTitleish` + `pickLargest` 选中 `div.tiptap.ProseMirror`，632×140）；若 `【S6】` 里有面积接近的第二个可编辑区，第 3 层兜底会翻车 |
| 6 | 正文编辑器是 contenteditable 还是 textarea | `【S3】` 的 `tag` / `contentEditable` | 若是 textarea，`setEditableText` 整条路都要换成 `setInputValue` |
| 7 | `execCommand('insertText')` 在真机正文区能不能用 | `【S1】` 的 `capabilities.execCommand` / `capabilities.queryCommandSupported_insertText` | **已答（2026-11-15）**：`insertText` 返回 `true`、未触发 `textContent` 兜底、落成两个真正的 `<p>`、blur 之后没被吃掉 → `setEditableText` 主路径在真机成立 |
| 8 | 文件输入 3 层哪层命中、`accept` 实际值、一页几个 | `【S4】` 的 `winner.name` + `【S6】` 的 `candidates.fileInputs`（每个的 `accept` / `multiple` / `hostSelector`） | **已答（2026-11-15）**：真机 accept 是 `.jpg,.jpeg,.png,.webp`——**没有 `image` 子串，第 1 层因此失效**，已改成认扩展名；且**传过图之后**三个 file input 全部不可见、类名全空 → 三层全空（见 §3.3 末尾） |
| 9 | 话题是独立输入框还是正文内 `#` 触发 | `【S6】` 的 `candidates.textInputs`（有没有第二个像话题框的输入框）+ `【S2】` 候选里有没有 placeholder 带「话题 / #」的 | 有独立话题框 → §3.4 的流程要加一层 |
| 10 | 联想下拉的容器与条目选择器 | `【S8】` 的 `suggestions[]`（每个容器的 `selector` / `testid` / `itemCount` / `firstItems` / `matchedLayers`） | `matchedLayers` 为空 = 现有 3 层一条都没命中，要按真实容器补第 4 层 |
| 11 | 话题 chip 回读（平台把 `#tag` 换成 DOM chip 后 `hasTopic` 还认不认） | `【S8】` 的 `interactions` 里 `type:'body-text'` 那条的 `chipCount` / `prefix` | `chipCount > 0` 且正文 `prefix` 里看不到 `#tag` 原文 → chip 分支必须按真实类名改 |
| 12 | 缩略图计数 3 层哪层数得到 | `【S7】` 的 `thumbLayers[]`（每层 `count`）+ `【S6】` 的 `imageSummary`（`blob` / `data` / `http` 各几张）+ `【S9】` 的 `dom.images[]`（逐个 `srcKind`） | **已答（2026-11-15）**：已传图的页面上缩略图 1 张（第 1/2 层数得到）、但 **blob 图片 3 张**——第 3 层会把页面上的装饰 blob 图一起数进来。所以增量判据走 `countThumbnails` 的层序（先容器、再类名、最后才 blob），不能单看第 3 层 |
| 13 | 登录态判定依据（URL / 登录容器 / 页面文案哪条真机成立） | `【S1】` 的 `loginVerdict.via` + `loginLayers` | 登录页 `via` 不是 `url` 也要能判出来；已登录页 `loginVerdict` 必须是 `null` |
| 14 | 登录态靠哪个 cookie 域（content script 能否常驻） | `【S1】` 的 `cookieNames` | 决定要不要在 SW 侧补 `credentials` / 代传通道 |
| 15 | 上传接口形态（是否像微信一样需要页面内 token） | `【S8】` 的 `net[]`（上传相关请求的 URL / 方法 / `headers` 名 / `body.kind`） | `body.kind === 'FormData'` + 需要页面内签名头 → 与微信同构；能裸 fetch → 可走后台通道 |

跑完把 `【S1】`~`【S9】` 回贴即可；主控按上表逐条改选择器，改完同步
`docs/XHS_DOM_ANALYSIS.md` §三 与探针里那份逐字复制的分层定义。

> ⚠️ **控制台读不到插件的全局变量。** DevTools Console 跑在页面主世界，content script
> 跑在隔离世界，所以在控制台里打 `globalThis.__pubkitXhs` 是 `undefined`。
> 探针因此自带一份从 `content-xhs.js` 逐字复制的分层定义，自己判定「哪一层命中」。
> （本清单早期版本写的「DevTools 里确认 `globalThis.__pubkitXhs.state === 'editor'`」
> 实际不可靠，已废弃，改为按探针输出核对。）

### 7.2 第二阶段：改完选择器后，用插件灌真稿（需要登录态）

选择器按探针结论改完之后再做，顺序依旧只观察、不点发布：

- [x] 面板根元素上的 `data-pubkit-title-layer` / `data-pubkit-body-layer` /
      `data-pubkit-file-layer` 三个属性值抄下来，与 §三 的表对齐
      （**2026-11-18 已做**：语义·标题输入框 / 语义·contenteditable 正文区 / 语义·图片文件输入，见 §3.8.6）
- [x] 灌一条 17 字标题 + 391 字正文 + 2 个话题 + 1 张本地封面，看面板是否「已填好，待发布」，
      标题/正文/缩略图是否都在（**2026-11-18 已做**，回执 `20261118-124142-acee`，见 §3.8.6；
      标题 ≤20 字所以不触发截断，截断那条由假页用例第 2 组钉住）
- [ ] 灌一条 25 字标题，确认截断到 20 字且面板有截断说明（假页用例第 2 组已钉；真机未跑）
- [ ] 灌一条 1100 字正文，确认面板「超长，需你精简或拆条」且正文没被截（假页已钉；真机未跑）
- [ ] 灌 20 张图，确认只填 18 张且面板说明多出 2 张（**未做**——2026-11-18 只投了 1 张封面）
- [ ] 话题：确认 `#tag` 后面出现联想面板、**只点文字匹配项**、回读到
      `a.tiptap-topic[data-topic]` 的 `name`（**2026-11-18 只验证了正文文本 2/2，
      没有验证 chip**；2026-11-22 复核发现旧实现是**假成功**——正文里只是纯文本
      `#日常`，下拉一次没点，面板却报 2/2。真机 chip DOM 仍未复核）
- [ ] 同一槽重发一次，确认正文没有变成两份、图片没变多（假页用例第 1 组后三条已钉；真机未跑）
- [x] 全流程盯发布按钮：**计数必须恒 0，插件绝不代点**（**2026-11-18 已做**：页面仍停在发布页、
      无发布成功提示、发布键未被点；探针全程只 `page.evaluate` 只读 + 一次截图，
      `chrome://extensions` 上点过一次「重新加载」——那是浏览器扩展管理页，不是发布页）
- [ ] 退出登录再开发布页，确认只出登录提示、不填（假页用例第 6 组已钉；真机未跑）
- [ ] 最后人工点一次发布，确认填进去的内容能正常发出去（这是唯一由人完成的发布动作；**故意没做**）

---

## 八、红线复述

只填不发。`platform-shell.js` 的 `safeClick` 是唯一的点击入口，
命中 `[data-testid="tweetButton"]` / `button[type="submit"]` 或文案匹配
`/(发布|发表|立即发布|确认发布|投稿|post|publish|tweet)/i` 的控件一律拒点并
`console.warn`。小红书脚本自身没有任何调用真实发布键的代码路径。
