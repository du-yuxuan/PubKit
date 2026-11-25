# 微信公众号编辑器 DOM 分析

> **历史技术记录，非当前设计。** 调研于 2026-08-20，下文的选择器与结构是当时的观察结果；
> 插件当前依赖的选择器以 `plugin/content/content.js` 的 `findEditor` / `findTitleEl` 为准，
> 微信改版后本文不会自动同步。注入方式的选择依据（**为何优先官方 JSAPI**）
> 见本文 §四；插件职责边界见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §七。

> 调研时间：2026-08-20
> 工具：ego-browser（ego lite 浏览器）
> 账号：演示账号

---

## 一、编辑器页面 URL

```
https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10&createType=0&token={TOKEN}&lang=zh_CN&timestamp={TS}
```

- `type=10` 图文消息（**必须是 10，不是 77**，见下方警告）
- `action=edit` 编辑模式
- `isNew=1` 新建文章

> **`type=77` 是个坑（2026-10-25 实测）**：`type=77` 的新建文章页会报
> 「系统错误(200004)，请点击返回首页」——**页面根本不渲染**，编辑器正文区不存在。
> 插件于是永远等不到编辑器，表现就是「点了导入，编辑器开了但没反应」。
> `type=10` 实测正常渲染（ProseMirror ×2、`.rich_media_content` ×1）。
> `plugin/background/service-worker.js` 的 `EDITOR_URL_BASE` 现在写的是 `type=10`。
>
> 早期版本的 URL 示例（本文 2026-08 调研时记的）写的是 `type=77`——那行是**错的**，
> 记下来是为了说明这个坑的来源，不是当前推荐值。

---

## 二、编辑器技术栈

**ProseMirror**（不是 UEditor！）

- 正文编辑区：`.ProseMirror.ProseMirror-focused`
- ProseMirror 是结构化的富文本编辑器，不是传统的 contenteditable
- 但 `document.execCommand('insertHTML')` 仍然有效

---

## 三、核心 DOM 选择器

| 元素 | 选择器 | 类型 | 说明 |
|---|---|---|---|
| 标题输入 | `textarea#title` | textarea | 请输入标题 |
| 作者输入 | `input.js_author` | input | 选填 |
| 正文编辑器 | `.ProseMirror.ProseMirror-focused` | div[contenteditable] | 核心编辑区 |
| 正文占位符 | `.editor_content_placeholder` | div[contenteditable=false] | 提示文字（非真实编辑器） |
| 工具栏 | `.media_extra_inner`（「导入文档」那组） | div | 我们的入口按钮挂这里。**已在真实后台实测**（2026-10-24）。原生插入类按钮在 `.media_header_wrap` › `.media_list_box` › **3 个**同名 `ul.tpl_list`（原生 `li.tpl_item` 分别 3 / 9 / 1 项）。旧类名 `.editor-toolbarbox-placeholder` 在新版里已退化成 `position:fixed` 的空占位 div，见 §九点六 |
| 保存草稿 | 底部「保存为草稿」按钮 | button | pageAction。**没有已知选择器**，只能按可见文案找（2026-11-14「自动存草稿」实现：白名单「保存为草稿/存草稿/保存」精确匹配，黑名单「发表/群发/预览/发布/上线/提交/发送」一律排除，见 `PUBKIT_PROTOCOL.md` §八·1） |
| 预览 | 底部「预览」按钮 | button | pageAction |
| 发表 | 底部「发表」按钮 | button | pageAction |

---

## 四、注入方式

**首选：微信官方编辑器 JSAPI。** 拿不到时才回退到 DOM 方案（§四·二）。

---

### 四·一、官方编辑器 JSAPI（首选）

微信把编辑器的一部分能力以 jsApi 形式挂在页面上的 `window.__MP_Editor_JSAPI__`
（官方文档：服务号 → 编辑器 JSAPI，
<https://developers.weixin.qq.com/doc/service/guide/product/mp_editor_jsapi.html>），
供第三方插件调用。

**真机实测结论（2026-10-25，Arc 真实后台）**：这个对象**真实存在**在普通编辑器页上，
**不是认证插件专属**——不需要任何额外授权就能拿到。

#### 真实签名（极易搞错）

```js
// 单个对象参数
api.invoke({ apiName, apiParam, sucCb, errCb })
api.on({ eventName, callback })
```

`invoke` **只收一个对象**，不是位置参数。写成
`api.invoke('mp_editor_insert_html', { html })` 不会报错、也不会有任何效果——
这正是官方文档里示例代码被简化后最容易踩的坑。

#### 实测可用的接口

| 接口 | 返回 | 实测 |
| --- | --- | --- |
| `mp_editor_get_isready` | `{isNew, isReady, msg}` | `{isNew: true, isReady: true, msg: ""}` ✓ |
| `mp_editor_insert_html` | `{msg}` | 「文章内容设置成功」 ✓ 正文里文本 / SVG / 行内样式全部到位 |

`content.js` 的注释里还列了 `mp_editor_set_content` / `mp_editor_get_content`，
但**这两个没有实测过**，写在这里只是留个线索，不作为可用能力承诺。

#### 为什么优先用它

DOM 方案是**绕开编辑器内部实现的取巧做法**：找 `.rich_media_content .ProseMirror`
→ `execCommand('insertHTML')`。`.rich_media_content` / `.ProseMirror` 都是
**微信的内部类名**，微信一改结构就对不上。官方 jsApi 是给第三方插件的**正规入口**：

- **语义明确**——`insert_html` 就是「插入 HTML」，不需要猜编辑器内部是怎么组织的
- **不依赖内部类名**——微信改版 DOM 不影响它
- **就绪判断更准**——`mp_editor_get_isready` 报 `isReady:true` 的时机比正文区出现更准

#### 追加语义，不是覆盖

`mp_editor_insert_html` 是**追加**：已有正文时，新内容加在后面，不是替换整篇。
这和 DOM 方案刻意把选区折叠到末尾（追加语义）是**一致的**。

#### 实现在哪儿

`plugin/content/content.js` 里有四个**顶层**函数（不在 `boot()` 里——等待逻辑也要用）：

| 函数 | 作用 |
| --- | --- |
| `getEditorJsApi()` | 取 `window.__MP_Editor_JSAPI__`，取不到返回 `null` |
| `callEditorJsApi(apiName, apiParam, timeoutMs)` | Promise 化的 `invoke`，**带超时兜底**（接口不回执时不能挂死） |
| `isEditorReady()` | 问 `mp_editor_get_isready`；没有 jsApi 时退回「DOM 里有没有正文区」 |
| `injectViaJsApi(html)` | 调 `mp_editor_insert_html`；返回 `false` 表示不可用（现已改名为 `tryInjectViaJsApi`，返回 `'ok' / 'no-api' / 'fail'` 三态） |

`injectHTML(html)` 因此是 **async**：先试 `tryInjectViaJsApi`。含 SVG 交互的产物在拿到 `'no-api'`（页面还没挂上 `__MP_Editor_JSAPI__`）时会**轮询等它**（15s 预算）——真机的编辑器比 content script 晚几秒才挂 API，不等就是「导入后正文空空」。等到头或通道真的坏了才抛错，绝不走回退。

`waitForEditorThenMount()` 里还加了一条：DOM 看着没就绪但**官方 jsApi 说就绪**时，
以 jsApi 为准去 `boot()`。

---

### 四·二、DOM 方案（回退）

> 以下是**历史首选**、现在的**回退路径**。仅在拿不到 `window.__MP_Editor_JSAPI__`
> 时使用——非编辑器页、旧版后台、或微信把这个对象撤了。

#### 方法 1：`document.execCommand('insertHTML')`

```javascript
// 在页面上下文中执行
var pm = document.querySelector('.ProseMirror.ProseMirror-focused');
if (pm) {
  document.execCommand('insertHTML', false, '<p>Hello</p>');
  // 成功！内容已插入编辑器
}
```

**验证结果**：✅ 成功插入 `<p>Hello from MP Injector</p>`，底部字计数显示 "4"

#### 方法 2：直接操作 ProseMirror innerHTML

```javascript
var pm = document.querySelector('.ProseMirror.ProseMirror-focused');
pm.innerHTML = '<section>new content</section>';
// 会触发 ProseMirror 的内容变化事件
```

**注意**：ProseMirror 会在内部维护自己的状态模型，直接改 `innerHTML` 可能导致状态不一致。`execCommand` 更安全。

#### 为什么它脆弱

这条路径全程依赖**微信的内部实现**，每一个环节都可能悄悄失效：

| 脆弱点 | 后果 |
| --- | --- |
| 选择器 `.rich_media_content .ProseMirror` | 微信改类名 → 找不到正文区 → 注入静默失败 |
| `.ProseMirror` **标题区与正文区同名** | 早期版本命中的是标题区，**内容塞进标题栏、正文是空的** |
| `execCommand` 需要**编辑区内的选区** | 拿不到选区时写入的内容会被编辑器状态覆盖（实测：写入 1744 字节，读回只剩占位符） |
| `execCommand` 可能**静默失败**（返回 `false`） | 需要再兜一层「直接拼 DOM」 |

兜底链现在是：`execCommand('insertHTML')` → 返回 `false` 或没写入 → 拼 DOM
（丢 undo 栈，但内容确实进去了）。

另外还有一条**选区相关**的实测结论（属于 DOM 方案特有、jsApi 不涉及）：
`injectHTML()` 显式「聚焦 → 选区折叠到末尾 → 插入」，末尾是为了追加语义。

---

## 五、ProseMirror HTML 结构

### 空编辑器

```html
<div class="editor_content_placeholder edui-default ProseMirror-widget"
     contenteditable="false"
     style="position: absolute; pointer-events: none; user-select: none; ...">
  从这里开始写正文
</div>
<section>
  <span leaf=""><br class="ProseMirror-trailingBreak"></span>
</section>
```

### 插入内容后

```html
<div class="editor_content_placeholder ...">...</div>
<section>
  <span leaf=""><p>Hello from MP Injector</p></span>
</section>
```

**关键观察**：
- 实际内容包裹在 `<section><span leaf="">...</span></section>` 中
- `leaf=""` 是 WeChat 的专用属性
- ProseMirror 会在注入的 HTML 外层包裹 `<span leaf="">`
- `<br class="ProseMirror-trailingBreak">` 是自动追加的换行

---

## 六、工具栏按钮

| 按钮 | CSS 类/文本 | 功能 |
|---|---|---|
| 图片 | `图片` | 上传/插入图片 |
| 视频 | `视频` | 插入视频 |
| 音频 | `音频` | 插入音频 |
| 超链接 | `超链接` | 插入链接 |
| 小程序 | `小程序` | 插入小程序 |
| 模板 | `模板` | 选择模板 |
| 撤销 | `撤销` (toolbar icon) | undo |
| 重做 | `重做` (toolbar icon) | redo |
| 17px | `17px` | 字号选择 |
| 加粗 | `B` | bold |
| 斜体 | `I` | italic |
| 下划线 | `U` | underline |
| 删除线 | `S` | strikethrough |
| 文字颜色 | `A` 带下划线 | text color |
| 背景色 | `ab` | background color |
| 对齐 | `≡` variants | 左/中/右对齐 |
| 列表 | 编号/圆点 | ordered/unordered list |
| 引用 | `|A|` | blockquote |
| 分割线 | `—` | hr |
| 代码 | `</>` | code block |
| 表情 | `☺` | emoji |

---

## 七、图片上传按钮分析

**未调研。** 插件不走这个入口：图片上传直接用微信内部 `filetransfer` 接口
（token 取自 `window.wx.data.t`），因此「图片」按钮的完整 DOM 结构不影响本插件。
调研需要真实账号登录后点击按钮观察弹出面板。

---

## 八、与参考项目的差异

| 项目 | 编辑器 | 注入方法 |
|---|---|---|
| html2article-mpwx | UEditor (iframe) | contenteditable body innerHTML |
| obsidian-mp-publisher | Obsidian (Markdown) | Obsidian API |
| **本项目** | **ProseMirror** | **官方 JSAPI（`mp_editor_insert_html`），回退 `execCommand('insertHTML')`** |

**本项目注入方法更新**：
- 不再是 iframe + UEditor
- 改为 **官方编辑器 JSAPI 优先**（`window.__MP_Editor_JSAPI__`），DOM 方案退为回退
- 不需要 `world: 'MAIN'` 注入（除非需要上传图片获取 token）

---

## 九、更新后的注入策略

```javascript
// inject.js — 优先官方 JSAPI，DOM 方案作回退

// 注入 HTML 到微信编辑器
async function injectHTMLToWeChat(html) {
  // ① 官方 jsApi（首选）
  if (await injectViaJsApi(html)) return true;

  // ①b 页面还没挂上 JSAPI（编辑器仍在加载）→ 等它，别急着回退。
  //     含 SVG 交互的产物走回退会被 schema 整棵丢掉，只能等。
  if (await waitForEditorJsApi()) {
    if (await injectViaJsApi(html)) return true;
  }

  // ② 回退：DOM 方案（仅纯 HTML 产物可走）
  const pm = document.querySelector('.ProseMirror.ProseMirror-focused');
  if (!pm) return false;

  // 使用 execCommand 插入（ProseMirror 兼容）
  document.execCommand('insertHTML', false, html);

  // 触发 change 事件
  pm.dispatchEvent(new Event('input', { bubbles: true }));

  return true;
}

// 设置标题
function setTitle(title) {
  const titleEl = document.getElementById('title');
  if (titleEl) {
    titleEl.value = title;
    titleEl.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  return false;
}
```

**不需要 MAIN world**：
- `execCommand` 在 isolated content script world 中同样可用
- 注入普通 HTML 不需要访问 `window.wx.data`
- 只有当需要上传图片时才需要 MAIN world

**关于 jsApi 的可见性**：`window.__MP_Editor_JSAPI__` 由页面自己挂上，
`content.js` 直接从 `window` 上取它并调用 `invoke`。2026-10-25 真机实测确认：
在**普通编辑器页**（不是认证插件专属页面）上这个对象存在、两个接口都能调通。

> 这条实测改变了实现的优先级判断：既然官方接口在普通页面上就有，
> 就没必要把「找到 `.rich_media_content .ProseMirror`」当成注入成功的前提条件。
> 但它**不改变**回退链的存在价值——微信若哪天撤掉这个对象，DOM 方案还得留着。

---

## 九点五、真实后台实测补充（2026-10-20）

以下三条**只有连真实登录态的后台才会暴露**，假编辑器（本地 HTTPS 桩页）测不出来。
它们由 `tools/real-mp-verify.js` 首次跑通时发现，都已修复并有断言守着。

### 1. 正文区不是「第一个 `.ProseMirror`」

真实编辑器页里有**两个** `.ProseMirror`：

| 位置 | 祖先特征 | 用途 |
| --- | --- | --- |
| 第 0 个 | `.title-editor__input` | **标题区**（用户看到并编辑的标题） |
| 第 1 个 | `.rich_media_content` | **正文区**（真正要注入的地方） |

早期 `findEditor()` 用 `.ProseMirror.ProseMirror-focused || .ProseMirror`，
在真实页面上命中标题区——**内容被塞进标题栏，正文是空的**。
假编辑器只有一个 ProseMirror，所以 207 条断言全绿也没抓到。

修法：优先 `.rich_media_content .ProseMirror`，多实例时排除 `.title-editor__input`。

> 这是 **DOM 回退方案**特有的坑（§四·二）——它靠类名找正文区。
> 官方 jsApi 不需要定位正文区，所以主路径不受这个问题影响；
> 但 DOM 方案保留下来就还得继续修它。

### 2. `execCommand('insertHTML')` 必须建选区

> 这一条只适用于 **DOM 回退方案**（§四·二）。走官方 jsApi 时不涉及选区。

真实 ProseMirror 里只调 `focus()` 不够：拿不到编辑区内的选区时，
`execCommand('insertHTML')` 写进去的内容会被编辑器状态覆盖掉。

实测：不建选区 → 写入 1744 字节，读回只剩占位符；建了选区 → 内容持久。
`injectHTML()` 现在显式「聚焦 → 选区折叠到末尾 → 插入」，末尾是为了追加语义；
另外加了「`execCommand` 返回 false 或没写入就拼 DOM」的兜底。

### 3. `textarea#title` 是隐藏的

真实编辑器里 `textarea#title` 是 `visibility:hidden`、高度 0 的**数据层**；
用户看到并编辑的是 `.title-editor__input` 里的另一个 ProseMirror。

只写 textarea → 数据层有值、**界面上标题是空的**。
`setTitle()` 现在两处都写：先写可见的标题编辑器（选区 + `insertText`），
再写隐藏 textarea（微信保存时读它）。

### 4. 缩进版的函数抽取

通过 `_extracted.js` 抽出的函数 `convertStylesToInline`、`sanitizeSVG`、`classifyImages`
等 18 个是**顶格声明**的，而 UI 层的 `findEditor`、`injectHTML`、`setTitle` 在 IIFE 里
带缩进——`tests/extract.js` 只认顶格，所以 `tools/build-core-script.js` 的抽取器
**放宽到允许缩进**，以便真实后台验收跑的是同一份线上代码。

### 5. 微信编辑器的规范化行为（实测）

⚠️ **这张表的前提是「经官方 JSAPI 注入」**。走 `execCommand('insertHTML')`
回退路径时结果**完全不同**——整棵 SVG 子树会被丢弃（见下方 §5.1）。

| 插入的结构 | 结果（经官方 JSAPI） |
| --- | --- |
| `<section><svg>`（含 `animateTransform`） | **完整保留**，SMIL 动画在位 |
| `section + overflow-x:scroll + flex 轨道` | **完整保留**，`scrollWidth` = N×`clientWidth`，可横向滚动 |
| `<svg><foreignObject><p>文字</p></foreignObject></svg>` | **完整保留**，`foreignObject` 与内部 HTML 都在 |

**一条被纠正的误判**：早期一次探测看到「`foreignObject` 被拆掉、HTML 跑到 SVG 外面」，
据此写下了「`reveal`/`card-flip` 在真实后台不可用」的结论。复测后发现那是**假象**——
那次探测把内容写进了**标题区**（第 0 个 `.ProseMirror`，见上文第 1 条），
标题区确实会剥掉 SVG 只剩文字。写进**正文区**后，`foreignObject` 完整保留。

结论：`drag-carousel`、`reveal`、`card-flip` 的结构在真实编辑器里都保留。
「写错编辑器」这一个 bug 当时伪装成了「微信不支持」——这正是为什么需要真实后台验收。

> **2026-10-31 补充（真机层，比本节更深一层）**：本节证明的是「**注入后 DOM 里
> foreignObject 完整保留」——那是编辑器的事。到了**真机渲染**，带 viewBox 的 svg
> 里 foreignObject 的 HTML **子元素**（`<p>`/`<span leaf="">`）会被整个丢弃，
> 只剩 section 自身背景色（真机反馈「翻牌卡片没有字」「三条带子前面没有文字」）。
> 所以 viewBox 组件的文字现在一律走原生 SVG `<text>`，完整结论与三轮定位过程见
> [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.6。无 viewBox 的 reveal 家族不受影响。

### 5.1 ⚠️ 注入路径决定 SVG 的生死（2026-10-28 实测，本项目最贵的一条）

**同一份产物，两条注入路径，结果天壤之别。**

用户从真实编辑器抓取的「插入后」DOM：

| 元素 | 注入前 | 插入后 |
| --- | --- | --- |
| `<svg>` | 5 | **0** |
| `<foreignObject>` | 17 | **0** |
| `<animate>` | 19 | **0** |
| `<section>` | 30 | **1** |
| `overflow-x` / `inline-block` / `scroll-snap` | 有 | **全部丢失** |
| `<img>` | 13 | 13 ✓ |

插入后的结构只剩一个形状：

```
<section>
  <span leaf="">
    <img> <img> <img> …      ← 所有图都是 span leaf 的直接子节点
    文字（裸文本节点）
  </span>
</section>
```

隔离实验：同一份产物用浏览器 `innerHTML` 直插 → 5 svg / 17 foreignObject / 33 leaf
**全部完好**；进微信编辑器才被清空。→ 破坏在微信的 schema 解析里，不在产物里。

**因果链**：

```
① content script 在【隔离世界】→ 读不到主世界的 window.__MP_Editor_JSAPI__
② injectViaJsApi() 永远 false → 静默回退（无任何告警）
③ execCommand('insertHTML') → ProseMirror 的 schema 解析 → schema 不认 <svg>
   → 整棵 SVG 子树被丢弃
```

而官方 JSAPI（`mp_editor_insert_html`）走微信自己的插入逻辑，SVG 完整保留
（就是上面那张表）。

**两个坑叠在一起，症状看起来像一个**：

| 坑 | 单独的症状 |
| --- | --- |
| 隔离世界读不到 JSAPI | 静默回退，没有任何提示 |
| 回退路径的 schema 丢 SVG | 文字摊平、图竖排、交互失效 |

**本地测不出来**：本地用真浏览器的完整 schema（不丢 svg），只有
「微信编辑器 + `execCommand`」这个组合才会丢。

> **本仓库曾两次把结论固化错**，两次都是因为「真机看起来不对」被直接写成
> 「平台不支持某能力」：
> 第一次写成「微信会展平 foreignObject」——错，展平的是**标题区**。
> 第二次写成「微信 schema 会销毁 SVG」——错，销毁的是**我们的回退路径**。
>
> **教训**：真机异常先问「是我们的代码做了什么」，再问「平台不支持什么」。
>
> 详见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.4。

---

## 九点六、面板的形态演进：从浮层到工具条按钮（2026-10-22）

面板经历了三版形态，每一版都是因为「用户说这样不对」而改的：

| 版本 | 形态 | 问题 |
| --- | --- | --- |
| v1 | `position: fixed` 右上角浮层 | 遮挡编辑器版面、滚动时脱节、要拖动记住位置 |
| v2 | 内嵌在正文区，**一张大卡片** | 仍是「正文里的一张卡片」，与正文内容混在一起 |
| **v3（当前）** | **工具条里的一个按钮**，点开是下方浮层 | — |

### v3 的形态

```
┌─ 编辑区 ────────────────────────────────────────────┐
│  图片  视频  音频  视频号  账号名片  超链接  [✦ 排版注入] │  ← 按钮在工具条上
│  ┌─ 排版注入（点开后的浮层）────────────┐             │
│  │ 标题 / HTML 内容 / 图片列表 / 合规检查 │             │
│  └──────────────────────────────────────┘             │
│  正文区（ProseMirror）                                  │
└─────────────────────────────────────────────────────────┘
```

实测数据：

| 项 | 结果 |
| --- | --- |
| 挂载方式 | `data-mpi-mount="toolbar"`，**追加到工具条末尾**（`appendChild`） |
| 工具条候选 | `.editor-toolbarbox-placeholder` → `.edui-toolbarbox` → `.toolbar` |
| root 定位 | `position: relative` + `display: inline-block`（只占自身宽度，不撑开工具条） |
| 工具条按钮 | 高 28px、白底浅边圆角 4px，图标 + 「排版注入」文字 |
| 展开面板 | `position: absolute; top: calc(100% + 6px); right: 0`（**右对齐**，落在按钮正下方） |
| 面板宽度 | 固定 360px，`max-width: calc(100vw - 24px)` 兜底窄屏 |
| 默认状态 | 展开（自动调起） |

**为什么右对齐**：按钮在工具条靠右，浮层若左对齐会横跨工具条、盖住「图片/视频」。

### 三个按钮的职责

| 元素 | 位置 | 作用 |
| --- | --- | --- |
| `#mpi-toggle-btn` | **工具条上**（常驻） | 展开/收起面板浮层 |
| `#mpi-collapse-btn`（×） | 面板标题栏 | 关闭面板浮层（等价于收起） |
| `#mpi-settings-btn`（齿轮） | 面板标题栏 | 展开面板内的**内联设置区**（不弹扩展弹窗） |

### 浮层时代移除的东西

| 移除项 | 原因 |
| --- | --- |
| `position: fixed` + `top/right` | 位置由工具条与按钮决定 |
| 拖动（mousedown/mousemove 改坐标） | 位置不再自由浮动，拖动无意义 |
| 位置持久化 `mp_injector_pos` | 同上 |
| 扩展弹窗（`chrome.action.openPopup`） | 设置改为面板内**内联展开区** |
| 「折叠内容区」语义 | 折叠与关闭是同一件事，只保留「关掉浮层」 |

### 「一键打开编辑器」的三个实测约束

用户要求「不用手动打开编辑器，点一下就注入」。这条链路上有三处实测约束：

| 约束 | 实测 | 实现 |
| --- | --- | --- |
| **编辑器 URL 必须带 token** | 不带 token → 页面跳「请重新登录」，body 是那四个字、`ProseMirror` 数量为 **0** | service worker 从任意已打开的 mp 页面 URL 取 `token=`，拼进编辑器 URL |
| **后台主页不是编辑器** | 给主页发 `injectNow` → 主页的 content script 不挂面板（编辑器守卫）→ 消息被当旧版回执 → 按钮旁的状态位报「导入成功」但正文一个字没进去 | 只认 `/cgi-bin/appmsg` + `t=media/appmsg_edit` 的页 |
| **编辑器 DOM 是异步渲染的** | 正文区在 load 事件前约 **7.7s** 才出现（content script 要等它出现才注册消息监听） | 「标签页存在」≠「能接收消息」→ 每 700ms 轮询重试，最多 30 秒 |

第三条最容易被忽略：**编辑器标签页已经打开**并不代表能发消息。早期实现只发一次，
打空了就退回排队——而编辑器页正在运行、content script 不会重启，storage 里的
产物永远没人捡（实测正文区一直是占位符长度 78）。轮询重试才补上这一段。

**真实 Arc 里的旧代码表现**（2026-10-24 实测，作为回归依据）：

开着草稿箱（`appmsg?action=list_card`）时点文章页的「导入」，按钮旁的状态位**一直**停在
「正在查找已打开的公众号编辑器…」。原因是旧 `pickEditorTab` 把草稿箱当成了
编辑器，给它发 `injectNow`——草稿箱上 content script 不挂面板，消息永远等不到
回应，`sendMessage` 就一直挂着。新代码在同样的场景下会正确地排队并自己开编辑器。

### 样式注入必须在挂载之前

面板是 `position: absolute`，它的包含块是 `#mp-injector-root`（root 上有
`position: relative`）。所以**样式注入的时机**会直接决定挂载对不对：

- **先挂载、后注入样式**（早期版本）：挂载那一刻 root 还没有 `position: relative`
  —— 面板就退化成 `position: static`，于是**参与正常布局**。
  实测 root 被面板撑到 **385×159px**，容器高度也跟着变。
- **先注入样式、后挂载**（现在）：root 的定位上下文在挂载前就位，面板正确地
  浮在按钮下方，root 保持 80×36。

这个坑很隐蔽：挂载本身「看起来成功了」，只是尺寸不对。而尺寸不对又会让
「这一组装不装得下按钮」的判断失真，于是插件误以为放不下、回退到次选位置——
最后表现成「按钮没挂到想要的那组」，但根因其实是样式顺序。

注意样式仍然在 `boot()` **内部**注入——非编辑器页（后台主页、已发布文章页）
不该带任何样式（`tests/t_boot.js` 的 J 组守着这条）。

### 官方按钮的实测规格（「导入文档」）

我们入口按钮要跟微信官方的「导入文档」同一套视觉，所以得先量它。
2026-10-24 在真实后台量的是 `#js_import_file`（`.media_extra_item.import_file`）：

```html
<li id="js_import_file" title="文档导入" class="media_extra_item import_file">
  导入
  <a href="javascript:;" aria-label="文档导入"
     class="weui-desktop-tooltip weui-desktop-tooltip__up-center">文档导入</a>
</li>
```

| 属性 | 实测值 |
| --- | --- |
| 尺寸 | 56 × 36 |
| `display` | `inline-block` |
| `background` | `rgba(0, 0, 0, 0.03)` + 24×24 SVG 图标（居中，`#4a4a51` 描边） |
| `border` | 无（`0px none`） |
| `border-radius` | `0px` |
| `color` | `rgb(53, 53, 53)` |
| `font-size` | `0px`（纯图标，文字是 tooltip） |
| `position` | `relative` |

那个 `<a class="weui-desktop-tooltip">` 是 tooltip 气泡本体（`position:absolute`，
深灰底白字），不是按钮的一部分。

**tooltip 的实测规格**（2026-10-25，在真实后台用 hover 模拟量到）：

| 属性 | 实测值 |
| --- | --- |
| `position` / `top` / `left` | `absolute` / `36px` / `28px` |
| `transform` | `translateX(-32px)`（把气泡**居中**在 56px 宽的按钮上） |
| `margin` | `10px 0 0`（与按钮留 10px） |
| `min-width` / `height` | `48px` / `24px` |
| `padding` | `0 8px` |
| `background` / `color` | `rgb(85, 85, 86)` / `rgb(255, 255, 255)` |
| `font-size` / `line-height` | `12px` / `24px` |
| `border-radius` / `z-index` | `2px` / `50000` |
| 箭头（`::before`） | 0×0 方块 + `border: 5px solid transparent`，`border-bottom-color` 染色；`top:-10px`、`left:32px` |
| 官方按钮 hover 底色 | `rgba(0, 0, 0, 0.07)`（不是 0.03，也不是 0.06） |

**我们照抄了这些**（`content.js` 的 `.mpi-toolbar-btn`）：56×36、`inline-block`、
无边框、圆角 0、`rgba(0,0,0,0.03)` 底色、hover `rgba(0,0,0,0.07)`、
`rgb(53,53,53)` 字色、`font-size:0`、24×24 背景图图标（`fill` 固定 `#4a4a51`，
居中 `no-repeat 50% 50%`）、以及官方那套 tooltip（深灰底 `rgb(85,85,86)`、
白字、12px、24px 高、圆角 2px、`top:36px`、`z-index:50000`、hover 才出现）。

**一处刻意不同**：图形用我们自己的**星芒**，官方那枚是「文档 + 导入箭头」。
但尺寸、画法（`background-image` data URI 而非 `<svg>` 元素）、灰度
（`#4a4a51`）完全一致 —— 这样两块方块并排时形状和灰度是同一族，hover 反馈、
tooltip 行为也一致。

早期版本刻意跟官方反着来（**透明底** + 文字外露 + 18px 描边图标），理由是
「官方整块灰底裹文字会显灰」。这个结论是错的：官方用 `font-size:0` 把文字
藏进 tooltip，整块灰底托的是一个孤零零的图标，并不显灰；而我们文字外露，
照样把整块灰底变成「灰底 + 灰字」的一坨。**按官方规格复刻后两边才终于对齐**
（真实后台实测：我们的按钮 56×36、`rgba(0,0,0,0.03)`、`rgb(53,53,53)`、
`font-size:0`，与 `#js_import_file` 完全一致）。

### 工具条定位的三层策略

真实后台的工具条类名已于 2026-10-23 **在真实编辑器页实测确认**，2026-10-24 又发现了
**更关键的问题**：文档里记的那个类名在新版后台里已经**不承载按钮了**。

#### 真实结构（2026-10-24，Arc 实测抓 DOM 快照）

```
.media_header_wrap.js_header_wrap        ← 工具条容器（1082×45，display:flex）
├── .media_header_placeholder            ← 左侧空占位
├── .media_list_box                      ← display:block，position:relative，overflow:visible
│   └── .media_list_box_inner
│       ├── ul.tpl_list                  ← 3 个 li：图片 / 视频 / 音频
│       ├── ul.tpl_list                  ← 9 个 li：视频号 / 账号名片 / … / 投票
│       └── .media_list_box_mask
└── .media_header_account.js_header_account
    ├── ul.media_extra_list
    ├── ul.tpl_list                      ← 1 个 li
    └── .weui-desktop-layout__extra
```

#### 三个坑（都是实测踩出来的）

| 坑 | 现象 | 修法 |
| --- | --- | --- |
| **旧类名是空占位** | `.editor-toolbarbox-placeholder` 在新版里是个 `position:fixed` 的**空 div**，把按钮 append 进去 → 按钮落到整行最左（实测 left=2），面板跟着跑到屏幕外（实测 left=-270） | 把它排到候选**最后** |
| **同名列表有三个** | `ul.tpl_list` 有 3 个（3 / 9 / 1 项），`querySelector` 只会取到第一个 | 取 **li 最多**的那个（第 2 个，9 项） |
| **包含块不是视口** | 面板 `position:absolute; right:0` 的包含块是 `.media_list_box`（position:relative），**不是视口**。窗口调窄时工具条比视口还宽 → 面板右半截出屏。`max-width: calc(100vw - 24px)` 只管**宽度**，管不住**位置** | JS 钳制：`clampPanelToViewport()` 量出超出量写进 `--mpi-shift-x`，由 `transform: translateX()` 吃掉 |

#### 现在的候选顺序

| 优先级 | 判据 | 命中时 |
| --- | --- | --- |
| ① | `.media_extra_inner`（「导入文档」那组，官方 li 的父容器） | `data-mpi-mount="extra"` |
| ② | `ul.tpl_list` 中 **li 最多**的那个 | `data-mpi-mount="toolbar"` |
| ③ | `.media_list_box_inner ul` / `.media_list_box ul` | 同上 |
| ④ | `.edui-toolbarbox` / `.toolbar`（其它版本类名） | 同上 |
| ⑤ | 结构兜底：不含编辑区、含 ≥3 个 `button`、高度 < 120px 的容器 | 同上 |
| ⑥ | `.editor-toolbarbox-placeholder`（旧版空占位，**排最后**） | 同上 |
| ⑦ | 都没有 | 退回正文区之前（`data-mpi-mount="inline"`）或页面开头（`"fallback"`） |

**① 为什么是「导入文档」那组**（2026-10-24 实测后调整）：

- 语义对——「导入文档」和「排版注入」是同一类动作（把外部内容拿进来）。
- 视觉对——`.media_extra_list` / `.media_extra_inner` 都是**透明**的，
  而 `ul.tpl_list` 自带 `rgba(0,0,0,0.03)` 底色。按钮也有同色底时，
  挂在 `ul.tpl_list` 上是**两层灰**（合成 rgb(240)），挂在透明组上只有一层
  （rgb(247)）——和官方完全一致。

**① 的两个坑**：

- **不能挂到 `ul.media_extra_list`**（要挂到里面的 `.media_extra_inner`）：
  ul 是 inline-block，第一个子节点是 block 的 inner，root 排在它后面就
  **换行掉到第二行**（实测 t 从 9 变 45，ul 高度 36→72，会把下面的内容挤开）。
- **间距按微信的「图标 → 图标」节奏走**（2026-10-25 两次校准）：
  用户看到的是**图标**之间的距离，不是方块边缘的距离——官方那个 `li` 的
  24px 图标居中在 56px 方块里，两侧各留 16px。

  微信自己的实测值：

  | 关系 | 图标间距 |
  | --- | --- |
  | 「⋯」图标 → 「导入文档」图标 | **38px** |
  | 「超链接」图标 → 「小程序」图标 | 24px |
  | 各项 `li` 的 `padding` | 12px / 12px |

  我们要对齐的是**紧邻的官方按钮**那一条（38px）：官方图标右边缘 =
  `li.left + 40`，我们要图标左边缘 = 官方图标右边缘 + 38 = `li.left + 78`；
  而我们的图标左边缘 = `btn.left + 16` → `btn.left = li.left + 62` →
  **margin = 62 − 56 = 6px**。

  两次走错的记录：
  - 12px（按方块边缘）→ 图标间距 44px，两个**同色**灰底方块看着连成一块
    （用户反馈「合并到一个组了，中间没有间隔」）
  - 25px（误按「组间距」抄）→ 图标间距 57px，明显比微信自己的节奏松
    （用户反馈「间距更大了，应该是想左边超链接、小程序那里一样的」）

  **顺带修掉的一个隐蔽问题**：`.media_extra_inner` 里官方那个 `li` 后面带一个
  **空白文本节点**（HTML 缩进产生的换行+空格）。用 `appendChild` 挂载时
  root 落在空白节点**之后**，间距就多出约 4px 的空白字符宽度（实测图标间距
  42.19px，而不是整数）。改用 `insertBefore(root, 官方 li 的 nextSibling)`
  把 root 插到空白节点**之前**，空白节点跑到 root 后面，间距就只剩我们显式
  给的 margin，精确可控。
- **宽度余量很紧**：`.media_extra_inner` 的宽度是内容撑出来的
  （shrink-to-fit），真实后台实测 126px。间距是**算出来的**：
  量「官方按钮右边缘 → 右边最近的那个组」之间的可用空间（扣掉我们自己
  按钮的 56px + 2px 空白字符），在 6px / 2px / 0px 里取装得下的那个。
  微信只要给官方按钮多加点内边距，我们就可能被挤到第二行且无任何告警。
  插件因此在挂载前先探宽度，**装不下就退到候选②**。
- **root 的字号必须是 0**（2026-10-25 实测踩到）：`.media_extra_inner` 是块
  容器，它那一行的行盒里有一个 strut（由它自己的继承字号撑出来）。
  root 是 `inline-block` 时，它自己的 `font-size:13px; line-height:1.5`
  会把 strut 撑高 5.5px —— 实测那一组的高度从 36px 变成 **41.5px**，
  比官方那个 36px 的 `li` 高一截，两块按钮看着没对齐。
  修法：root 归 0；面板是 `position:absolute`，**不继承** root 的字号，
  所以基准 13px 显式写在 `.mpi-panel` 上。
  （root 若用 `inline-flex` 也没有 strut，但 flex item 会被 blockify，
  按钮的 computed `display` 变成 `block`，跟官方那个 `li` 的
  `inline-block` 对不上 —— 两个条件要同时成立，只能用
  `inline-block` + 字号归 0。）

猜错的后果可控：最差是按钮挂在别处，**不会让插件失效**。
`data-mpi-mount` 属性会记录实际走了哪条路，排查时先看它。

> **实测记录**（2026-10-23 / 2026-10-24，Arc 真实后台）：
> 修之前 `btn.parentElement` 是空占位 div、`panel.left = -270`；
> 修之后 `btn.parentElement` 是第 2 个 `ul.tpl_list`、按钮与原生按钮同行、
> 面板右对齐按钮右边缘且不越出视口。
> 窄视口钳制实测：900 / 700 / 500 三档下面板右边缘都精确落在 `vw - 12`，
> 拉宽回 1280 后 `--mpi-shift-x` 自动归零。
> ②③ 两层兜底**未在真实环境触发过**（它们只在微信改版换掉类名时才生效）。

### 类名歧义（两处同类问题）

| 类名 | 歧义 | 判据 |
| --- | --- | --- |
| `.appmsg_edit_item` | **标题区与正文区都用**，标题区在前面 | 正文区那张内部含 `.rich_media_content` / `.toolbar` |
| `.ProseMirror` | **标题区与正文区都是** | 正文区那个祖先是 `.rich_media_content` |

> 这是同一类问题的两个实例：**微信编辑器里多个区块共用同一套类名，
> 靠类名定位必须加上下文判据**。

### 只在编辑器页注入（编辑器守卫）

`content_scripts` 匹配整个 `https://mp.weixin.qq.com/*`，所以后台主页、草稿箱、
素材库、设置页、数据分析页，甚至**已发布文章页**都会加载 content script。
面板只对编辑器有意义，别处挂上去就是把插件塞进一个跟排版无关的页面。

#### 判据：可见的可编辑正文区

`plugin/content/content.js` 的 `findEditableBody()` 依次找：

1. `.rich_media_content .ProseMirror`（可见）
2. `.rich_media_content [contenteditable="true"]`（可见）
3. 可见的 `.ProseMirror`，排除 `.title-editor__input` / `.title-editor-overlay` 里的
4. 可见的 `[contenteditable="true"]`，排除标题区

#### 实测数据（2026-10-23 采集 / 2026-10-24 在真实后台复验）

| 页面 | `.rich_media_content` | `.ProseMirror` | 可见 `contenteditable` | 面板 | `data-mpi-state` |
| --- | --- | --- | --- | --- | --- |
| 编辑器（新建文章） | 有 | 2（标题 + 正文） | 2 | **挂进工具条** | `mounted` |
| 后台主页 | 无 | 0 | 0 | 无 | `waiting` |
| 草稿箱 | 无 | 0 | 0 | 无 | `waiting` |
| 原创 / 内容分析 / 账号设置 | 无 | 0 | 0 | 无 | `waiting` |
| **已发布文章页 `/s/xxx`** | **有** | 0 | 0 | **无** | `waiting` |

**已发布文章页是最容易踩的坑**：它的正文容器**也叫 `.rich_media_content`**，
只看类名会被误判成编辑器。它的 `contenteditable="true"` 只出现在 CSS 选择器
字符串里（`*:not([contenteditable="true"])` 规则），**没有任何真实可编辑元素**——
所以「可见的可编辑元素」才是干净的判据。

**真实后台复验**（2026-10-24，Arc + 新代码，脚本 `tools/real-mp-guard-check.js`）：

| 页面 | `extInjected` | `mounted` | `mount` | 面板 | 样式注入 |
| --- | --- | --- | --- | --- | --- |
| 编辑器 | true | **true** | `toolbar` | 有 | 1 个 scoped style |
| 后台主页 | true | false | — | 无 | 无 |
| 已发布文章页 | true | false | — | 无 | 无 |

编辑器页的按钮形态（真实后台实测）：按钮在 `.editor-toolbarbox-placeholder` 内，
88×28，工具条高 45px，与微信原生按钮同行；点开后面板 360px、`position:absolute`、
落在按钮正下方；`#mp-injector-root` 的 `position` 是 `relative`（不是 fixed 浮层）。

#### 可见性的判定要看祖先链

`display:none` 的容器里的模板实例不算编辑器。`_isVisible()` 遍历**祖先链**检查
`display` / `visibility`：只查元素自身会漏（jsdom 也不会把父级的 `display`
折叠进子级的 computed style）。

#### 不一次性判定：等编辑器出现再挂载

微信后台是 **SPA**，站内点击进入编辑器不触发页面重载，content script 不会重跑；
而编辑器 DOM 是异步渲染的——同源 iframe 实测正文区在 load 事件**前**约 7.7s 才出现
（load 约 9.4s）。所以在 `document_idle` 那一刻判定「不是编辑器」就永久放弃，
扩展在编辑器页会彻底失效。

`content.js` 因此改成「等编辑器出现就挂载」：`waitForEditorThenMount()` 以 250ms
间隔轮询，最长 30s；期间消息链路照常注册，产物与消息进同一条 FIFO 队列，
编辑器就绪后按序补处理。

> 队列把产物（`storage`）与消息（`runtime.onMessage`）合并成一条是有原因的：
> 两条路都会写 `htmlInput.value` 与正文区，各跑各的会互相覆盖——后一条的
> `processHtmlInput()` 会把前一条的 `processedHtml` 清掉。

> **超时（30s）后的行为**：产物**保留在 storage** 里（不清队列里的产物），
> 编辑器真正出现时补捡；只有消息类条目回 `{success:false, error:'编辑器未就绪'}`，
> 否则 popup / service worker 会一直悬着。

#### 挂载状态

`#mp-injector-root` 上的 `data-mpi-state` 记录状态机：

| 值 | 含义 |
| --- | --- |
| `waiting` | 不是编辑器，或编辑器还没渲染出来。root 是**空壳**（无面板 HTML、无样式） |
| `mounted` | 已挂进工具条，`data-mpi-mounted="true"` |
| `timeout` | 30s 内编辑器没出现，面板保持未挂载 |

---

## 十、待继续调研（均需真实微信账号，不在本插件范围内）

以下 5 项在 ego lite 浏览器调研时未完成。分类如下：

| # | 事项 | 状态 | 是否影响本插件 |
|---|---|---|---|
| 1 | 图片上传按钮的完整 DOM 结构 | 待调研 | 否——上传走内部 `filetransfer` 接口，不经「图片」按钮 |
| 2 | 图片上传的 XHR 请求参数 | 待调研（需 MAIN world 观察 Network） | 否——参数已在 `service-worker.js` 中按实测值固定 |
| 3 | 草稿保存 API | 待调研 | 否——插件不调用任何保存 API；「一键发布」入口只是**按可见文案点一下**底部那个「保存为草稿」按钮（pageAction），不走内部接口。点不到就只提示，不影响正文注入 |
| 4 | 发布按钮的处理流程 | 待调研 | 否——同上，发布完全交给用户（插件的按钮定位规则显式排除「发表 / 群发 / 预览 / 发布」） |
| 5 | 历史版本功能 | 待调研 | 否——插件不涉及 |

**结论**：本插件的边界是「HTML → 微信编辑器正文 + 图片上传」。
预览、发布、群发、历史版本属于微信编辑器自身的 pageAction，插件刻意不接管。
（唯一的例外是 2026-11-14 新增的「自动存草稿」：按用户请求，在正文注入成功后
替用户点一次「保存为草稿」。它是尽力而为，且只点保存类按钮。）
