# 样式规则速查

> 生成侧写样式时的自查清单。规则背后「为什么」见
> [`references/wechat-svg-whitelist.md`](wechat-svg-whitelist.md) 与
> [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §三。
> 注入侧把 `<style>` 展平成内联的算法见 `plugin/content/content.js` 的
> `convertStylesToInline`（审计过程见 `级联审计记录`，历史记录）。

## 一、总原则

1. **一切样式内联**。微信剥掉 `<style>` 和 `<link>`，落在 `body` 里的 `<style>` 会被
   `validate.js` 判 error（`BANNED_ELEMENT`）。组件产物里一律写 `style="…"`。
2. **宽度分两侧看**。顶层 SVG `viewBox` 宽 = `width` 属性 = 677（svg 盒会被微信钳到正文框宽并缩放内容；`<svg>` 自身禁百分比 width）。**HTML 侧（section / img / foreignObject 子元素）用百分比**——微信的正文框只有 ~432px（设备相关）且 HTML 内容不会被钳到框宽，写死 677px 会被设备右缘裁掉一半（2026-10-31 真机反馈）。典型：drag-carousel 的「容器 100% → 帧 100% → 图 100%」三级链、reveal 的 foreignObject 100%。
3. **不依赖选择器**。`class` 被禁，组件生成的每一层都自带内联 style。
4. **不写 `@media`**。微信正文没有视口概念，断点内联后所有分支都会生效（检查⑪报 error）。

## 二、`url()` 与背景

| 写 | 结果 |
| --- | --- |
| `background-image:url(https://mmbiz.qpic.cn/a/640)` | ✅ 正确 |
| `background-image:url("https://…")` / `url('…')` | ❌ 地址被丢弃，校验报 `URL_QUOTED` |
| `background-size:cover;background-position:center;background-repeat:no-repeat` | ✅ `drag-carousel` 用它保证不变形 |
| `background-color` | ✅ 给一个不透明占位底色，图片没加载时不会出现空白块 |

注入侧 `sanitizeSVG` 会把 SVG 后代里带引号的 `url()` 自动去引号；
`validate.js` 检查③ 对**全文**（含 HTML）报错，不要指望注入侧兜 HTML 部分。

### 内容一律用 HTML，SVG 只当动画层

**微信会把 SVG 的 `<text>` 提取出来按正文流渲染**（样式变成正文样式、内容脱离 SVG 定位），
**SVG 图形子元素**（`<rect>`/`<circle>`/`<path>`，无盒）上的 CSS `background-image` 连 Chrome 都不渲染**（截图采样中心像素 = 黑）；**根 `<svg>` 元素上的可以用**（replaced element 有盒，2026-11 实测：a1 279 处 / a2 33 处 / a5 8/8 / a6 37 处全部渲染，`image-card` 的 `carrier:'svg'` 就在用，见 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §3.9①）。
所以：内容（文字、图片）一律用 HTML 放在 `<foreignObject>` 里，SVG 只负责不承载内容的动画层。

### 行内内容必须包在 `<span leaf="">` 里（头号根因）

**微信正文是 ProseMirror，它的 schema 只承认 `leaf` span 承载行内内容。**
没被包住的文字退回**默认正文样式**（字号、行距、颜色全丢）；
没被包住的 `<img>` 被踢出容器、各自成为独立块 → 横向排布塌成竖排。

```html
<p style="margin:0"><span leaf="">这一行文字</span></p>
<span leaf=""><img src="…" style="display:block;width:750px;height:500px"/></span>
```

组件侧用 `primitives.leafLine` / `leafImg`，不要手写。
`validate.js` ⑬ 把它列为**错误级**（`NO_LEAF_SPAN`）。

> 注意与 SVG 的 `<tspan leaf="">` 是**两套东西**：前者管 HTML 侧行内内容，
> 后者管 SVG 内 `<text>` 的文字。两者都要用。

### 需要「一层盖住另一层」时：两层都放在**同一个坐标系**里

**微信把 `<foreignObject>` 里的 HTML 提到 SVG 图层之外、按正文流渲染。**

于是：

| 写 | 结果 |
| --- | --- |
| 内容放 `<foreignObject>`，遮盖用 SVG `<rect>` | ❌ 变成正文流里的先后顺序，两层都显示，SVG 图层遮不住 |
| 顶层 `<g>` 的 opacity 动画，内容在 `<foreignObject>` 里 | ❌ 动画只作用于 SVG 图形，管不到被摘出去的 HTML，点击无反应 |
| 内容用 HTML 写在 SVG 外面，SVG 只当遮盖层 | ⚠️ 能用，但 **HTML 用真实 px、SVG 按 750 画布缩放**，比例差一倍 → 文字横向溢出、层位错乱 |
| **两层都是纯 SVG**（`<rect>` + `<text>`） | ✅ 单位统一，比例天然一致 |

`reveal`（点击展开）与 `card-flip`（翻牌）都依赖遮盖，因此都用纯 SVG。

**纯 SVG 的两个关键机制**（实测踩出来的）：

1. `<animate>` 作用于**自己的父元素**——写在 `<rect>` 内部时，动画的就是这个 rect
   自己。于是「让目标元素自己当点击热区」是可行的：点击命中与动画归属是同一件事。
2. `begin="click"` 只对**祖先链**上的元素生效，**兄弟**元素的 animate 不会被触发。

**`viewBox` / `height` / `preserveAspectRatio` 必须配对**：

```xml
<svg viewBox="0 0 677 478" width="677" height="158" preserveAspectRatio="xMidYMin slice">
```

`viewBox` 高 = 展开后高度、`height` 属性 = 折叠时高度、`slice` = 按 1:1 渲染并裁切。
若 viewBox 高与 height 成比例不同、又不写 slice，SVG 会按 `meet` 等比缩放居中——
实测窄 viewBox 只渲染出中间一条，点击热区错位、点不动。
（2026-10-30 起画布 1:1：viewBox 宽 = width = 677。此前示例是 750 宽。）

> Chrome 里 `foreignObject` 确实参与 SVG 图层树，所以本地点击断言一直是绿的。
> **结构测试的绿灯不等于目标环境可用**——这类问题只有真机能暴露。

> 仍然保留 `<foreignObject>` 的场景：内容只需要「显示出来」、不需要「被遮挡」时
> （例如轮播里的图片），`foreignObject` 仍然可用。

即使不分层，`<foreignObject>` **自身**的 style 也不参与生效
（写在它上面的 `background-color` 会被丢弃）——底色要么写在内层 HTML，
要么干脆写成 `<rect>` 的 `fill`。

详见 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §3.5 与 §3.6。

### 微信**明确不支持**的能力（用了等于没写）

来自官方排版 skill `gzh-design` 的确定性校验器（`scripts/validate_gzh_html.py`），
本仓库逐条真机验证过：

| 能力 | 后果 | 替代 |
| --- | --- | --- |
| **`float`** | 丢弃 → 帧退化成块级堆叠 → **横向滑动失效、图片竖排** | `display:inline-block` + `vertical-align:top` |
| `position:fixed/absolute/sticky` | 丢弃 → 错层覆盖失效 | `margin-top` 负边距或 SVG 图层 |
| `<div>` | 被改写 | 只用 `<section>` |
| `display:grid` | 丢弃 | `display:flex` |
| `@media` / `@keyframes` / `var(--x)` | 丢弃 | 无 / 写死值 |

> **`float` 这条最坑**：2026-10 真机报「滑动失效、图片竖排」，
> 第一版用 `display:flex` + `flex:0 0 33.3333%`（flex-basis 百分比可能被丢弃 →
> 帧宽塌陷 → 竖排），第二版「改用 float」——**方向反了，float 恰是不支持的**。
> 第三版照官方组件写法才收敛。

## 三、布局

| 场景 | 写法 |
| --- | --- |
| 横向滚动图册 | 外层 `overflow-x:scroll;-webkit-overflow-scrolling:touch;white-space:nowrap;scroll-snap-type:x mandatory;width:100%`；**每帧直接是外层子元素**，`display:inline-block;white-space:normal;vertical-align:top;width:100%`，帧内图 `width:100%;height:auto`（2026-10-31 起的三级百分比链：容器 100% → 帧 100% → 图 100%，见本节总原则 2）；`scroll-snap-align:start`（不用 `center`——正文容器两侧有内边距，center 会让首帧偏出半帧） |
| 抵消微信注入的宽度约束 | `max-width:none !important`（`max-width` 具体值会被忽略且报 `MAX_WIDTH`，`none` 是合法例外） |
| 隐藏滚动条 | `scrollbar-width:none;-ms-overflow-style:none` 内联；**不要**用 `::-webkit-scrollbar` 伪元素（需要 `<style>`，会被剥） |
| 需要 `position` / `z-index` | 祖先必须 `display:flex`，否则不生效（检查④报 `POSITION_NO_FLEX`） |
| 负位移 | 用 `transform:translate(…)`，不要 `margin-left:-…`（会被抹去） |
| 老 iOS 惯性滚动 | `-webkit-overflow-scrolling:touch` |

SVG 内元素一律显式写 `x` / `y` / `width` / `height` 像素坐标，不要依赖 viewBox 自动缩放；
`foreignObject` 里放 HTML 时同样给外层尺寸，内层 HTML 用普通 CSS 即可（它按正文渲染，不按 SVG 渲染）。

## 四、字号与排版（移动端 750 宽画布）

| 元素 | 建议 | 来源 |
| --- | --- | --- |
| 正文 | `26–32px`，`line-height:1.6–1.8` | 仓库示例 `examples/*.json` 用 26 / 28 / 30 / 32px |
| 封面标语 | `30–32px`，居中 | `examples/interactive.json` |
| 内边距 | `24px` 左右 | 同上 |
| 字体 | 交给微信默认字体，不要写 `font-family` 依赖自定义字体（外链字体不可用） | — |

以上字号来自仓库自带示例，是**经验值，不是微信硬规定**。

## 五、动画相关样式

| 写 | 说明 |
| --- | --- |
| `opacity` 从 1 到 0 | 揭示类动画最稳的属性，白名单内 |
| `transform` 动画 | 只经 `<animateTransform type="translate|scale|rotate|skewX|skewY">` |
| `visibility` 切换 | 只经 `<set attributeName="visibility">` |
| 高度展开 | `height` 动画必须有限次数 + `fill="freeze"`，**不要** `repeatCount="indefinite"` |
| 缓动 | `calcMode="spline"` 必须配 `keySplines`；`reveal` 用 `keyTimes="0;0.0025;1"` 让缓动真正可见 |
| 段数对齐 | `values` / `keyTimes` / `keySplines` 三者段数必须自洽（3 / 3 / 2）；对不上整条动画静默失效 |
| 动画归属 | `<animate>` 作用于**自己的父元素**；要动某一层就把 `<animate>` 放进那一层（用 `<g>` 承载） |

## 六、体积

- 内联 style 总字节 ≤ **50000**（`shared/wechat-limits.json` 的 `limits.styleBudgetChars`），
  超出时注入侧只剥 `<style>` 不应用规则，生成期检查⑩ 报 `STYLE_BUDGET`
- 注入侧给每个 SVG 后代加 `style="outline:none"`（修 Android 点击边框），一个 152 元素的轮播约多 4.5KB；
  体积吃紧时优先**减少元素数**，不要动这条规则
- 实测参考：一个 3 帧图册 + 一个 reveal ≈ 160 字节内联样式，离预算极远；大头通常来自手写复杂样式表

## 七、注入时会被插件改写的地方（写之前就知道）

| 插件行为 | 影响 |
| --- | --- |
| `<style>` 展平为 inline | `@media` / `@supports` 内部规则被**无条件应用**；简写展开成 longhand（`margin`/`padding`/`inset`/`border-*`/`overflow`/`gap`/`place-*` 已覆盖，`flex`/`grid*`/`background`/`font`/`animation`/`transition`/`text-shadow`/`box-shadow`/`border-radius` **不展开**） |
| `sanitizeSVG` 净化 | SVG 内 `id`/`class`/`href`/`xlink:*`/`xmlns:*` 被剥；`<defs>` 等被删；`<text>` 裸文本自动包 `tspan leaf`；SVG 后代补 `outline:none`；`foreignObject` 内的 HTML **不动**（含 `<span leaf="">` 包裹） |
| 图片处理 | mmbiz 图跳过；dataURL 与外链图上传素材库；上传失败的 `<img>` 在注入时被移除（其余内容保留）。**分类与 URL 替换都同时认 `<img src>` 与 `background-image:url(…)`**——skill 生成的图全在 background-image 里，只扫 `<img>` 会导致图从不被上传 |
| `mp-style-type` | 渲染层保证全文只一份，位于末尾 |

所以要「写一次，处处一致」，最稳的做法是**生成侧就输出内联 longhand**，别指望注入侧做复杂裁决。

## 八、26 个组件的角色化配方

### 八.0 怎么读这一章

**这一章只写角色，不写值。** 一个组件该用什么颜色、多大字号、多少间距，答案永远是
「`color.paper.bg` / `type.lead.size` / `space.xl`」这种**角色名**，不是具体数值。
值只有一个地方能查——[`../lib/tokens.js`](../lib/tokens.js)。
理由见该文件头：同一语义在 26 个组件里必须落成同一个值；写死一个字面量，改主题时
它就不跟着变，而且 `tests/t_tokens_guard.js` 会当场报红。

三条例外，写在这里以免被误判成「漏了」：

| 例外 | 原因 |
| --- | --- |
| `ghost-links` / `tap-slider` 不引 `tokens.js` | 前者产出隐形热区（没有色值/字号/间距可归口），后者是 `tap-switch` 的薄包装（视觉值全来自被包装组件）。**不是漏了**，见 内部令牌对照文档（未随公开导出提供） §四 |
| `clip-reveal` / `dismiss-overlay` 里的 `font-size:0` | 归零技巧：把内层行盒从排版里摘掉，让裁剪窗按纯几何工作。不是字号阶 |
| `layout-box` 的 `gap` prop | 它是**容器宽度的百分比**（0–20），不是 px 间距阶。硬套 `space.*` 会把它变成 px |

**配方是按源码校对的，不是按分类推演的。** 每条都对着组件源码里
`props.x === undefined ? T.* : props.x` 那几行抄下来的。凡是「按机制推演觉得该用 A 角色、
实际用的是 B 角色」的地方，该条下面有一行 `差异：` 说明原因——那种地方通常正是
某个真机反馈逼出来的，不要凭直觉改回去。

### 八.1 滑动图册（原生横滚 / 自动播放 / 点指示器切帧）

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `drag-carousel` | 帧兜底 `color.placeholder`（`im.bg` 覆盖） | — 纯图 | 帧内由 props 给 | 无（不设圆角） | 无 SMIL——原生 `overflow-x:scroll` |
| `swipe-gallery` | 指示器圆点 `color.media`（`dotColor` 覆盖） | — 纯图 | 帧内由 props 给 | 无（不设圆角） | `motion.pace.carousel`（每帧秒数） |
| `auto-carousel` | 指示器圆点 `color.media` | — 纯图 | 帧内由 props 给 | 无（不设圆角） | `motion.pace.carousel` |
| `snap-gallery` | 画布/滑帧兜底 `color.placeholder` | — 纯图 | 帧内由 props 给 | 无（不设圆角） | 走带 `motion.pace.carousel` 档（`perFrame`） |
| `tap-slider` | 全部来自 `tap-switch` | 同 `tap-switch` | 同 `tap-switch` | 同 `tap-switch` | 同 `tap-switch`（`motion.dur.switch`） |

**契约（不是审美，别顺手改）**：四个图册的**指示圆点必须住在帧层内**（每层恰一枚、
自身 `opacity:1`、`pointer-events:none`、排在热区**之后**）。独立的一行圆点 `<g>`
在微信里点不动——这是 P0 级回归，`tests/t_skill_components.js` 与
`tests/e2e/verify15.js` 都在守。

**差异**：`snap-gallery` 的拼缝用的是 `-0.33vw` 字面量，不是
`article.seamPx` / `article.seam` 角色。登记为待办（见 §九）。

### 八.2 点击切换（同层叠放 + 热区）

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `tap-switch` | 帧兜底 `color.placeholder`；文字项底 `color.paper.bg`、字 `color.paper.ink`；圆点 `color.media` | `type.lead` | 项内行距 `space.sm`；圆点几何 `article.dot.r` / `article.dot.gap` | 无（不设圆角） | `motion.dur.switch` |

**契约**：每帧一个 `<g>`，`begin="click"` 的 opacity 动画与该层的热区**同层**——
SMIL 只认祖先链，动画挪到兄弟层就点不动。热区宽度 = 画布宽 ÷ 项数、x 严格不重叠。
圆点在帧层内且 `pointer-events:none`（点圆点穿透到同层热区）。

**差异**：项内行距在 `tap-switch` 里仍是裸字面量（与 `space.sm` 同值），未归口。
登记为待办（见 §九）。

### 八.3 揭晓展开（容器变高 / 揭开）

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `reveal` | 封面 `color.night.bg` + `color.night.ink`；正文 `color.paper.bg` + `color.paper.ink` | 封面 `type.lead`、正文 `type.para` | 封面内边距 `space.xl`；正文行距 `space.sm` | 无（不设圆角） | `motion.dur.expand`（慢展签名值）+ `motion.curve.inOut` |
| `nested-reveal` | 全交给内层/外层 `reveal` | 封面 `type.lead` | 内边距 `space.xl` | 无（不设圆角） | 同 `reveal` |
| `door-reveal` | 底图占位 `color.placeholder` | — 纯图 | — | 无（不设圆角） | `motion.curve.inOut`；`dur` 是 props（默认见源码，**不在** token 内） |
| `clip-reveal` | 占位 `color.placeholder` | — 纯图 | 拼缝 `article.seamPx` | 无（不设圆角） | `motion.dur.open` + `motion.curve.inOut`；灭区 `motion.pace.banish` |

**契约**：`reveal` 的正文 `bodySize` **冻结**在 `type.para`——四轮真机反馈调校史，
`nested-reveal` 的高度契约按它算，不许「归阶」成别的档。
`spacer-collapse` 的 `display:block`（在 §八.9）与 `reveal` 同属「盒子高度就是语义」的一族。

**差异**：`door-reveal` 的滑走时长是 props 默认值（不在 `motion.dur.*` 里）。
它的交互节奏和 `motion.dur.switch` 不是一回事（门板滑走 vs UI 反馈），
所以当初没有强行并档。登记为待办（见 §九）。

### 八.4 翻牌与弹出

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `card-flip` | 正面 `color.night.bg` + `color.night.ink`；背面 `color.paper.bg` + `color.paper.ink` | 正面 `type.title`、背面 `type.lead` | 内边距 `space['2xl']`；背面行距 `space.sm` | 无（不设圆角） | `motion.dur.switch` + `motion.curve.inOut` |
| `popup-card` | 封面 `color.night.bg` + `color.night.ink`；弹窗 `color.paper.bg` + `color.paper.ink`；热区填充 `color.media` | 封面 `type.title`、弹窗 `type.lead` | 内边距 `space['2xl']`；行距 `space.sm` | 无（不设圆角） | `motion.dur.switch` + `motion.curve.inOut` |

**契约**：两者都是**纯 SVG**（遮盖/翻面必须同坐标系，见 §二「需要一层盖住另一层时」）。
`popup-card` 的返回热区铺满，且**自带 `width`/`height` → 0 的子动画**——`opacity`
淡到 0 的元素在微信里**仍然挡住点击**，所以热区必须连尺寸一起归零，不能只淡出。

**差异**：两组的「行距」用的是 `space.sm` 而不是某个 `type.*.leading` 派生值——
因为这里是**多行 SVG `<text>`**，行距必须落成像素整数（`P.centeredTextLines` 的 `gap`），
用 `leading` 倍数会在奇数行高上抖半像素。

### 八.5 图层、擦除与互斥切态

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `layer-reveal` | 项底 `color.paper.bg`、项字 `color.paper.ink`；图兜底 `color.placeholder`；热区填充 `color.media` | `type.lead` | 行距 `space.sm` | 无（不设圆角） | `motion.dur.switch` + `motion.curve.inOut` |
| `wipe-reveal` | 擦除层 `color.night.bg`；内容 `color.paper.bg` + `color.paper.ink`；图兜底 `color.placeholder` | `type.lead` | 内容行距（裸字面量，见差异） | 无（不设圆角） | `motion.dur.switch` + `motion.curve.inOut` |
| `zone-flip` | 全来自调用方 props（图/文字项） | — | — | 无（不设圆角） | `motion.pace.zoneFade`；轻摇 `P.floatLoop` → `article.float.amp`；灭区 `motion.pace.banish` |

**契约**：灭区有两条路，别混。`zone-flip` / `clip-reveal` / `dismiss-overlay` 走
`P.banishX`：把热区 `x → 10000`（超远位移 = 移出画布）。
`layer-reveal` / `popup-card` 走「热区自带 `width`/`height` → 0 的子动画」。
两条路都不是 `display:none`——微信不给它做动画。共同前提是：
**`opacity` 淡到 0 的元素仍然挡住点击**（opacity 不参与命中测试），所以只淡出等于没关。
`zone-flip` 的 `float` 是 **opt-in**，默认关；开了才吃 `article.float.amp`（±12.5 是
677 画布的 1.85%，与 a1 的 1080 画布 ±20 同比例）。

**差异**：`zone-flip` 自己不引色板角色——它的每一态颜色都由调用方给（`states[].bg/color`），
组件只负责机制。这是有意的：互斥翻牌的「态」是内容，不是组件审美。
`wipe-reveal` 的内容行距仍是裸字面量（与 `space.sm` 同值），未归口，见 §九。

### 八.6 序列帧、入场与自动动效

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `frame-anim` | 帧底 `color.paper.bg`、帧字 `color.paper.ink`；图兜底 `color.placeholder` | `type.lead` | 行距 `space.sm` | 无（不设圆角） | `perFrame` 是走带档（`article.walk.*` 是取值指导，不是硬绑定） |
| `motion-in` | 项底 `color.paper.bg`、项字 `color.paper.ink`；图兜底 `color.placeholder` | `type.lead` | 行距 `space.sm`；项间距 `space.xl` | 无（不设圆角） | `motion.stagger.item` + `motion.curve.inOut` |
| `auto-motion` | 深色面 `color.night.bg` + `color.night.ink`；图兜底 `color.placeholder` | `type.lead` | 行距 `space.sm` | 无（不设圆角） | `motion.dur.switch`（switch 类）/ 入场 `motion.curve.out` / 退场 `motion.curve.inOut` / 错峰 `motion.stagger.item` |
| `parallax-scroll` | 图层兜底 `color.placeholder` | — 纯图 | — | 无（不设圆角） | `motion.pace.parallax` + `motion.curve.inOut` |

**契约**：`motion-in` 的 `loop` 模式必须在循环边界前把 `opacity` 归 0（`repeatCount="indefinite"`
的边界会把值**跳**回第一帧，不归零就看得到闪一下复位）。
`auto-motion` 的 switch 类时间轴是 `淡出 dur / 停 0 共 hold / 淡回 cycle−dur−hold`，
`hold=0` 时给 `1e-6` 极小平台保 `keyTimes` 严格递增。

**差异**：`auto-motion` 是唯一默认走**深色面**的动效组件（其余同族走 `paper`）。
原因：它的 11 条需求（#105/#77/#339…）来自 a1/a6 的深色发布物料，深底上做
「缩/移/抖」才有发布会那味儿；换成浅底会看不出位移边界。

### 八.7 弹幕

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `danmaku` | 画布 `color.night.bg`；文字 `color.night.ink`；气泡底 `color.bubble` | `type.lead` | — | `radius.pill` | `motion.pace.danmaku` |

**契约**：气泡是**药丸**（`radius.pill`），它的圆角值在 token 表里是**字符串档**
（不是数字），所以拼进 style 时**别再 `+ 'px'`**——数字档才需要补单位。

### 八.8 图解卡与图卡

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `svg-card` | 卡底 `color.paper.bg`、标题/条目 `color.paper.ink`；图兜底 `color.placeholder` | 标题 `type.title`、条目 `type.item` | 内边距 `space['4xl']`、条目间距 `space.lg` | `radius.card` | `motion.pace.cardReveal`（逐条点亮，可 `loop`） |
| `image-card` | 图兜底 `color.placeholder` | — 纯图 | — | 无（不设圆角） | 无 SMIL（静态图块） |

**契约**：`image-card` 的 `carrier` 决定图的载体——`'svg'` 走**根 `<svg>` 的
`background-image`（可用）**，`'fo'` 走 `foreignObject` + 无子元素 `<section>`。
**不能**用 `<image href>`：注入侧 `sanitizeSVG` 会剥掉 SVG 元素上的 `href`。
`seam` 默认**关**——`article.seam` 只是推荐值，默认开有回归风险（见
内部令牌对照文档（未随公开导出提供） §三②）。

**差异**：`svg-card` 的卡底原本是独立一族「暖纸」色板，2026-11 并入 `paper`。
所以现在它在浅色正文里是近白而不是暖纸；想要暖纸，调用方 `bg` 传回去（props 没减）。

### 八.9 布局与工具

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `layout-box` | 图片说明 `color.paper.ink`、副说明 `color.paper.muted`；图兜底 `color.placeholder` | 说明 `type.item`、副说明 `type.hint` | 说明上边距 `space.sm`、副说明上边距 `space.xs` | 无（不设圆角） | 无 |
| `ghost-links` | **无**（隐形热区） | **无** | **无** | **无** | 无 |
| `spacer-collapse` | **无**（纯几何） | **无** | **无** | **无** | `motion.curve.collapse`（a1 效果 6 原参） |

**契约**：`spacer-collapse` 的根 `<svg>` 必须 `display:block`——`inline` 会在
`height` 打到 0 之后仍留一个 `line-height` 行盒（约一个正文字高的额外高度），版面收不干净。
`layout-box` 的静态布局要求 `columns === items.length`；5–6 项必须 `scroll:true`，
否则横向溢出或留空列。

**差异**：`ghost-links` 与 `spacer-collapse` 不引色板/字号/间距角色，是**结论**不是遗漏。
`spacer-collapse` 只归口了一条曲线（塌陷），因为它的语义是「盒子高度」，其余全是几何。

### 八.10 全屏浮层

| 组件 | 色板角色 | 字号阶 | 间距阶 | 圆角 | 动效 |
| --- | --- | --- | --- | --- | --- |
| `dismiss-overlay` | 底图占位 `color.placeholder` | — 纯图 | — | 无（不设圆角） | 放大 `motion.dur.grow`、渐隐 `motion.dur.switch`、左移延迟 `motion.dur.switch`、灭区 `motion.pace.banish` |

**契约（F1 修复后的形态，别再改回去）**：底图下沉到 `<g>` 里的 `foreignObject`
（`P.bgImageLayer`），**根 `<svg>` 只留 `background-color`、不再挂 `background-image`**；
渐隐 `opacity` 挂在**根 `<svg>`** 上而不是 `<g>` 上。理由有两条，都在
[`../../../docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) 与注入态审计里：
① `<g>` 的 opacity 在微信里管不到 `foreignObject` 里的 HTML；② 底图挂在根 svg 上时
退场后整篇正文仍被它盖住（P0，`内部设计记录（未随公开导出提供）` F1）。
`growPct` 必须满足 `viewH × growPct ≥ 文章 extent`，块高变了要重算。

## 九、配方校对的遗留待办（不要静默修）

这一轮（B3）只写文档、不动代码，所以下面五条**已确认**但**未修**的收口项登记在这里。
修的时候按 §六.0 的归阶容忍规则走，并且必须证明产物逐字节不变：

1. `tap-switch` 项内行距是裸 `8`（与 `space.sm` 同值）——B2 的冻结清单漏了它。
2. `wipe-reveal` 内容行距同上。
3. `snap-gallery` 的负 margin 拼缝是裸 `-0.33vw`，没走 `article.seam` /
   `article.seamPx` 角色（两者在 token 里已有推荐值）。
4. `door-reveal` 的滑走时长是 props 默认值，没进 `motion.dur.*`
   （它的语义与 `motion.dur.switch` 不同，并档要先论证节奏是否等价）。
5. `frame-anim` 的 `perFrame` 默认值没进 `article.walk.*` 档位
   （`article.walk.*` 目前登记为「取值指导」，不是消费方）。

以上五条都不影响产物字节，属于**写法归口**；`tests/t_tokens_guard.js` 的三条门
只覆盖色值 / 裸 keySplines / 裸 `font-size`，所以它们不会被测试拦住——这就是
为什么必须写在这里。
