# 微信公众号排版边界规范

> 本文是这个项目**唯一**的边界说明。回答「这段 SVG/HTML 为什么在微信里不工作」时，先查这里。
> 规则的机器可读真相源是 [`shared/wechat-limits.json`](../shared/wechat-limits.json)（生成器、注入器、测试三方共享，
> 三方一致性由 `tests/t_limits_sync.js` 守着），
> 本文解释每条规则的**成因**与**后果**，`why` 字段只给结论。
> 组件层面「这条约束落到哪一行代码」见 [`COMPONENT_SPEC.md`](COMPONENT_SPEC.md)；
> Agent 侧的速查版见 [`skill/mp-wechat-layout/references/wechat-svg-whitelist.md`](../skill/mp-wechat-layout/references/wechat-svg-whitelist.md)（不引入新规则）。

---

## 一、绝对禁令（微信直接过滤，无警告）

| 禁令 | 成因 | 连带后果 |
| --- | --- | --- |
| `<script>` | 图文正文禁 JS，直接过滤 | 一切交互只能靠 SMIL 声明式动画 |
| `<style>` 块 / 外部 CSS | 微信剥离 `<style>` 与 link | 所有样式必须内联（本插件 `convertStylesToInline` 负责） |
| `<embed>` | 2021.6 起彻底禁用 | 无替代 |
| `<defs>` | 承载的渐变/裁剪/滤镜/`use`/`mpath` 都依赖 `url(#id)`，而 id 被禁 | **渐变、裁剪路径、滤镜、`<use>`、`mpath` 一律不可用** |
| `id` 属性 | 依赖 `url(#id)` 的引用全部失效 | 同上；也是 `t_genspec.js` 固化的净化项 |
| `class` 属性 | 无对应样式生效 | 选择器样式必须在生成期内联 |
| `href` / `xlink:href` | 引用被过滤（本项目插件 `SVG_BANNED_ATTRS` 直接剥掉它，`content.js:696`）；**但发布路径不滤**——a4 76 + a6 218 共 294/294 个 `<image href>` 在已发布文章里正常渲染（mmecoa 图源，2026-11 横评核实） | **SVG `<image>` 不可用**（指编辑器注入路径）——图片走 `foreignObject` + HTML `section` 的 `background-image`（`<img>` 会被图片组件双重缩放，见 3.4c 下的图片节），或根 `<svg>` 元素扛 `background-image`（image-card 双 carrier，见 §3.9①）；双管线差异、294/294 反证与三处局限见 **§3.8** |
| `xmlns:` / `xlink:` 前缀属性 | 被整体剥除 | xlink 命名空间不可用 |
| `on*` 事件属性 | 等同于内联 JS | 交互一律用 `begin="click"` 等 SMIL 事件 |

**最容易被忽略的一条**：因为 `defs` + `id` + `href` 三者同时被禁，
**渐变/裁剪/滤镜/symbol 复用全部不可用**。想做渐变只能用多个 `<rect>` 叠色模拟，
想做图标复用只能把图标路径复制 N 份。这是微信 SVG 与普通 SVG 最大的能力落差。

---

## 二、SMIL 动画白名单

`<animate>` 可动画属性：`x` `y` `width` `height` `opacity` `d` `points`
`stroke-width` `stroke-linecap` `stroke-dashoffset` `fill`

`<set>` 可动画属性：`visibility`

`<animateTransform>`：`attributeName` 恒为 `transform`，可动画的变换种类由
**`type`** 决定，取值为 `translate` / `scale` / `rotate` / `skewX` / `skewY`。

`<animateMotion>`：不用 `attributeName`，运动轨迹写在 **`path`** 上。

> 调研文档 §三 那张表的列名叫「可用 attributeName」，这是**文档表述不精确**。
> 按 SVG 真实语义，animateTransform 的可动画维度在 `type`，animateMotion 在 `path`。
> 早期版本照抄列名把 `translate/scale/rotate` 当成 attributeName 白名单，
> 导致每一行合法轮播代码都被判违规——已由 `shared/wechat-limits.json` 的
> `smilTransformTypes` / `smilMotionAttrs` 修正，并有测试守着。

### 事件与状态控制

| 机制 | 取值 | 说明 |
| --- | --- | --- |
| `begin` | `click` `dblclick` `mousedown` `touchstart` | 另支持 `+Ns` 延迟后缀，如 `click+0.8s` |
| `fill` | `freeze` | 动画结束保持终态（展开后不收回） |
| `restart` | `never` / `always` | `never` 一次性揭示；`always` 每次点击重跑（电子木鱼） |
| `calcMode` | `discrete` / `spline` | discrete 精确跳帧（轮播）；spline 需配 `keySplines` 贝塞尔缓动 |

**`width`/`height` + `repeatCount="indefinite"` 在 2022.3 后循环会失效**
（保存时被改成 `undefined`）。有限次数循环不受影响。
→ 高度展开一律用有限次数 + `fill="freeze"`，不要用 indefinite。

### keyTimes 段数（本项目最易做错的一处）

SMIL 规定 `values.length === keyTimes.length`，且 `discrete` 模式下值 `j`
作用于 `[keyTimes[j], keyTimes[j+1])`。因此：

- **N 帧轮播 → keyTimes 必须 N 段**（`0; 1/N; …; (N-1)/N`），不是 N+1 段
- 多出来那一段落在 `t=1` 处，没有区间可占，会让圆点与当前帧错位
- 帧动画与指示器圆点**必须共享同一个 `dur`**，否则圆点跟帧对不上

`primitives.indicatorDots` 已按此实现：不传 keyTimes 就按 count 现算，
传了但段数不符直接抛错，不静默产出坏动画。`primitives.fmtSec` 负责把
`3*1.2` 这类算术的浮点尾差（`3.5999999999999996`）收敛成 `3.6s`。

### `begin="click"` 只对**祖先链**上的元素生效（2026-10 实测确立）

点击目标时，事件沿**祖先链**上溯，命中的动画是**祖先**的；
**兄弟**元素的 `<animate>` 不会被触发。

实测：热区 `rect` 与目标 `rect` 是兄弟时，点热区**不启动**目标 rect 的动画。

这条规则决定了组件的结构布局——**热区、目标内容、`<animate>` 必须同处一个 `<g>`**，
`<animate>` 是这个 `<g>` 的子元素，点击热区（g 的子节点）时才命中它。

> 另一条相关规则：`<animate>` 写在元素内部时，作用于**它的父元素**。
> 所以「让目标元素自己当热区」也可行（animate 在它内部 = 作用于它）。

### `calcMode="spline"` 缺 `keySplines` 会让整条动画**整条丢弃**（2026-10 实测）

两者行为**不一致**，这是它隐蔽的原因：

| 元素 | 缺 `keySplines` 时 |
| --- | --- |
| `<animate>`（opacity 等） | 仍能跑（只是退化成线性） |
| `<animateTransform>`（scale 等） | **完全不触发**——整条声明被浏览器丢弃 |

不报错、不降级、就是不动。本项目 `primitives.smilAnimateTransform` 曾漏透传
`keySplines`，于是所有 spline 的 transform 动画静默失效。

**防线**：`smilAnimate` 与 `smilAnimateTransform` 现在都有同一条校验——
声明 `calcMode="spline"` 却没给 `keySplines` 时**直接抛错**，不再让问题静默溜过去。

### 动画属性要挂在**元素真的有的属性**上

`<g>` 没有 `height` 属性。给 `<g>` 加 `attributeName="height"` 时 SMIL 静默无效。
需要「纵向收起」时走 `transform: scale(1,1)→scale(1,0)`：
`<g>` 有 `transform` 属性，且 `<g>` 是热区的祖先，动画归属与事件归属同时成立。


---

## 三、样式边界

### 3.1 被微信忽略/抹去的 CSS

| 写法 | 后果 | 替代 |
| --- | --- | --- |
| `width="100%"` | 被忽略，按 viewBox 1:1 渲染 | 写死像素宽 |
| `max-width` | 被忽略 | 写死像素宽 |
| `margin-left:-100%` | 被抹去 | 用 `transform: translate` 或重算布局 |
| `position` 无 flex 祖先 | `position`/`z-index` 不生效 | 祖先加 `display:flex` |
| `background:url()` 带引号 | 地址被丢弃 | `url(a.png)`，单双引号都不能加 |
| `<foreignObject style="background-color:…">` | **底色被丢弃**（见 3.6） | 底色写进 `foreignObject` **内部**的 HTML |
| `<foreignObject>` 里放需要被遮挡的内容 | **SVG 图层遮不住，`<g>` 动画也管不到**（见 3.5） | 内容用 HTML 写在 SVG **外面**，SVG 只当遮盖层 |

> **`width="100%"` 这行的边界（2026-11-01 回写，见 §3.9③）**：它只对
> **`<svg>` 元素自身的 `width` 属性**成立——微信忽略百分比、按 viewBox 尺寸渲染，
> 所以 svg 的 width 写死 677（§3.4d 推论 2）。**不要外推到 `foreignObject`**：
> fo 的 `width`/`height="100%"` 在发布路径实证有效（a1 的 271 个「空壳 fo 装 svg」
> 图框全在用，432px Chrome 实测渲染正常），本项目 reveal 家族的 foreignObject
> 也一直这么写（§3.4d 推论 1）。

### 3.1b 微信**明确不支持**的能力（2026-10 真机实测，最容易踩的一类）

这一组不是「忽略」，而是**直接丢弃**——用了就等于没写。清单来自官方排版 skill
`gzh-design` 的确定性校验器（`scripts/validate_gzh_html.py`，ERROR 级规则），
本仓库逐条用真机验证过。

| 能力 | 后果 | 替代 |
| --- | --- | --- |
| **`float`** | 被丢弃 → 帧退化成块级堆叠 → **横向滑动失效、图片竖排** | `display:inline-block` + `vertical-align:top` |
| `position:fixed/absolute/sticky` | 被丢弃 → 错层覆盖失效 | 靠 `margin-top` 负边距或 SVG 图层 |
| `<div>` | 被改写（变成别的标签） | 只用 `<section>` |
| `display:grid` | 被丢弃 | `display:flex` |
| `@media` / `@keyframes` / `@import` | 被丢弃 | 无（微信正文没有视口概念） |
| CSS 变量 `var(--x)` | 被丢弃 | 写死值 |
| `class` / `id` 属性 | 被剥离 | 内联 `style` |

> **横向滚动组件的标准写法**（官方排版 skill 的现成组件，2026-10 采用）：
>
> ```html
> <section style="overflow-x:scroll;-webkit-overflow-scrolling:touch;
>                white-space:nowrap;padding-bottom:8px;">
>   <section style="display:inline-block;white-space:normal;
>                   vertical-align:top;width:110px;...">
> </section>
> ```
>
> 四个要点，逐条都踩过：
> 1. `white-space:nowrap` 放在**外层滚动容器**上——它是产生「不换行」的上下文，
>    里面的 inline-block 帧才排成一行。放到轨道上无效。
> 2. 每帧 `display:inline-block` + `vertical-align:top`（不是 float）。
> 3. 每帧**写死像素宽度**——不依赖百分比，也不依赖 `flex-basis` 百分比。
>    微信丢弃任何一条百分比相关的能力，帧宽就会塌陷 → 竖排。
> 4. 不加中间的「轨道」层：帧直接是滚动容器的子元素。

### 3.4 ⚠️ SVG 交互只能经**官方 JSAPI** 注入（2026-10-28 实测，本项目最贵的一条）

**这条曾经被写成「微信不支持 SVG」，那是错的。** 真相是：**丢 SVG 的是我们的注入路径，不是微信平台。**

#### 事实一：微信平台是支持 SVG 交互的

- 135 编辑器有 75+ 篇 SVG 交互教程（点击展开、移入横向滑动、斜切翻书、
  多次点击换图、自动轮播……），这些效果在公众号里**都能正常工作**。
- 官方排版 skill（`gzh-design`）也在正文里用 `<svg>`——只是形态是
  **自闭合小图标**（`<svg width="20" height="20" viewBox="0 0 24 24">` 配 `<path>`）。

#### 事实二：丢 SVG 的确切机制

把产物注入微信编辑器后，正文区的真实 DOM（用户手工抓取）：

| 元素 | 注入前 | 插入后（编辑器里） |
| --- | --- | --- |
| `<svg>` | 5 | **0** |
| `<foreignObject>` | 17 | **0** |
| `<g>` / `<rect>` / `<animate>` / `<text>` | 有 | **0** |
| `<section>` | 30 | **1**（13 张图全挤在一起） |
| `overflow-x` / `white-space` / `inline-block` / `scroll-snap` | 有 | **全部丢失** |
| `<img>` | 13 | 13 ✓ |

插入后的真实结构只有一个形状：

```
<section>
  <span leaf="">
    <img> <img> <img> …      ← 所有图都是 span leaf 的直接子节点
    文字（裸文本节点）
    <img> …
  </span>
</section>
```

隔离实验排除了「产物本身有问题」：同一份产物，浏览器 `innerHTML` 直插 →
5 个 svg / 17 个 foreignObject / 33 处 leaf **全部完好**；进微信编辑器才被清空。

#### 因果链（三环扣在一起，缺一个都不会出事）

```
① content script 跑在【隔离世界】
   ↓ 读不到页面主世界的 window.__MP_Editor_JSAPI__
② getEditorJsApi() 永远返回 null → injectViaJsApi() 永远 false
   ↓ 静默回退（没有任何告警）
③ execCommand('insertHTML') → 走 ProseMirror 的 schema 解析
   ↓ schema 不认 <svg> → 整棵 SVG 子树被丢弃
```

而**官方 JSAPI**（`mp_editor_insert_html`）走微信自己的插入逻辑，
SVG 完整保留——`docs/DOM_ANALYSIS.md` §四·一 的实测记录写着
「正文里文本 / SVG / 行内样式全部到位」。

**两条路径的行为完全不同，而本地测试看不出区别**：
本地用的是真浏览器的完整 schema（不丢 svg），
只有微信编辑器 + `execCommand` 才会丢。

#### 对本项目的硬要求

1. **注入必须优先走 JSAPI**，且 JSAPI 必须在 **MAIN world** 执行
   （content script 在隔离世界，拿不到页面 window）。
   实现见 `plugin/background/service-worker.js` 的 `handleEditorApiCall`
   ——用 `chrome.scripting.executeScript({world:'MAIN'})` 在主世界调 API。
   > 真机的编辑器是**页面加载后**才挂 `window.__MP_Editor_JSAPI__` 的，
   > content script（document_idle）往往比它早。所以 `injectHTML()` 拿到
   > 「页面还没挂上」（`no-api`）时要**轮询等它**（15s 预算），
   > 不能立刻回退、也不能直接放弃——2026-10-29 实测：不等就是
   > 「点了导入，编辑器打开了，里面什么都没有」。
2. **回退到 `execCommand` 之前必须拦下含 SVG 交互的产物**：那条路一定会毁掉它。
   实现在 `plugin/content/content.js` 的 `hasSvgInteraction()` ——
   `injectHTML()` 走回退前先扫 `<foreignObject>` / SMIL，命中就**抛错**
   （面板按钮弹 toast，自动注入路径被 pump() 的 try/catch 接住），
   不再静默写出一份坏内容。
   > 2026-10-29 起这里**不再**有产物级警告：曾有一条
   > `SVG_NEEDS_JSAPI_CHANNEL`（warning 级）挂在 `validate.js` 里，
   > 但它描述的是**插件运行时的注入通道**，不是产物缺陷——作者看到了也无法处理，
   > 挂在面板上只是噪音。拦截移到了它真正该在的地方（运行时）。
3. **同一份产物只能注入一次**。产物有两条消费路径（`storage.onChanged` 广播 /
   启动期 `storage.local.get(null)` 快照），两条都入队就是两次注入，而官方
   `mp_editor_insert_html` 是**追加**语义 —— 真机表现是「正确版本前面还有一个
   失败版本」。所以认领必须在**入队时**发生（`claimPending()`），
   注入失败或队列超时清空时再释放，恢复路径仍能重试。
4. **不要把「微信不支持 SVG」写成结论**。它支持，只是要求走对通道。

> **本仓库曾两次把结论固化错**，两次都因为「真机看起来不对」被直接写成
> 「平台不支持某能力」：
> 第一次是「foreignObject 会被微信展平」——错，展平的是**标题区**，
> 正文区完整保留（`DOM_ANALYSIS.md` §5 早就实测过）。
> 第二次是「微信 schema 会销毁 SVG」——错，销毁的是**我们的回退路径**。
>
> **教训**：真机异常先问「是我们的代码做了什么」，再问「平台不支持什么」。

### 3.4b ⚠️ SVG 的 `width` 属性要写 **677**，不是 750（2026-10-28 真机：微信报「溢出问题」）

微信正文容器宽 **677px**（官方排版 skill `gzh-design` 的基准，
`theme-moyu-green.md`「最大宽度：677px」）。而 SVG 的 `viewBox` 是 **750**。

**这两个数不一样是对的**——它们是两套东西：

| | 是什么 | 该写多少 |
| --- | --- | --- |
| `viewBox="0 0 750 …"` | **矢量坐标系**（内部绘图坐标） | 750 |
| `width="677"` | **布局尺寸**（元素占多宽） | 677 |
| `preserveAspectRatio` | viewBox 如何映射到布局尺寸 | `xMidYMin slice` |

正确组合：

```xml
<svg viewBox="0 0 750 300" width="677" height="300" preserveAspectRatio="xMidYMin slice">
```

**为什么 width 不能写 750**：微信的「内容结构检测」是编辑器侧的**静态分析**，
它看的是 `width` 属性值，不是实际渲染宽度。写 750 就被判
「存在溢出问题 / 居中布局不一致」（真机反馈原文）。

实测（真实 Chrome，容器 677）：

| 写法 | svg 实际宽 | 缩放 | 内容实际宽 | 结果 |
| --- | --- | --- | --- | --- |
| `width=750` + `meet` | 750 | 1.000 | 750 | 元素本身溢出 ✗ |
| `width=677` + `meet` | 677 | 0.903 | 677 | 内容变小、上下留白 ✗ |
| `width=677` + `slice`，`height` = viewBox 高 | 677 | **1.000** | **750** | **内容比正文容器宽 10.8%** ✗ |
| `width=677` + `slice`，`height` = viewBox 高 × 677/750 | 677 | 0.903 | 677 | ✓ |

第三、四行都错，**2026-10-30 起改成画布 1:1**（下面单独说）。

上面这套「用 height 补偿缩放比」的思路，前提是「渲染器会按 viewBox 缩放
foreignObject 里的 HTML」。Chrome 确实如此（实测 750px 内容被缩到 677px），
但**微信不缩**——按 CSS px 直接渲染。于是 viewBox 750 时，750px 内容落进
677px 容器，宽出 10.8%。真机两次反馈「展开时继续变大」，都是这个根因。

### 正确做法：画布 1:1（2026-10-30）

| 写法 | 缩放 | Chrome 内容宽 | 微信内容宽 | 结果 |
| --- | --- | --- | --- | --- |
| `viewBox="0 0 750"` + `width="677"` | 0.903 | 677 | **750** | 微信里宽出 10.8% ✗ |
| **`viewBox="0 0 677"` + `width="677"`** | **1.000** | **677** | **677** | 两个渲染器一致 ✓ |

`viewBox` 宽 = svg 的 `width` 属性 = 677，`height` 直接写坐标系数值。
缩放比恒 1，微信缩不缩放都是 1:1。`validate.js` 检查⑥ 把
「viewBox 宽 ≠ width」报成 `VIEWBOX_WIDTH`。

> **本仓库的这个值曾经统一写成 750**（连 `drag-carousel` 也是，
> 后来改成了 677 但只有它是对的）。`lib/validate.js` 的
> `SVG_WIDTH_NOT_BODY` 现在把这条守住。

#### 高度会动画的 svg：连 viewBox 都不要写（2026-10-31 再更正）

画布 1:1 对**静态高度**的 svg 已经够了（height = viewBox 高时
meet/slice 的缩放比都是 1）。但 `reveal` 这类**height 会被动画拉高**的
svg 还差一步——微信并不按 slice 渲染，而是按默认的 meet：

| 写法 | meet 折叠态缩放 | meet 展开态缩放 | 真机表现 |
| --- | --- | --- | --- |
| `viewBox 677×418` + `width=677` + `height` 158→418 | 158/418 ≈ **0.38** | 1.00 | 折叠态内容缩到三分之一，展开才恢复 —— 真机原话「初始的太小了，导致展开之后会变大」 |
| `viewBox 677×158`（折叠高） | 1.00 | **2.65**（slice 下；meet 下 1.00） | Chrome 的 slice 把内容放大 2.65 倍 ✗ |
| **无 viewBox** + `width=677` + `height` 158→418 | **1.00** | **1.00** | 三种渲染模型都 1:1 ✓ |

没有任何**固定** viewBox 能同时在 meet 与 slice 下保持缩放比恒定
（取折叠高 → slice 放大；取展开高 → meet 缩小）。唯一对三种模型
（meet / slice / 微信「foreignObject HTML 按 CSS px 渲染」）都 1:1 的
结构是**不写 viewBox**：用户单位直接等于 CSS px，没有任何缩放路径。
调研 §五#2 引用的博客园真实案例（svg 只写 width/height）用的就是这个结构。

现行约定：**静态高度的 svg 照旧写 viewBox 677；height 动画的 svg
（`reveal` / `nested-reveal`）不写 viewBox、不写 preserveAspectRatio**。
`validate.js` 对无 viewBox 的 svg 跳过 viewBox 相关检查（没有就没有，
不存在不一致）。

#### foreignObject 里不要用 `<img>`——用 section 的 background-image（2026-10-31 真机反馈「图片没有占满阅读框」，两轮修正）

真机截图逐像素比对出来的结论：同一篇文章里，**HTML 侧**的图（drag-carousel
的帧）通栏满宽，而**foreignObject 里**的图（各轮播组件的帧）只有 64% 宽、
右边一溜黑。

机制：**微信的图片组件**（渲染 `<img>` 的那套）会按**变换后**的容器宽度重算
图片大小——它无视 `max-width:none !important`（第二轮实测：加上之后真机
还是 64%）。于是 677px 的图被算了两次缩放：视口变换 677→正文框（约 0.638）
之后，图片组件又按变换后的容器宽度缩一次，`0.638² ≈ 0.407`，正好是截图里
的 64%。

**修法（现行）：foreignObject 里的图片一律用 section 的
`background-image:url(...)`，不用 `<img>`。** 背景图不走图片组件，section
跟着视口变换一次缩到位，正好铺满正文框；白名单 §二 明确支持正文 HTML 的
`background:url()`，插件侧 `classifyImages` 也早就收 style 里的背景图
（上传、替换走同一条管线）。已改：`primitives.svgImageFrame`（swipe-gallery /
auto-carousel / tap-slider 三家的帧）、`tap-switch` 的图片项、`parallax-scroll`
的层图、`danmaku` 的底图。

配套：这些 section 一律带 `max-width:none !important`——微信对 HTML 的默认
`max-width:100%` 同样会按变换后的容器宽度把它们钳小，导致同一个双重缩放。

> `drag-carousel` 是唯一的例外：它的帧在**正文流**里（没有视口变换），
> `<img>` + `width:100%` 就能铺满——那条路微信图片组件量的是未变换的容器，
> 没有双重缩放。所以它继续用 `<img>`。
>
> 连带结论：`reveal` 去掉 viewBox 后内容是 **1:1 渲染**（不再有 0.638 缩放），
> 所以它的字号默认值按**最终视觉字号**定（正文 16 / 封面 22，贴近微信正文的
> 15-16px），不要再套缩放系数——四轮真机反馈的字号变迁史记在 `reveal.js` 注释里。

#### viewBox svg 里 foreignObject 的 HTML 子元素整个被丢弃（2026-10-31 真机反馈「翻牌卡片没有字」「三条带子前面还是没有文字」，三轮修正）

带 viewBox 的组件（card-flip / popup-card / layer-reveal / tap-switch /
frame-anim / motion-in / wipe-reveal）真机上 foreignObject 里的
`<p>` / `<span leaf="">` 等 HTML 子元素**整个不渲染**，只剩 section 自身的
背景色——截图里就是一块纯色卡片、文字全无。无 viewBox 的 reveal 家族不受影响
（1:1 渲染，文字一直在）。三轮定位，每轮只修掉一个表象：

1. 猜「同级的 SVG 图形盖住了 foreignObject」→ 把底色并进 section、不写独立
   `<rect>`，文字原位不动，**没用**；
2. 猜「`display:flex` 不渲染」→ 垂直居中改算出来的 padding，**还是没用**；
3. 对照用户分享的参考文章（全文 30 张卡 **490 个 `<text>`，零 foreignObject**，
   见 `立项调研资料：案例分析-E2动态图解卡片.md`）才确认：丢的是
   foreignObject 的 HTML 子元素本身，与 flex、与同级图形都无关。

**修法（现行，完整结论在 §3.6）：带 viewBox 的组件，文字一律写成原生 SVG
`<text><tspan leaf="">`**（`primitives.centeredTextLines`，盒内水平+垂直
居中；**多格堆叠的组件必须传 `y` 偏移**，否则每格的文字都居中在画布顶部互相
重叠——2026-10-31 实测点第一张翻牌淡掉的是第二张）。已改 7 个组件。

> 图片帧是例外且**依然走 foreignObject**：`<section>` 只带
> `background-image`、**没有任何子元素**——被丢弃的恰恰是子元素，空 section
> 的背景图在真机上正常（轮播组件就是这么修的，真机已验证）。
> 所以「foreignObject 不能用」是错的，准确说法是
> **「foreignObject 里不要放 HTML 子元素」**。

#### 静态高度的 svg 不要写 `height` 属性（2026-10-31 真机反馈「轮播的图片还是过大」）

微信把 svg 盒钳到正文框宽（~432px）时**不缩 height 属性**：写了
`height:560`，盒子就是 432×560，而按比例应有的高度是 432×357——
盒子高出一截，背景图被 `cover` 裁放大，用户看到「图片过大」。

修法：**静态高度的 svg 只写 `width` + `viewBox`，不写 `height`**——
盒子高度按 viewBox 比例随宽度等比缩放，内容刚好铺满。只有 height 会被
动画拉高的 svg（`reveal` / `nested-reveal`）才写 height。已改 11 个组件
（swipe-gallery / auto-carousel / tap-slider / tap-switch / layer-reveal /
wipe-reveal / frame-anim / motion-in / popup-card / card-flip / danmaku，
parallax 同规则）。`validate.js` 的 `SVG_HEIGHT_TOO_TALL` 只查写了
height 的 svg，没有 height 就不存在「height 超 viewBox 高」。

#### 3.4d HTML 内容不会被钳到正文框宽——只有 svg 会（2026-10-31 真机反馈「图片只能看到一半」）

**微信的正文框宽 ≈ 432px（设备相关），而钳制行为分两侧：**

| 内容 | 是否被钳到框宽 | 证据 |
| --- | --- | --- |
| `<svg>` 元素 | **会**（`max-width:100%`，Chrome 实验复现：svgBox=432×110，宽钳掉、高保持属性值） | reveal 的 foreignObject 文字卡铺满框宽且等比缩小 |
| HTML `section` / `<img>`（正文流或 foreignObject 里） | **不会**——按 CSS px 原样渲染，被设备右缘裁掉 | 真机截图：677px 的 drag-carousel 帧，图块高 1220 设备像素（= 500 CSS px 原样渲染），宽却只剩左 64%；reveal 的文字「容器变高 · 下方内」后半段被裁 |

**两条推论（现行约定）：**

1. **HTML 侧的宽度一律用百分比**：drag-carousel 的「外层容器 `width:100%`
   → 帧 `width:100%` → 图 `width:100%;height:auto`」三级链，每一级都落在
   正文框上，任何设备都是「一帧铺满一屏、整图不裁」。reveal 的 foreignObject
   用 `width="100%" height="100%"`、内容 section 宽度 auto（块级回填包含块），
   文字跟着框宽重排。
2. **svg 元素自身的 width 仍写死 677**（禁百分比——微信忽略它、按 viewBox
   尺寸渲染）；由微信把它钳到框宽、viewBox 变换把内容缩到位。`validate.js`
   的 `PERCENT_WIDTH` 因此只禁 `<svg>` 的百分比 width，放行 HTML 子元素。

> 曾经的 `max-width:none !important`（drag-carousel 外层）正是把容器撑回
> 677px、导致被裁一半的元凶，已移除——那个坑的场景是「容器被钳后帧比容器
> 宽」，现在帧宽 = 容器宽，不存在。

### 3.4c ⚠️ SMIL 的两个硬约束：`click` 只认祖先链，几何属性只有 height/width 能动（编辑器注入路径）

（2026-10-28 真机实测，真实 Chrome 逐个变量验证）

#### ① `begin="click"` 只对**祖先链**上的动画生效

点目标时，事件沿祖先链上溯，命中的是**祖先**的动画。
所以 `<animate>` 写在谁里面，点谁才触发。

**踩过的坑**：`reveal` 曾用「遮罩 rect 内部放 animate」来收起遮罩，
但封面文字是**独立的 foreignObject**（在 rect 之外）——
点封面文字命中的是 `foreignObject → <g>` 这条链，**不是 rect 的后代** →
遮罩动画不触发（真机：点了没反应）。

**两种结构实测对比**（rect 上 `attributeName="height"` 动画，158 → 0）：

| 结构 | 结果 |
| --- | --- |
| 裸 rect（无 g） | ★ 生效 |
| rect 在 `<g>` 内 | ★ 生效 |
| `<g>` 内 rect + 同级 foreignObject | ✘ **没动** |
| `<g>` 内 rect + 动画写在 `<g>` 内 | ✘ **没动** |

→ **最终方案：reveal 不用遮罩。** 折叠靠 **svg 视口裁切**（视口只有折叠高，
正文压根不在视口里），展开靠 **svg 变高**。正文自上而下依次露出，
天然就是「展开」而不是「平铺」，也少了一层遮罩。

#### ② `<rect>` 上的几何属性，**只有 `height` / `width` 能被 SMIL 动画**（编辑器注入路径；发布路径 `x` 可动，见 §3.9②）

| 属性 | 动画 | 原因 |
| --- | --- | --- |
| `height` | ✅ 生效（100 → 0） | SVG2 几何属性，SMIL 可插值 |
| `width` | ✅ 生效 | 同上 |
| `x` / `y` | ⚠️ **注入路径不生效；发布路径 `x` 可动**（见 §3.9②） | 2026-10-28 编辑器注入管线实测不生效；但发布级文章有 11 处在动 `<rect>` 的 `x`（a1 8 处 + a6 3 处），两条管线尚未对销 |
| `opacity` | ✅ 生效 | 表现属性 |
| `fill` | ✅ 生效 | 表现属性 |

> 2026-11-01 部分平反（完整边界见 §3.9②）：`x` 在**发布路径**上可动——
> a1 有 8 处、a6 有 3 处 `<animate attributename="x">` 作用在 `<rect>` 上
> （a6 的用途是「点击后把热区永久移出取景框」，`values="10000"` 远超任何
> viewBox 宽）。上表「不生效」是**编辑器注入路径**的逐变量实测结论，
> 本项目产物走的正是注入路径，所以组件里动位置**仍以 `transform` 为准**；
> 注入管线的 `x` 动画对照实测是待办（a1 §6.5 原话：「别让白名单继续把
> `x` 列为可动画而造成误导」——`shared/wechat-limits.json` 未随本文改动）。

### 3.5 行内内容必须包在 `<span leaf="">` 里（2026-10 真机实测）

微信正文是 **ProseMirror**，它的 schema **只承认 `leaf` span 承载行内内容**。
不在 `leaf` span 里的内容会退回**默认正文样式**——字号、行距、颜色全丢，
看起来就是「一段普通段落」；同一批没被包住的 `<img>` 会被踢出容器、
各自成为独立块，于是**竖着排成一条**。

真机截图里三个症状其实是**同一个根因的三个表现**：

| 症状 | 真实原因 |
| --- | --- |
| reveal / card-flip 的文案糊成一段正文 | 文字没有 leaf 包裹 → 退回正文样式 |
| 轮播的图竖着排一条 | `<img>` 没有 leaf 包裹 → 踢出定位容器、各自成块 |
| 横向滑动失效 | 帧变成独立块 → 滚动容器里不再并排 |

此前几轮一直在改**内容**（改用 `<img>`、改用 HTML、去掉 `background-image`），
却漏了**承载内容的那层壳**——所以每一轮本地全绿、真机仍败。

> ⚠️ 但**这不是唯一的根因**。leaf 包裹解决的是「样式保留」，
> 解决不了「SVG 被销毁」——后者是 §3.4 讲的**注入通道**问题。
> 两条独立的线，症状会叠在一起看。

正确写法：

```html
<!-- 文字 -->
<p style="margin:0"><span leaf="">这一行文字</span></p>

<!-- 图片 -->
<span leaf=""><img src="…" style="display:block;width:750px;height:500px"/></span>
```

> 注意这与 SVG 的 `<tspan leaf="">` 是**两套东西**：
> `<tspan leaf="">` 管 SVG 内 `<text>` 的文字，`<span leaf="">` 管 HTML 侧的行内内容
> （含 `<foreignObject>` 里的 HTML）。两者都要用。
>
> 组件侧统一走 `primitives.leafLine` / `leafImg`，不要手写。
> `lib/validate.js` ⑬ 把这条列为**错误级**（`NO_LEAF_SPAN`），
> 漏了会直接阻断发布。

这条规则的权威来源是官方排版 skill（`gzh-design`）的确定性校验器
`scripts/validate_gzh_html.py`，那里的措辞是
「全文没有任何 `<span leaf="">` 包裹——粘贴到公众号后样式会大面积丢失」。

### 3.6 内容一律用 HTML，SVG 只当动画层（2026-10 真机教训）

这个组件体系改过五轮，每轮失败的原因都不同。最后一轮靠**像素级证据**才定下来。

#### 三条被实测确认的事实（2026-10-31 增补 viewBox 分支）

| 写法 | 渲染结果 | 证据 |
| --- | --- | --- |
| SVG 图形**子元素**（`<rect>`/`<circle>`/`<path>`）上的 CSS `background-image` | ❌ **不渲染** | 截图采样中心像素 = `(0,0,0)` 黑；**连 Chrome 都不渲染**，微信更不会。**根 `<svg>` 元素已平反**（background-image 正常渲染，replaced element 有盒，见 §3.9①） |
| ~~SVG 原生 `<text>` 被提取成正文文字~~ | ✅ **平反（2026-10-31）** | 见下方「第二条也被平反」——当年那次观测是 execCommand 展平造成的误判 |
| HTML `<img>` / `<foreignObject>` 里的 HTML（**无 viewBox** 的 svg） | ✅ 正常 | 同上截图里图与文字都按预期显示 |
| `<foreignObject>` 里的 HTML **子元素**（**有 viewBox** 的 svg） | ❌ **整个被丢弃**，只剩 section 自身背景色 | 2026-10-31 真机反馈「翻牌卡片没有字」；完整结论见下方。**这是编辑器注入路径的结论**——发布路径的实证样本只有 4/4（a1 275 个 fo 里仅 4 个有 HTML 子元素），见 §3.9 末节 |

#### 第二条也被平反：SVG `<text>` 合法，且是 viewBox 组件唯一可靠的文字写法

2026-10-28 真机看到「SVG `<text>` 的字号/行距/颜色全是正文样式、内容脱离 SVG
定位」，据此禁用了 SVG `<text>`。**那是误判**——和「foreignObject 会被拆掉」
同一宗：那轮真机撞上的是 **execCommand 回退把整棵 SVG 展平**，SVG wrapper 没了，
`<text>` 自然变成正文里的一段普通文字。JSAPI 通道修好后展平不再发生。

反证（2026-10-31 参考案例，见 `立项调研资料：案例分析-E2动态图解卡片.md`）：
公众号「赛博禅心」《动态图解：DeepSeek 的 Super-agent 架构》全文 30 张卡、
**490 个 `<text>`**（全部 `<tspan leaf="">` 包裹），已发布文章里渲染完全正常。

而 **foreignObject 路线在 viewBox svg 里反而不可靠**（2026-10-31 真机反馈
「翻牌卡片没有字」「三条带子前面还是没有文字」）：foreignObject 里 HTML 的
**子元素**（`<p>`/`<span leaf="">` 文字）会被真机丢弃，只剩 section 自己的
背景色——所以轮播帧的背景图 section 能显示，文字 section 只剩一个色块。

现行约定：

| svg 类型 | 文字写法 |
| --- | --- |
| 无 viewBox（reveal / nested-reveal） | foreignObject + HTML（`<p><span leaf="">`） |
| 有 viewBox（card-flip / wipe-reveal / layer-reveal / tap-switch / frame-anim / motion-in / popup-card） | **原生 SVG `<text><tspan leaf="">`**（`primitives.centeredTextLines`） |

`validate.js` 的 `SVG_TEXT_UNSUPPORTED` 规则已删除；文字是否包
`<tspan leaf="">` 由检查⑨（`TEXT_NO_TSPAN_LEAF`）管。

#### 已被证伪的旧结论

仓库里原有两条结论都是错的（这轮真机 + 像素级实测推翻）：

| 旧结论 | 实测 |
| --- | --- |
| 「`<foreignObject>` 里的 HTML 会被微信提到 SVG 图层之外、展平成正文文字」 | ❌ **正文区里 foreignObject 完整保留** —— `docs/DOM_ANALYSIS.md` §5 早就实测过：早前那次「foreignObject 被拆掉」的观测，根因是内容被写进了**标题区**（第 0 个 `.ProseMirror`），那才是会被剥掉的 |
| 「图片走 `<rect>` + `background-image`」 | ❌ **SVG 图形上**的 background-image 确实不渲染（连 Chrome 都不渲染）；但 **HTML section 上**的 background-image 正常，现行方案就是 foreignObject + section 背景图。而 foreignObject 里的 `<img>` 才是现在禁用的（被图片组件双重缩放，见3.4c 图片节） |

**教训**：把「某个结构在真机上看起来不对」直接写成「平台不支持某能力」，
很容易把结论固化错。`foreignObject` 背了两次黑锅。

#### 现行结构

```
外层 section（overflow:hidden，撑开 = 下方内容被推下）
└─ <svg width="677" height="折叠高">   ← 无 viewBox：用户单位 = px，无缩放路径
   ├─ <animate attributeName="height">   ← 撑开 svg → 外层变高 → 下方被推下
   ├─ <foreignObject>…<p>正文</p></foreignObject>   ← 内容用 HTML
   └─ <g><rect 不透明遮罩/><animate opacity/></g>      ← SVG 只当动画层
```

两个 `height` 动画配合：svg 自身变高（撑开）+ 遮罩淡出（露出内容）。

#### 事件归属（SMIL 硬规则）

- `<animate>` 作用于**自己的父元素**：写在 `<svg>` 内 → 动画 svg 自身；写在 `<g>` 内 → 动画这个 g。
- `begin="click"` 只对**祖先链**上的元素生效，**兄弟**元素的动画不会被触发。
  所以遮罩矩形与动画必须同处一个 `<g>`。

### 3.7 图片必须同时被「分类」与「替换」两条链路认到（2026-10 真机修复）

图片走 **HTML `<img>`**（理由见 §3.6）。插件侧处理图片的两处都必须认到
`<img src>`——外来的 HTML 也可能把图放在 `background-image:url(…)` 里，
那种同样要收：

| 位置 | 函数 | 不认 background-image 的后果 |
| --- | --- | --- |
| 生成侧统计 | `skill/.../lib/validate.js` 的 `classifyImages` | 「图片 N 张」报成 0，作者无法判断上传量 |
| 生成侧发布检查 | `skill/.../lib/check.js` 的 `collectImageSrcs` | 同上；且「本地路径会缺图」的阻断项漏报 |
| **插件侧分类** | `plugin/content/content.js` 的 `classifyImages` | **外链图从不被下载、不被上传** —— 原样以第三方域名进微信 |
| **插件侧替换** | `plugin/content/content.js` 的 `replaceImageUrls` | 已上传的图**不被换成 CDN 地址**，上传白做了 |

**三条实现要点**：

1. **去重**：同一张图可能同时出现在 `<img src>` 与 `background-image:url(…)` 里
   （同一 URL 引用两次），要按**地址**去重，否则「N 张图要上传」虚高、同一张图会被重复上传。
   注意去重后 `stats.total` 不再等于「img 标签数」——任何用减法推算空 src 数量的
   地方都要改成独立统计（`check.js` 踩过这个坑）。
2. **URL 可带引号**：微信要求 `url()` 里的地址**不加引号**，但外来 HTML 未必遵守，
   扫描时要同时接受 `url(a)` / `url("a")` / `url('a')`。
3. **替换 CDN 地址时要转义 `&`**：微信 CDN 地址形如
   `…/640?wx_fmt=png&from=appmsg`，裸的 `&` 放在 `style="…"` 里会被 HTML 解析器
   当成实体起始符，微信的解析器可能据此提前截断属性 → 背景图失效。
   `sanitizeSVG` 那一步会把 `&` 转成 `&`，但**替换发生在它之后**，
   直接塞原串会把转义抹掉——替换函数必须自己再转义一次。

> 这条链路只有真机能暴露：单元测试与本地 E2E 用的都是 `<img>` 或不看 URL 替换，
> 全绿也说明不了图会被上传。

> **历史记录**：本节早先写的是「图片一律走 `<rect>` + `background-image`」，
> 并给出「背景图必须挂在 `<rect>` 上、不能挂在 `<svg>` 根上」的结论。
> 那条结论建立在「`<foreignObject>` 会被展平」这个**已被证伪的前提**上
> （见 §3.6），而背景图写法本身**连 Chrome 都不渲染**。现已改为 `<img>`。

### 3.8 `<image href>`：插件剥 href vs 已发布文章 294/294 的反证

`href` 在 §一 的绝对禁令表里，本节记录它为什么仍是**开放项**而不是结论。

**事实 A：本项目插件确实剥掉 `href`。**
`plugin/content/content.js:696` 的 `SVG_BANNED_ATTRS = ['id', 'class', 'defs', 'href', 'xlink:href']`，
`:842` 是执行点——注入时 SVG 子树里的 `href` / `xlink:href` 被无条件移除。
于是走本项目注入管线的 `<image href="…">` 一进编辑器就只剩一个没有 src 的空壳，
图必然缺失。`skill` 侧同时把 `href` 列为禁用属性，产物校验（`validate.js`）会直接报错。

**事实 B：已发布文章里有 294/294 个 `<image href>` 在用（a4 + a6 两个横评样本，2026-11-01 从原页重新精确计数：js_content 区、大小写不敏感）。**
a4 有 **76 个**（`立项调研资料：案例分析-a4-小米18Pro长图流.md`，
76/76 全在 `mmecoa.qpic.cn`）；
a6 有 **218 个**（`立项调研资料：案例分析-a6-OPPOFindX10.md`，
218/218 无一失败加载）。两个样本都是**已发布状态渲染正常**——
发布路径不滤 `href`，与编辑器注入路径被插件剥掉是两件事。
（本节最早的样本是 E2 案例的 **30 个**——公众号「赛博禅心」《动态图解：
DeepSeek 的 Super-agent 架构》，`mp.weixin.qq.com/s/lcIkBMOKHSvkRYELgkduMg`，
分析见 `立项调研资料：案例分析-E2动态图解卡片.md`，
`<image x="0" y="0" width="750" height="720"
preserveaspectratio="xMidYMin slice" href="mmbiz…">` 当背景。
两个口径都成立，别拿一个对另一个：本节的 **294** 指本批六篇的两个样本
a4 76 + a6 218（2026-11-01 从原页重新精确计数）；若计入更早的 E2 案例那 30 个，
三样本累计 **324/324**（a4 76 + E2 30 + a6 218，324 的明细原样写在
`立项调研资料：案例分析-a6-OPPOFindX10.md`，样本出处以各分篇文件为准）。

**两边为什么不对销——反证的三处局限**：

| 局限 | 说明 |
| --- | --- |
| 图片域名不同 | 参考文章的图是**微信自有 CDN 域名**（E2 用 `mmbiz.qpic.cn`、a4/a6 用 `mmecoa.qpic.cn`，跳过上传直接用）；本项目不限定域名，外链图要走「下载 → 上传素材库 → 换 CDN」整条管线 |
| **发布管线 ≠ 编辑器注入管线** | 那 294 个 `<image>` 是**已发布文章**的最终 DOM；本项目是往**编辑器**里注入。编辑器 schema 是否接受 `<image href>`、注入后会不会被 ProseMirror 规范化掉，**本项目没有实测过** |
| 插件侧不收这种图 | 本项目 `classifyImages`（`content.js:940`）只扫 `<img src>` 与 `background-image:url(…)`，**不收 `<image href>`**——即便微信收，图也进不了上传/替换链路 |

**现行结论**：本项目图片走两条 carrier——**foreignObject + 一个无子元素的
section 扛 `background-image`**（理由见 §3.4c 图片节：不走会被图片组件双重缩放的
`<img>`，也不走不渲染的 SVG **图形子元素**背景图），或**根 `<svg>` 元素扛
`background-image`**（2026-11-01 随横评落地为 `image-card` 的 `carrier:'svg'`；
根 svg 背景图渲染正常，见 §3.9①；该 carrier 过编辑器全链路是否存活待真机，
见横评 §六缺口 1）。`<image href>` **列为待真机验证的
开放项**：要启用它，得先补三件事——插件放开 `SVG_BANNED_ATTRS` 里的 `href`
（或只对 `<image>` 放开）、`classifyImages` / `replaceImageUrls` 认 `<image href>`、
以及一次真机注入实测确认编辑器链路收得下。三件都没做之前，它只是参考文章的既有事实，
不是本项目的可用路线。

### 3.9 三条被实测推翻的旧结论（2026-11-01 横评回写）

来源是六篇发布级文章的横评（`立项调研资料：六篇横评-发布级SVG交互套路与复刻计划.md` §三）。
这三条都曾是本仓库的确定性断言，被发布级文章的实物证据推翻。每条按
「旧结论错在哪 / 新边界是什么 / 证据在哪篇」回写——措辞取**边界**：
哪条路径、哪种元素成立就写哪条，不再一句话判死。

#### ① 根 `<svg>` 元素上的 CSS `background-image` 正常渲染

**旧结论错在哪**：§3.6 首表把「SVG 图形（`<rect>`/`<svg>`）」并成一行，
判 `background-image` ❌ 不渲染、「连 Chrome 都不渲染」——**把根 `<svg>`
元素一起误伤**。根 `<svg>` 是 replaced element，参与 HTML 盒模型，
background-image 落在它自己的盒上，本来就应该渲染。`primitives.js` 的
`imageRect()` 注释当时同款误伤（2026-11-01 已修正：作废标记 + 边界表，
「图形子元素不渲染」的教训保留）。

**新边界**：分界在**盒模型**，不在「是不是 SVG」——

| 载体 | CSS `background-image` |
| --- | --- |
| 根 `<svg>` 元素（含 foreignObject 里嵌套的 `<svg>`） | ✅ 正常渲染 |
| SVG 图形子元素（`<rect>`/`<circle>`/`<path>`） | ❌ 不绘制——无盒，计算样式里 `backgroundImage` 有值，看着完全正常，就是不画 |

「图形子元素不渲染」这条旧教训**依旧成立**，而且正是 `imageRect()` 必须写
`fill`/`background-color` 占位的原因——别再外推到根 `<svg>` 就行。
本项目现行图片路线因此有两条（§3.8 现行结论）：foreignObject + 无子元素
section 扛背景图，或根 `<svg>` 元素扛背景图（`image-card` 双 carrier）。

**证据在哪篇**：a1 279 处 / a2 33 处 / a5 8/8 / a6 37 处，全部 432px Chrome
实测；a1 用 `getComputedStyle().backgroundImage !== 'none'` 逐处核对，a6 另有
像素级采样——同一张 test.png 放六个载体，根 svg 与 fo>svg / fo>section 采样到
棋盘格，带 fill 的 `<rect>` 只采样到纯 fill 色。分析文件：
`立项调研资料：案例分析-a6-OPPOFindX10.md` §2.2、
`案例分析-a1-大疆MicMini2S.md` §4.3 / §5.1、`案例分析-a2-大疆珠峰二十年.md`、
`案例分析-a5-华为Mate90ProMax.md`。

#### ② `<rect>` 的 `x` 可动画（发布路径实证）

**旧结论错在哪**：§3.4c② 那张表把 `x`/`y` 判「❌ 不生效——它们是 CSS 几何
属性；要动得用 `transform`」。那是 2026-10-28 一次**编辑器注入路径**的逐变量
实测，结论被写成了无条件断言。

**新边界**：`<rect>` 的 `x` 在**发布路径**上可动——发布级文章里有 11 处实证
（a1 8 处 `values="123456;123456"`、a6 3 处 `values="10000"`）；`y` 暂无实证。
**但本项目产物走的是注入路径**，那条路径上 `x` 是否可动没有对照实测
（a1 §6.5 原话：「别让白名单继续把 `x` 列为可动画而造成误导」）。
所以组件里动位置**仍以 `transform` 为准**，`x` 动画只作为已证实的发布路径
事实记录，不进生成侧默认路线。更底的那条规则不变：动画必须挂在**元素真的有
的属性**上（`<g>` 没有 `x`，挂了静默无效，见 §二）。

**证据在哪篇**：`立项调研资料：案例分析-a6-OPPOFindX10.md` §2.7
（`x→10000` 远移灭区，3 处：`begin` 为 click / touchstart，配 `dur="0.01s"`
+ `fill="freeze"`，语义是「一次性交互后把热区永久移出取景框」——`opacity:0`
不够，因为 `pointer-events:painted` 不看 opacity）、
`案例分析-a1-大疆MicMini2S.md` 效果 1/2 的 8 处同类与 §6.5。

#### ③ foreignObject 的 `width="100%"` 有效

**旧结论错在哪**：§3.1 表里「`width="100%"` 被忽略，按 viewBox 1:1 渲染」
一行被外推到 foreignObject 上（`primitives.foreignObject()` 注释里
「`width="100%"` 会被忽略」就是这条外推的代码侧残留——本次只回写文档，
未动代码，见遗留项）。该行的真实适用范围是 **`<svg>` 元素自身的 `width`
属性**：微信忽略百分比、按 viewBox 尺寸渲染，所以 svg 的 width 写死 677
（§3.4d 推论 2）。

**新边界**：foreignObject 的 `width`/`height="100%"` **有效**——a1 的 271 个
「空壳 fo 装 svg」图框全用 `width="100%" height="100%"`，432px Chrome 实测
渲染正常；本项目 reveal 家族的 foreignObject 也一直这么写（§3.4d 推论 1）。
百分比禁令只留在 `<svg>` 元素自己的 `width` 上（`validate.js` 的
`PERCENT_WIDTH` 同理，只禁 svg 的百分比 width）。

**证据在哪篇**：`立项调研资料：案例分析-a1-大疆MicMini2S.md` §4.1 /
§5.1（271 处在用 + 直查 DOM 实测）、§七结论 12。

#### foreignObject 双管线精度：实证样本是 4/4，不是 275/275

「发布路径 foreignObject 子元素全存活」这句话，样本量要按精度说：

| 管线 | foreignObject 的 HTML 子元素 | 实证 |
| --- | --- | --- |
| 发布路径（作者后台发布 → 读者端最终 DOM） | ✅ 存活 | a1 的 275 个 fo 里**只有 4 个**有 HTML 子元素（3 个 `<a href>` + 1 个 `<span leaf=""><img>`），4/4 存活（432px Chrome 直查 DOM）；其余 271 个是「空壳 fo 装一个只扛 background-image 的 `<svg>`」的图框用法，**不在「子元素会被丢」的问题范围内** |
| 编辑器注入路径（本项目插件 → 微信编辑器） | ❌ 整个被丢 | 本项目既有实测不变（§3.6：viewBox svg 里 fo 的 HTML 子元素被丢，只剩 section 背景色；§3.4：execCommand 回退整棵销毁） |

准确表述：**两条管线差异属实**（发布路径子元素存活、编辑器注入路径子元素被丢），
但「发布路径全存活」的实证样本是 **4/4**，不是 275/275——271 个空壳图框既
不能给「子元素存活」作证，也不能给「子元素被丢」作证。编辑器路径下
「空壳 fo 装的 `<svg>` 算不算被丢」未实测（横评 §六缺口 5）。

## 四、微信特有机制（必须做）

| 机制 | 要求 | 本项目处理 |
| --- | --- | --- |
| `<tspan leaf="">` | SVG 内 `<text>` 的文字必须包进去，否则不渲染 | `primitives.textLeaf` / `sanitizeSVG` 自动包 |
| `<mp-style-type data-value="10000">` | 文末追加，启用微信特殊渲染 | `primitives.mpStyleType()`；`render.js` 保证全文只一份 |
| `viewBox="0 0 677 …"` | 宽 = svg 的 `width` 属性 = 677（画布 1:1，2026-10-30 改，此前固定 750） | `validate.js` 检查⑥ |
| `<foreignObject>` | 在 SVG 内嵌 HTML，嵌套布局核心 | `primitives.foreignObject`，显式像素坐标 |
| `outline:none` | Android 点击位移动画后出现 focus 边框 | `sanitizeSVG` 给 SVG 后代注入 |

**`outline:none` 的已知体积成本**：`sanitizeSVG` 给每个 SVG 后代都加
`style="outline:none"`。这是为修 Android 真机问题，本地无法验证收益，
因此**刻意不改**。一个 152 元素的轮播约多 4.5KB。若产物体积成为问题，
优先减少元素数，不要动这条规则。

---

## 四点五、一条重要更正：手指拖拽是**可以**做的

本项目早期版本在文档与代码注释里写过「微信禁 JS，所以没有 touch drag」。
**这个推断是错的**，已在 2026-10 更正。

- 微信禁的是 `<script>` 与事件处理器，**不是浏览器的原生滚动能力**
- 横向滚动由 `<section style="overflow-x:scroll">` 触发，由浏览器合成线程处理，
  不需要任何脚本
- 加 `scroll-snap-type: x mandatory` 后松手会吸附到整帧，体验接近原生轮播
- 实测（真实 Chrome，移动视口）：`scrollWidth = 3 × 375px`，`scrollLeft` 精确吸附到帧边界

因此组件选型应优先用 **`drag-carousel`**（原生拖拽）。`swipe-gallery` /
`auto-carousel` / `tap-slider` 保留给「必须嵌在 SVG 内部、拿不到 HTML 滚动容器」的场景。

具体实现（容器/轨道/每帧的样式与微信兼容细节）见 [`COMPONENT_SPEC.md`](COMPONENT_SPEC.md) §0 `drag-carousel`；
`swipe-gallery` / `auto-carousel` / `tap-slider` / `reveal` / `card-flip` 见同文 §1–§5。

## 五、诚实降级：微信里做不到的事

| 想法 | 现实 | 本项目的做法 |
| --- | --- | --- |
| ~~手指左右拖动切换~~ **能做到** | 早先误以为「禁 JS = 没有拖拽」，这是错的。微信禁的是 `<script>`，不是浏览器原生能力。用 `overflow-x:scroll` + `scroll-snap-type:x mandatory` 纯 CSS 即可实现**真正的原生横向拖拽**，零 JS、零 SMIL，浏览器合成线程处理，X5/WKWebView 同样工作 | **`drag-carousel`（首选）** |
| 真 3D 视差 | iOS 13 以下部分失效 | `parallax` 提供降级方案（P1 组件，未实现） |
| 手指拖动（在 SVG 内部） | SVG 元素没有滚动容器，只能靠 `begin` 事件跳帧 | 用 `tap-slider` 点指示器切帧 |
| 渐变/毛玻璃/滤镜 | `defs`+`id` 被禁 | 多 `<rect>` 叠色模拟 |
| 外链交互 | 正文插外链需**已认证服务号 + 开通微信支付** | 交互一律走正文内 SVG/SMIL |
| 转图绕过 | 转图只拿到 `fill="freeze"` 静态终态，**交互动画必丢** | 不用转图做交互 |

**深色模式**：微信深色模式会直接跳过 SVG 叶子节点，SVG 模块不随深色模式变色。
设计时按「SVG 永远是浅色」处理，不要指望深色适配。

---

## 六、真机验证缺口（重要）

真机验证工具链用 adb 驱动真机，但手机当前浏览器是 Quetta（**Blink 内核，
非微信 X5**）。因此：

**Layer A（全自动）能验证**：SMIL 语法错误、viewBox 错位、tspan 丢失、
单行规则遗漏、结构完整性、截图比对回归。

**Layer A 不能验证**：X5 独有行为——SMIL 事件时序、`foreignObject` 隔离规则、
tspan 文本度量、X5 触摸派发。

**Layer B（半自动，定稿前必跑）**：真实 MP 编辑器注入 → 人工点「预览」→
微信里查看。

调研文档 §八第 10 条原话：「大部分效果**必须在微信环境手机预览**才能验证」。
E2E 全绿 ≠ 微信里一定对。

---

## 七、插件职责边界

**做**：HTML → ProseMirror 正文；图片下载/上传到素材库；标题写入；SVG 净化；
CSS 内联化；合规检查与警告。

**按用户明确请求做的唯一例外**：网页「一键发布」入口（`plugin/page/bridge.js`）
在正文注入成功后，会替用户点一下底部的「保存为草稿」。这是**尽力而为**的附加动作
（找不到按钮 / 点不动只提示「正文已填入，自动存草稿未完成」，不影响注入结论），
并且只点保存类按钮——带「发表 / 群发 / 预览 / 发布 / 上线 / 提交 / 发送」字样的
一律不碰。细节见 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) §八·1「自动存草稿」。

**不做**（刻意不接管，属微信编辑器自身 pageAction）：

- 预览 / 发布 / 群发 / 历史版本
- 图片上传按钮的 DOM 交互（走内部 `filetransfer` 接口）
- 草稿保存 API、发布按钮流程（[`DOM_ANALYSIS.md`](DOM_ANALYSIS.md) §十 5 项待调研项；该文为历史记录）
- 转图、排版建议等生成侧之外的能力

**外部依赖与降级路径**：

| 依赖 | 失败表现 | 降级 |
| --- | --- | --- |
| `window.wx.data.t`（token） | 图片上传全部失败 | 微信改版需同步更新 `service-worker.js` 的 `uploadImageInMainWorld` |
| `chrome.tabs` + `mp.weixin.qq.com` 主机权限 | 一键导入不可用 | service worker 给出明确中文提示与解决步骤 |
| `file://` 授权 | content script 拿不到 chrome API | 本地图片上传才需要；导入 HTML 走面板文件选择器，不依赖 `file://` 页面 |

---

## 相关文档

- 组件参数契约与选型 → [`COMPONENT_SPEC.md`](COMPONENT_SPEC.md)
- 发布前检查器（能不能发、卡在哪） → [`PUBLISH_CHECK.md`](PUBLISH_CHECK.md)
- 白名单机器可读真相源 → `../shared/wechat-limits.json`
