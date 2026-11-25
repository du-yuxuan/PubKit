# 微信 SVG 白名单速查

> 写 spec 或新增组件时对着这张表自查。机器可读真相源是
> [`shared/wechat-limits.json`](../../../shared/wechat-limits.json)，
> 每条规则的成因与后果见 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md)。
> 本文只做速查，冲突时以后两者为准。

## 一、绝对禁用（微信直接过滤，无警告）

| 禁 | 连带后果 | 替代 |
| --- | --- | --- |
| `<script>` | 内容里没有 JS，一切交互只能靠 SMIL 声明式动画 | `<animate>` / `<animateTransform>` / `<animateMotion>` / `<set>` |
| `<style>` 块 / 外部 CSS | 样式必须内联 | 插件 `convertStylesToInline` 负责；body 内不要写 `<style>` |
| `<embed>` | 2021.6 起彻底禁用 | 无替代 |
| `<defs>` | 渐变、裁剪、滤镜、`<use>`、`mpath` 全部失效 | 渐变用多个 `<rect>` 叠色；图标复制路径 |
| `id` 属性 | 依赖 `url(#id)` 的引用全部失效 | 同上 |
| `class` 属性 | 微信正文里没有对应样式生效 | 样式内联 |
| `href` / `xlink:href` | SVG `<image>` 不可用 | 图片走 HTML `<img>`（放在 `<foreignObject>` 里）。**SVG 图形子元素**（`<rect>`/`<circle>`/`<path>`，无盒）上的 CSS `background-image` 不渲染——那种写法连 Chrome 都不渲染，别用；**根 `<svg>` 元素上的可以用**（replaced element 有盒，2026-11 实测：a1 279 处 / a2 33 处 / a5 8/8 / a6 37 处全部渲染，`image-card` 的 `carrier:'svg'` 就在用，见 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §3.9①） |
| ⚠️ **注入通道** | 产物含 `foreignObject` / SMIL 时，**必须**走官方 JSAPI 注入 | 回退到 `execCommand('insertHTML')` 会被微信的 schema 丢掉整棵 SVG。详见 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §3.4 |
| `xmlns:*` / `xlink:*` 前缀属性 | 被整体剥除 | 不要写 |
| `on*` 事件属性 | 等同内联 JS，被过滤 | `begin="click"` 等 SMIL 事件 |

**最容易被忽略的一条**：`<defs>` + `id` + `href` 三者同时被禁，
所以**渐变、裁剪路径、滤镜、symbol 复用这四项能力整体不存在**。
这是微信 SVG 与普通 SVG 最大的能力落差。

## 二、SMIL 动画白名单

| 元素 | 可动画的东西 | 说明 |
| --- | --- | --- |
| `<animate>` | `attributeName` ∈ `x` `y` `width` `height` `opacity` `d` `points` `stroke-width` `stroke-linecap` `stroke-dashoffset` `fill` | 数值属性动画 |
| `<set>` | `attributeName` = `visibility` | 单次切换可见性 |
| `<animateTransform>` | `attributeName` 恒为 `transform`；变换种类写在 **`type`**：`translate` `scale` `rotate` `skewX` `skewY` | 轮播 / 滑帧主用 `translate` |
| `<animateMotion>` | 不用 `attributeName`，轨迹写在 **`path`** 上 | — |

> 调研文档 §三 那张表的列名叫「可用 attributeName」，对后两个元素是**表述不精确**：
> `animateTransform` 的可动画维度在 `type`，`animateMotion` 在 `path`。
> 照抄列名把 `translate` 当成 `attributeName`，会让每一行合法轮播都被判违规。
> `lib/validate.js` 检查⑫ 按元素语义分开判。

### 事件与状态

| 属性 | 取值 | 用途 |
| --- | --- | --- |
| `begin` | `click` `dblclick` `mousedown` `touchstart`，可加延迟后缀如 `click+0.8s` | 触发 |
| `fill` | `freeze` | 动画结束保持终态（展开后不收回） |
| `restart` | `never` / `always` | `never` 一次性揭示；`always` 每次点击重跑 |
| `calcMode` | `discrete` / `spline` | `discrete` 精确跳帧（轮播）；`spline` 必须同时给 `keySplines`，否则浏览器丢掉整条缓动声明 |

**`width` / `height` + `repeatCount="indefinite"` 在 2022.3 后循环失效**
（保存时被改成 `undefined`）。有限次数循环不受影响。高度展开用有限次数 + `fill="freeze"`。

### keyTimes 段数（最易做错的一处）

SMIL 规定 `values.length === keyTimes.length`，且 `discrete` 下第 `j` 个值只作用于
`[keyTimes[j], keyTimes[j+1])`，所以 **N 帧就要 N 段 keyTimes**（`0; 1/N; …; (N-1)/N`），
不是 N+1 段。多出的那一段落在 `t=1` 没有区间可占，圆点会与当前帧错位。
帧动画与指示器圆点**必须共享同一个 `dur`**。

`lib/primitives.js` 的 `keyTimesFor(count)` 按此现算，`indicatorDots` 传了不符段数的
keyTimes 会直接抛错；`fmtSec` 把 `3*1.2` 这类浮点尾差（`3.5999999999999996`）收成 `3.6s`。

### `begin="click"` 只认**祖先链**（2026-10-28 实测，两轮踩过）

点目标时事件沿祖先链上溯，命中的是**祖先**的动画；
**兄弟**元素的动画不会被触发。

两次踩坑：
1. `<animate>` 写在热区 rect **内部** → 动画的是 rect 自己，
   而 rect 是透明热区，画面一动不动。
2. `<animate>` 写在遮罩 rect 内部，而点击目标是**独立的 foreignObject**
   （不在 rect 的后代链上）→ 点它不触发遮罩动画。

→ **动画必须写在点击目标的祖先上**。本项目用 `<g>` 承载，
`<animate>` 作为 `<g>` 的子元素，点击 `<g>` 后代（含 `<g>` 内的 rect）时命中它。


### `<animate>` 作用于自己的父元素（2026-10 实测踩过）

SMIL 的 `<animate>` 改的是**它的父元素**的属性，不是「上一层的某个兄弟」。
把 `<animate>` 直接输出成 `<svg>` 的直接子元素，被动画的就是整个 `<svg>` 根——
点击后表现为「整块消失」，而被想动的那一层 opacity 恒为 1。

想让某一层动，就得把 `<animate>` 放进那一层里（本项目用 `<g>` 承载，
`<g>` 不在禁用清单里）。点击热区也要放进同一个 `<g>`，点击事件才能命中它。

这条坑配合下面的段数不匹配，会让动画**双重静默失效**：不报错、不降级、就是不动。
单元测试光断言「字符串里有 `attributeName="opacity"`」抓不到，
必须靠真实点击断言（`tests/e2e/verify12.js`）。

### 段数不匹配会让整条动画静默失效

`values` / `keyTimes` / `keySplines` 三者段数必须自洽：
`values.length === keyTimes.length`，且 `keySplines` 段数 = `keyTimes` 段数 − 1。

段数对不上时浏览器**不报错、不降级**，而是让整条动画彻底不动。
本项目统一用 3 / 3 / 2 段（起点、缓动起点、终点）。

## 三、样式禁区

| 写法 | 后果 | 替代 |
| --- | --- | --- |
| `width="100%"` | 被忽略，按 viewBox 1:1 渲染 | 写死像素宽 |
| `max-width`（非 `none`） | 被忽略 | 写死像素宽。**例外**：`max-width:none !important` 是抵消微信注入约束的正确写法，校验器特判不报 |
| `margin-left` 负值 | 被抹去 | `transform: translate` 或重算布局 |
| `margin` 简写里的负值 | 同样被抹去（简写会被拆成 longhand） | 让子块自己满宽 + padding，不要用负 margin 抵消父级 padding |
| `position` 无 flex 祖先 | `position` / `z-index` 不生效 | 祖先加 `display:flex` |
| `background:url("…")` | 地址被丢弃 | `url(…)`，单双引号都不加 |
| `@media` 断点 | 微信正文没有视口概念，内联后**所有分支都会生效** | 不要写断点，样式无条件内联 |
| 内联 style 总量 > 50000 字节 | 超预算时插件只剥 `<style>`、不应用规则 | 减少元素与样式量 |

## 四、必做项

| 项 | 要求 | 谁负责 |
| --- | --- | --- |
| `<tspan leaf="">` | `<text>` 内文字必须包进去，否则不渲染 | 生成侧 `primitives.textLeaf`；注入侧 `sanitizeSVG` 兜底 |
| `<span leaf="">` | **HTML 侧的行内内容（文字与 `<img>`）必须包进去**，否则样式大面积丢失 | 生成侧 `primitives.leafLine` / `leafImg`；`validate.js` ⑬ 列为错误级 |
| `<mp-style-type data-value="10000">` | 文末追加，全文只一份 | `render.js` 剥掉块内重复、末尾留一份 |
| `viewBox="0 0 677 …"` | 顶层宽 = svg 的 width 属性（677） | `validate.js` 检查⑥ |
| SVG 的 `width` 属性 | 写 **677**（微信正文容器宽），不是 750 | 微信的内容结构检测按 width 属性值判「溢出 / 居中不一致」 |
| SVG 的 `viewBox` 宽 | 必须**等于** svg 的 `width` 属性（都写 **677**） | 画布 1:1 才能让缩放比恒 1。旧规约「viewBox 750 + width 677」靠 0.9027 缩放，但**微信对 foreignObject 里的 HTML 不走 viewBox 缩放**（按 CSS px 直接渲染），750px 内容落进 677px 容器宽出 10.8%（真机两次反馈「展开时继续变大」） |
| SVG 的 `height` 属性 | 直接写坐标系数值，不超过 viewBox 高 | 画布 1:1 时 height 就是视口高度；超出 viewBox 会裁掉内容 |
| `foreignObject` | SVG 内嵌 HTML 的唯一方式，坐标写显式像素 | `primitives.foreignObject` |
| `outline:none` | Android 点击位移动画后会出现 focus 边框 | 注入侧 `sanitizeSVG` 给 SVG 后代注入（体积成本见 `docs/WECHAT_LIMITS.md` §四） |

## 五、做不到的事（别设计进 spec）

| 想要 | 现实 |
| --- | --- |
| 渐变 / 毛玻璃 / 滤镜 | 需要 `defs` + `id`，全禁 |
| SVG 内部的手指拖拽 | SVG 里没有滚动容器 |
| 真 3D 视差 | iOS 13 以下失效；`parallax` 组件未实现 |
| 正文外链交互 | 需已认证服务号 + 开通微信支付 |
| 深色模式适配 | 微信深色模式会跳过 SVG 叶子节点，按「SVG 永远浅色」设计 |
| 转图保交互 | 转图只拿到 `fill="freeze"` 静态终态 |

**手指拖拽本身是能做到的**——微信禁的是 `<script>`，不是浏览器原生横向滚动。
用 `overflow-x:scroll` + `scroll-snap-type:x mandatory` 纯 CSS 即可，见 `drag-carousel`。
