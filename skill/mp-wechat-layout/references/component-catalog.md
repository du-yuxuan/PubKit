# 组件选型速查

> 26 个组件都在 `lib/render.js` 的 `REGISTRY` 里注册，`node cli.js components` 可列名字。
> 完整 props 契约、结构原理与边界见 [`docs/COMPONENT_SPEC.md`](../../../docs/COMPONENT_SPEC.md)，
> 本文是给它做减法后的速查表。
> **完整机器可读契约用 `node cli.js capabilities --json`**（每个组件的 props
> 名称/类型/必填/默认值/取值范围 + 可主题化 token 全表 + 块级保留键）。
> **每个组件的 props 都能被主题 / preset / overrides / style 覆盖**——
> 覆盖顺序、主题能改哪几个 token、错误码见 [`agent-freedom.md`](agent-freedom.md)。

## 一、先选型

| 想要的效果 | 用 | 为什么 |
| --- | --- | --- |
| **手指左右拖动**（正文层） | **`drag-carousel`** | 原生横向滚动 + `scroll-snap`，零 JS、零 SMIL，X5 / WKWebView 同样工作 |
| 多图自动翻页 | `swipe-gallery` | SMIL 模拟，嵌在 SVG 里也能用 |
| 多图无缝循环 | `auto-carousel` | 在 `swipe-gallery` 基础上多一段回卷 |
| 序列帧走带自播（10/12fps） | `auto-carousel`（`seamless:false`） | 走带 = 无交互轮播的特例：恰好 N 段 discrete translate，末段即末帧，播完归零重播 |
| **单层自动编排动效**（缩放 / 旋转 / 位移 / 抖动 / 盖章 / 限时 / 切层） | **`auto-motion`** | 9 个 effect 预设共用一套 SMIL 编时；switch 是「点击切到 B、A 淡出后停 hold 秒再淡回（淡回时长 = cycle − dur − hold）」，不是持久双向开关 |
| **标题/底图钉住 + 透明滑帧手滑**（共享画布轮播，a4 小米长图流 14 组在用） | **`snap-gallery`** | 第一帧不透明图进 `height:0` 壳当共享画布（不占文档流高度，seam 挂壳上），其余透明帧进 scroll-snap 横滚条、顶边落在壳底与画布同 y 同高叠上去；同组帧必须同 `ratio` |
| 点指示器手动切帧（图片） | `tap-slider` | 圆点住在帧层里，随当前帧点亮；每个圆点对应一个独立热区 |
| 点指示器切换**文字/混排** | `tap-switch` | 通用版，每项可以是文字、图片或 HTML |
| 长文折叠 / 点击展开 | `reveal` | 容器变高，下方内容被推下去 |
| 答题 / 渐隐揭晓 | `card-flip` | 正面层淡出，答案层透出来 |
| 逐层点击揭晓（一层层往外揭） | `layer-reveal` | N 层叠放，点一次揭掉当前层 |
| 逐条擦除揭晓（一条条擦开） | `wipe-reveal` | N 条不透明带，点一次擦一条 |
| 图解卡片：定时逐条点亮（**零点击**） | `svg-card` | 原生 SVG `<text>` + 共享时钟循环，读者往下滑自然看完，不用找地方点 |
| 通栏长图 / 全宽图块（图即正文） | `image-card` | 给一张图铺满正文框，比例或显高，负 margin 拼缝叠卡 |
| 尾部社媒行：图画好图标，盖一层隐形外链 | `ghost-links` | 底图 + 绝对坐标透明热区，点图标区域跳转（`opacity:0` 不阻止点击） |
| 图上热区切态（点哪切哪，N 态互斥） | `zone-flip` | N 态叠放 + 透明热区 `begin=click`，任意时刻只有目标态可见（前进切换；回退到更浅态受平台限制） |
| **点击展开长图**（折叠态露封面，缓缓把全图展开） | **`clip-reveal`** | 三层壳：裁剪窗 + 零高壳双图 + 扩张器（`width` 100%→expandPct% 超慢动画），内容是图不是 HTML |
| **全屏浮层点击退场**（盖住第一屏的动画卡，点一下 zoom+左移+淡出） | **`dismiss-overlay`** | 大负 `margin-top`（`-(growPct×viewH/viewW)×100%`，与 growPct 耦合自算）把卡拉到文章顶上，点击后 width 撑大 + opacity 渐隐 + `<g>` 左移三段编排 |
| 图片未加载完成时**锁滚动位置、防内容跳动**（编辑器排版工具手法，**读者不可见**，别当动效用） | **`spacer-collapse`** | 百万像素级 svg 先把版面撑开，加载后 0.3s 用 0.01s 把 height 打到 0 并冻结（a1 效果 6；唯一一个「价值是不跳」的组件） |
| 手指拖拽，但组件必须嵌在 SVG 内 | `tap-slider` / `tap-switch` | SVG 里没有滚动容器，拖拽做不到，只能点切 |

**默认从 `drag-carousel` 起手。** 只有「必须嵌在 SVG 内部、拿不到 HTML 滚动容器」时
才换 SMIL 几件套（`swipe-gallery` / `auto-carousel` / `tap-slider` / `tap-switch`）。

> 早期版本写过「微信禁 JS，所以没有 touch drag」，这是**错的**。微信禁的是 `<script>`，
> 不是浏览器原生能力。这条更正记在 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §四点五。

## 二、props 速查

### `drag-carousel` — 手指左右拖动（推荐）

```js
{ type: 'drag-carousel', images: [{src, alt}], snap: true, showScrollbar: false,
  snapStop: false, seamFix: null,
  direction: 'horizontal',   // 'horizontal' | 'vertical'
  framesPerView: 1,          // 一屏并排几帧（1–4，仅横向）
  peek: 0 }                  // 下一帧露出容器宽的百分之几（0–80，仅横向）
```

- `images` ≥ 2，否则抛错
- `snap` 默认 `true`（松手吸附整帧）；`showScrollbar` 默认 `false`
- `snapStop`（2026-11-02 新增）默认 `false`：`true` 时外层容器 style 加
  `scroll-snap-stop:always`——吸附到位后**禁止连滑多帧**（a1 的 scroll-snap 细节）
- `seamFix`（2026-11-02 新增）默认 `null`：传负 margin 值（如 `'-1px'`）时外层容器
  style 加 `margin-top:{seamFix}`——消灭图间白缝（a2 的 32 处 -1px 拼缝手法；语义同
  `image-card` 的 `seam` prop，同挂最外层参与 HTML 盒模型的元素）
- **两个 prop 默认全关 = 既有产物逐字节零变化**（本组件是真机验证过的老组件，
  verify9 / verify10 / verify15 的轮播断言是回归网）
- `direction`（2026-11-13 新增）默认 `'horizontal'`：`'vertical'` 时外层容器变成
  **固定视口高** `height` 的纵向滚动条（`overflow-y:scroll` + `scroll-snap-type:y`），
  每帧 block 满宽、图片 `object-fit:cover` 铺满一屏。**纵向必须显式给 `height`**
  （有限正数），缺了抛错
- `framesPerView`（2026-11-13 新增）默认 `1`：一屏并排几帧（1–4 的整数，仅横向）；
  帧宽 = `(100 − peek) / framesPerView` 百分比
- `peek`（2026-11-13 新增）默认 `0`：横向预感应，下一帧露出容器宽的百分之几
  （0–80，仅横向）；与 `framesPerView` 叠加时先按帧数均分、再从总量里留出 peek
- **纵向 + `framesPerView>1` / `peek>0` 抛错**（纵向一屏一帧，并排/露出下一帧没有
  语义）；三个新 prop 取默认值时产物与旧版**逐字节相同**
- 每帧可用 `bg` 指定占位底色（默认 `#f0f0f0`）
- **宽度链全部百分比**（容器 100% → 帧 100% → 图 100%;height:auto）——2026-10-31
  真机反馈「图片只能看到一半」后改的：微信正文框只有 ~432px（设备相关）且
  HTML 内容不会被钳到框宽，写死 677px 的帧会被设备右缘裁掉。`height` /
  `frameWidth` 参数保留接收但不再使用（帧高由图片比例决定）
- 图片走 HTML `<img>`，且**必须包在 `<span leaf="">` 里**（微信正文是 ProseMirror，
  只承认 leaf span 承载行内内容；不包的话 `<img>` 会被踢出滚动容器、各自成块，
  横向排布塌成竖排）。
  SVG **图形子元素**（`<rect>`/`<circle>`/`<path>`，无盒）上的 CSS `background-image` **连 Chrome 都不渲染**（中心像素 = 黑），真机表现是「图整块消失」，不可用；**根 `<svg>` 元素上的可以用**（replaced element 有盒，2026-11 实测：a1 279 处 / a2 33 处 / a5 8/8 / a6 37 处全部渲染，`image-card` 的 `carrier:'svg'` 就在用，见 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §3.9①）。

> **结构照官方排版 skill 的横向滚动组件写**（2026-10 真机收敛版）：
> 外层 `overflow-x:scroll;white-space:nowrap`，每帧 `display:inline-block;
> vertical-align:top;width:100%`，**不用 float、不用 flex-basis 百分比、
> 不用 position、不用 `<div>`**——这些微信都丢弃（float 被丢弃会让帧竖排）。
> 详见 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §3.1b。

### `swipe-gallery` — 自动播放图册

```js
{ type: 'swipe-gallery', images: [{src, alt}], height: 1000, perFrame: 1.2, showDots: true, dotColor: '#fff' }
```

- `images` ≥ 2；SMIL `animateTransform` 跳帧，帧与圆点共享 `dur = N × perFrame`
- `values` / `keyTimes` 都是 **N 段**

### `auto-carousel` — 无缝循环 / 走带（序列帧自播）

```js
{ type: 'auto-carousel', images: [{src, alt, href, target}], height: 1000, perFrame: 1.2, showDots: true, dotColor: '#fff' }
// 走带（10/12fps 序列帧，a1 效果 4 / a6 效果 ③ 复刻）：
{ type: 'auto-carousel', seamless: false, perFrame: 0.1, showDots: false, images: [18 张], height: 300 }
```

- 与 `swipe-gallery` 同源，`values` / `keyTimes` 是 **N+1 段**（末段回到起点）
- 圆点数仍是 N
- `images[i].href` / `images[i].target`（2026-11-13 新增）：**逐帧外链**。给了 `href`
  就在该帧的 `foreignObject` 内包一层撑满视口的 HTML `<a>`，整帧可点；`href` 必须
  非空字符串，`target` 缺省 `_blank`（空串 / null 不写该属性）。**锚点只在
  `foreignObject` 内**——插件 `sanitizeSVG` 会剥 SVG 侧的 id/class/href，绝不能在
  svg 图层上写 href。缺省（不带 href/target）时产物与旧版逐字节相同
- `seamless`（2026-11-01 新增）：默认 `true` = 上面的 N+1 段无缝回卷；`false` =
  **走带**，恰好 **N 段**（段数 = 帧数，末段即末帧），`indefinite` 循环到时自然
  归零重播。a1 点名的纪律：discrete 下 values 少一段，末帧永不显示且不报错
- `perFrame` 语义 = **每帧秒数**：走带按帧率取档——10fps 用 `0.1`（a1 八个实例）、
  12fps 用 `0.083`（a6 48 帧/4s）
- `showDots` 默认策略：帧数 ≤ 8 默认画、**> 8 默认关**（走带 18–42 帧画圆点没有
  意义）；显式传 `true` / `false` 永远尊重
- 与 a1/a6 走带原文的两处差异（记档，有意不复刻）：原文帧轨道步长 2000（a1 是 viewBox
  宽 800 的 2.5 倍、a6 是宽 1080 的 1.85 倍，离散跳帧下步长只影响轨道长度不影响观感），
  本项目步长 = 帧宽 677
  （轨道紧贴）；原文外层有「卡片底图 + inset 视口（fo x=79 y=345 + border-radius）」
  的窗口结构，本项目复刻取全幅紧贴轨道（窗口结构属 P2 锦上添花）

### `snap-gallery` — 共享画布轮播（height:0 壳 + 透明滑帧，a4 carousel 模式）

```js
{ type: 'snap-gallery', ratio: 1.161111,
  frames: [{src, alt, bg}, …],   // ≥ 2，第一帧 = 不透明画布，其余 = 透明滑帧
  snap: true, showScrollbar: false }
```

- **与另两种轮播的分工**：`drag-carousel` 是正文流 `<img>` 横滚（inline-block +
  `white-space:nowrap` 派，帧不透明、无共享画布，每帧各自一张完整的图）；`auto-carousel`
  是 SMIL 自动轮播（没有交互拖动）；本组件是「标题/画布钉住 + 透明滑帧手滑」的共享
  画布模式（flex 派，a4 原文同款）——**单张图做不到的结构**：标题/底图由画布提供
  且钉住不动，滑帧只画会变的那一部分（a4 原文 14 组在用）
- ★ 两条硬不变量（抛错，不静默）★：① `ratio` 必填且**同组所有帧同 ratio**
  （viewBox 高相同才叠得齐——a4 实测同组帧高完全相同）；帧内可覆盖但必须与顶层
  严格相等；② `frames` ≥ 2（少于 2 张没有「画布 + 滑帧」可分）
- **第一帧须不透明、其余须透明由调用方保证**（透明度是图片属性不是 spec 属性，
  组件不做强校验）。组件侧的兜底：画布帧 section 底色默认 `#f0f0f0`（占位），
  滑帧默认 `transparent`——不透明占位色会把透明 PNG 的透明区盖掉、画布透不出来
- 结构（a4 §2.5 实测机制，seam 挂零高壳——与 a4 原文的唯一差别见下）：外层零高壳
  `height:0px;line-height:0;margin-top:-0.33vw` 装第一帧
  （不透明 PNG → `P.svgBgCard` 根 svg background，占文档流高度 0）→ 横滚条
  （`display:flex;overflow-x:scroll;scroll-snap-type:x mandatory`，不带 margin）装
  其余帧（透明 PNG → `P.bgImageLayer` fo + section，顶边落在壳底 = 画布顶边，同 y
  同高叠上去）→ 滑帧内部强制 `margin-top:0`（a4 的 `-0vw`）
- 对齐机制（a4 §2.5 的同 y 同高，Chrome 实测 delta = 0）：seam（`-0.33vw`）挂在
  **零高壳**上——壳被顶上移一个 seam，画布 svg（无 margin）顶边就在壳顶；壳高写死
  `0px`，横滚条（无 margin）顶边落在壳底 = 壳顶，画布与第一个滑帧天然同 y 同高；
  滑帧 `line-height:0` 杀 baseline 间隙（a4 实测：`line-height:0` 时间隙 0，默认
  17px 容器里 9.75px）
- ★ seam 为什么不挂画布 svg（与 a4 原文的唯一结构差别）★：a4 把 `-0.33vw` 挂在
  画布 svg 与横滚条两处（它的画布 svg 是 inline，margin 不参与折叠）。本项目画布
  复用 `P.svgBgCard`（display:block），块级子元素的 margin-top 会与零高壳的 top
  margin **穿壳折叠**——Chrome 实测壳被顶上移一个 seam、横滚条自己的 seam 再叠
  一个，画布与滑帧错位整整一个 seam。两个候选修法实测：壳加 `display:flex` 挡
  折叠会把 786 高的画布压成 seam 高（否掉）；照 a4 手写 inline 画布能用但放弃
  svgBgCard。最终 seam 挂壳：壳的 margin 是普通兄弟折叠，画布与横滚条都不带
  margin-top，不依赖折叠语义（拼缝功能不变——壳被顶上移，画布与上一个块重叠
  0.33vw，a4 §3.4 的跨渲染器保险）
- **滑帧 svg 不写 width 属性**（a4 原文 76/76 都不写）：有 viewBox 而无显式
  尺寸时 svg 按内在比例定尺（盒宽 = 包含块宽，盒高随比例），画布与滑帧天然同高；
  写了 `width="677"` 反而会让帧比横滚条宽（滑帧在正文流里，不是被微信钳宽的顶层 svg）
- 滑帧壳用 `flex-shrink:0` 而非 a4 原文的 `flex:none`：计算值相同（0 0 auto），
  但 `"flex:"` 令牌会与 `min-width:100%` 一起误触 validate ④ 的
  FLEX_BASIS_PERCENT（判据分不清 flex-basis 百分比与 min-width 百分比）；
  横滚条同理**不写 width:100%**（块级 section 默认铺满包含块）
- `scroll-snap-align` 取 `start` 而非 a4 原文的 `center`：帧宽 = 容器宽时两者
  数学等价（吸附位都是 i·W，a4 §P2 自证），而本项目 `drag-carousel` 2026-10-30
  真机结论是 center 会让首帧偏出半帧——取 start 与既有组件一致
- 真机缺口：`min-width:100%` + flex 派帧宽在微信里的表现（a4 是已发布文章的证据，
  本项目实测过的是 inline-block 派）；滑帧 svg 无 width 属性依赖浏览器的 SVG
  内在比例规则。单体 `validate` 0 error 与全部契约由
  `tests/t_skill_components.js` 第 18 节钉住（11 条断言）

### `layout-box` — 等分布局盒（2–6 张图卡按等分列宽排一行）

```js
{ type: 'layout-box',
  items: [{ src, alt, bg, href, target, title, text }],  // 2–6 项
  columns: 2,               // 2–4；静态布局必须 = items.length（不传 = min(items.length, 4)）
  gap: 2,                   // 格间距（容器宽百分比，0–20）
  height: 220,              // 图片高度（px，必填有限正数）
  scroll: false,            // true = 容器内横向滚动 + 吸附
  snap: true,               // scroll 时吸附（不传时跟着 scroll 走）
  showScrollbar: false,
  caption: true }           // 是否渲染每格 title/text
```

- 结构：外层 `display:block;width:100%;white-space:nowrap`（`scroll:true` 时加
  `overflow-x:scroll` + `scroll-snap-type:x mandatory`）→ 每格
  `display:inline-block;vertical-align:top;white-space:normal;width:{cellPct}%`
  （最后一格不带 margin-right）→ 格内 `P.leafImg` 图片 + `P.leafLine` 标题/说明
- **等分公式**：`cellPct = (100 - gap × (columns - 1)) / columns`——单屏 columns 格
  加 (columns-1) 个 gap 恰好 100%；**不用 flex-basis / calc / float / position**
  （微信支持有缺口，见 `drag-carousel` 小节），靠 inline-block + nowrap 排一行
- ★ **静态 vs 横滑（列数契约）** ★：静态（默认 `scroll:false`）格子必须恰好排满
  一行且不滚动，所以 `columns` **必须等于 `items.length`**（不传 =
  `min(items.length, 4)`）；columns 上限 4，**5–6 项必须开 `scroll:true`** 或拆成
  多个 layout-box，否则抛错；静态下 `columns !== items.length` 也抛错（少列横向
  溢出、多列留空列）。横滑（`scroll:true`）列数 2–4、项数 2–6，`columns` 可以小于
  `items.length`（不传 = `min(items.length, 2)`），一行总宽超过 100% 的部分正是
  横向滚动的来源；scroll 模式产物形态与加入静态契约前逐字节相同
- `item.href` 存在时整格包在 HTML `<a href target>` 里（`display:inline-block`
  锚点，几何与普通格子一致）；`target` 缺省 `_blank`，空串/null 不写。**锚点在
  HTML 正文里、不在 SVG 图层上**——本组件纯 HTML，不受插件 `sanitizeSVG` 的 href
  剥除影响（与 auto-carousel 的 fo 内锚点同一条裁定）
- `items` 2–6 项（少于 2 / 多于 6 抛错），每项 `src` 必填非空字符串；`href` 给了
  必须非空字符串；`height` 必填有限正数；`gap` 0–20；`columns` 2–4 的整数
- demo 块用 `items:4, columns:2, gap:3, height:220, scroll:true`：4 项 > 2 列，
  静态模式会横向溢出，所以必须开 scroll

### `tap-slider` — 点指示器切帧

```js
{ type: 'tap-slider', images: [{src, alt}], height: 1000, transition: 0.4, dotColor: '#fff' }
```

- 热区用 `primitives.splitZones(N, 677)` 均分，整数区间、首尾相接、总和 677、互不重叠
- 热区垂直范围 `y = height-80`、高 80，覆盖圆点带
- **指示圆点住在各自帧层里**（2026-11-14 审计 F1 修复）：第 i 个圆点是第 i 个
  帧层的最后一个子元素，自身恒 `opacity:1`、`pointer-events:none`；可见性完全
  由该帧层已有的 `begin="click"` opacity 动画控制。初始只有第 0 层可见 → 只有
  第 0 个圆点；点第 i 个热区 → 第 i 层淡入 → 第 i 个圆点随之出现。帧层满幅且按
  文档序叠放，上层不透明内容会盖住下层的圆点，视觉上只剩当前帧的圆点。
  **不要**再把圆点画成独立的静态 `<g>` 行（旧实现恒亮第一个，且兄弟动画收不到
  点击，纯 SMIL 无法互斥点亮）
- 切帧动画用 **`values`（单值 + discrete）**，不用 `to`：
  调研文档与所有真机验证过的组件（`swipe-gallery` / `auto-carousel` / `card-flip`）
  一律用 `values`；微信的 SVG 引擎对 `animateTransform` 的 `to=` 支持不完整，
  2026-10-29 真机实测这个组件点不动，换成 `values` 后正常

### `reveal` — 点击展开（容器变高式）

```js
{ type: 'reveal', coverLines: ['封面'], bodyLines: ['正文'],
  dur: 3, easing: true, coverBg: '#12212b', bodyBg: '#f7f9fa' }
```

- `coverLines` / `bodyLines` 必填，**每行一句**（SVG `<text>` 不会自动换行）
- 也可给 `coverText` / `bodyText`（一段文字，组件按字数粗切）；旧的
  `coverHtml` / `bodyHtml` 保留兼容（剥标签后转文本行）
- `coverBg` / `bodyBg` 必须不透明，否则正文会透出来
- `easing: true` 时 `calcMode="spline"` + `keySplines="0 0 1 1;0.42 0 0.58 1"`，`restart="never"`
- `bounce: true` 时展开到位后往前冲一截（fullH×1.05）再落回终点（E2「点击-回弹-伸长」）。
  ⚠ 过冲会抬高 svg 最大高度，viewBox 高必须按峰值算，否则回弹那瞬缩放比跳变、内容放大
- 可选 `collapsedHeight` / `expandedHeight` 手动指定折叠/展开高度
- `bodySize` 默认 **16**（= `type.para.size`，冻结）：微信正文默认 15-16px，26px 会大一截
  （2026-10-29 真机反馈「字太大了」后调的；当时画布 750 还要乘 0.9027，现在 1:1 直接显示）

> **展开 = 长高，不是淡出。** 用户反馈过「展开应该是从上到下展开下面更多的内容，
> 而不是平铺」——淡出是平铺的，展开必须是**高度增长**：上方露出更多内容，
> 下方被推走。
>
> **内容是 HTML，装在 `<foreignObject>` 里**，SVG 只当动画层。折叠态靠
> **svg 视口裁切**（视口只有折叠高，正文压根不在视口里），展开靠 svg 变高。
>
> ★ reveal 的 svg **不写 viewBox、不写 preserveAspectRatio** ★（2026-10-31）
> 微信按默认 meet 算缩放比（不认 slice）：带 viewBox 时折叠态缩放比 =
> 折叠高/viewBox高 ≈ 0.38，展开态才回 1.0——真机原话「初始的太小了，
> 导致展开之后会变大」。无 viewBox → 用户单位 = CSS px → meet / slice /
> 微信的 CSS-px 渲染三种模型下都是 1:1，折叠与展开之间零跳变。
> （静态高度的组件照旧写 viewBox 677；这条只针对 height 动画的 svg。）
>
> 为什么内容是 HTML 而不是纯 SVG `<text>`（改过五轮）：纯 `<text>` 会被微信
> 提取成正文文字、丢富排版；「HTML + SVG 遮盖 + 负边距」则比例错位。
> 装在 foreignObject 里的 HTML 在正文区完整保留（DOM_ANALYSIS §5 实测）。
> 详见 [`docs/WECHAT_LIMITS.md`](../../../docs/WECHAT_LIMITS.md) §3.5。

### `card-flip` — 翻牌 / 点击显示答案

```js
// 单张
{ type: 'card-flip', frontLines: ['问题'], backLines: ['答案'], width: 677, height: 400 }
// 多张
{ type: 'card-flip', cards: [{ frontLines, backLines }], height: 300 }
```

- `frontLines` / `backLines` 必填，**每行一句**（SVG `<text>` 不会自动换行）
- 也可给 `frontText` / `backText`；旧的 `frontHtml` / `backHtml` 保留兼容
- ★ 正反面文字都是**原生 SVG `<text>`**，组件零 foreignObject ★（2026-10-31 真机反馈
  「翻牌卡片没有字」：viewBox svg 里 foreignObject 的 HTML 子元素在真机上被丢弃、
  或被同级的 SVG 图形盖住，只剩纯色块——截图证据是矩形渲染了、文字没渲染。
  参考文章 30 张卡 490 个 text 同款写法；「微信会把 SVG text 提取成正文」是
  execCommand 展平期的误判，已平反）
- 每张牌 = **答案层**（rect + text，始终铺着）+ **正面层**（`<g>` 包一条 opacity
  渐隐动画 + rect + text），垂直堆叠，第 i 张占 `[i*h, (i+1)*h)`
- ★ 文字必须传 `y: i*h` 偏移 ★（2026-10-31 实测）：不传则每张牌的文字都居中在
  画布顶部、互相重叠，点第一张牌命中第二张的字
- **动效是渐隐**（2026-10-29 起）：正面层整体 `opacity 1 → 0`（`values="1;1;0"`、
  `keyTimes="0;0.3;1"`，前 30% 停在不透明留一点确认感），答案自然透出来。
  旧实现是 `scaleX 1 → 0 → -1` 的翻面——侧立帧整张卡消失、且微信里负 scaleX
  会让文字镜像抖动，用户反馈「想要更美观的，比如只是渐隐」
- `cards` 与 `frontLines`+`backLines` 二选一；`width` 默认 677，`height` 为每张牌高度（默认 400），
  `dur` 默认 **0.4 秒**（= `motion.dur.switch`，渐隐不需要旧翻面的 6 秒慢节奏）。
  正面 `frontSize` 默认 30（`type.title.size`）/ 背面 `backSize` 默认 24（`type.lead.size`）

### `door-reveal` — 双开门揭晓

```js
{ type: 'door-reveal',
  src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',  // 底图（必填）
  leftSrc: null, rightSrc: null,   // 两扇门图；缺省 = src
  height: 500,                     // 画布高（必填有限正数）
  bg: '#f0f0f0', alt: '双开门揭晓',
  dur: 0.6,                        // 单扇门滑走时长（秒）
  easing: '0.42 0 0.58 1',         // 贝塞尔四值；false = linear
  trigger: 'click',                // click | dblclick | touchstart
  mode: 'independent' }            // 目前唯一模式
```

- 结构：根 svg（677×H）→ 全宽底图（`bgImageLayer`，先画）→ 左/右两扇门板 `<g>`
  （半宽 `foreignObject` 背景图层，整图尺寸 `background-size:677px Hpx` +
  `left center` / `right center` 各取原图一半；透明热区 rect + `begin="click"` 的
  `animateTransform`，左门 `to="-677 0"`、右门 `to="677 0"`）
- 每扇门占 **338.5**（677/2 故意保留小数：整数取整会让两扇门的拼缝错开 0.5px）
- ★ **两扇门必须各点一次**（`mode:'independent'`）★：SMIL 的 `begin="click"` 是
  事件目标语义（动画只监听自己父元素上的点击、沿祖先链冒泡），本项目又禁止写 id
  （插件剥 SVG 侧 id），所以没有「点 A 触发 B」的引用手段；兄弟 `<g>` 的动画互相
  看不见对方的点击。把两扇门包进一个 `<g>` 再挂动画也不行——动画作用于整组，两扇门
  会朝同一方向一起滑走。**不要**用 id + `begin="left.click"` 伪造单点双开：id 必被
  插件剥掉，编辑器里动画整条静默失效
- 热区 rect 放在被动画的 `<g>` 内：点 rect 命中 `<g>` 上的动画，门滑走时热区跟着
  移出画布；`restart="never"` 保证跑完不再接受重触发
- `src` / `height` 必填；`leftSrc` / `rightSrc` 缺省 = `src`；`dur` 有限正秒数
  （0 会让 SMIL 忽略整条动画）；`easing` 非空字符串或 `false`；`mode` 只接受
  `'independent'`，其它值抛错
- 与 `reveal`（容器长高）/ `card-flip`（正面淡出）的分工：本组件是「两扇门各向
  左右滑出」的揭晓形态

### `tap-switch` — 点击切换任意内容

```js
{ type: 'tap-switch',
  items: [{ lines: ['选项一'], bg: '#eef' }, { src, alt, bg }, { html: '<p>…</p>' }],
  height: 600, transition: 0.4, dotColor: '#fff' }
```

- `items` ≥ 2，否则抛错；每项三种写法（按优先级）：`html` / `src`（一张图）/ `lines`（纯文字）
- 机制与 `tap-slider` 完全相同（`tap-slider` 现在就是它的图片简写）：**帧层叠放**——
  每帧一个 `<g>`（内容 + 本帧的一条 opacity 触发动画 + 本帧的底部热区 + 本帧的
  指示圆点），靠 SMIL 的祖先链规则做到「点第 i 个热区只切到第 i 帧」
- 指示圆点住在各自帧层里、自身恒 `opacity:1`，跟着该帧层的 opacity 动画一起
  显现（2026-11-14 审计 F2 修复；机制与 `tap-slider` 同源，详见上一节）。
  ⚠ 残余限制：如果某帧内容本身透明（`bg:'transparent'` 或 html 帧不带底色），
  下层圆点可能从透明区域透出；图片帧 / 文字帧默认都有不透明底色
- ★ 切帧动画用 `values`，不用 `to` ★：微信的 SVG 引擎对 `animateTransform` 的
  `to=` 支持不完整，2026-10-29 真机实测用 `to` 时完全点不动

### `layer-reveal` — 逐层点击揭晓

```js
{ type: 'layer-reveal', height: 400, dur: 0.5,
  layers: [{ lines: ['第一层'], bg: '#12212b', color: '#fff' }, { lines: ['第二层'], bg: '#cfe3ff' }] }
```

- `layers` ≥ 2，否则抛错；每层写法同 `tap-switch` 的项（`lines` / `src` / `html`）
- **层的绘制顺序是反的**：`layers[N-1]` 画在最底，`layers[0]` 画在最上
  → 初始看到第一层，点一次揭第二层，以此类推
- 每层 = 一个 `<g>`：内容 + 淡出动画（`opacity 1→0`）+ 位移动画（`translate 0 → -层高`）
  + 铺满的热区 rect（自带 `height`/`width` → 0 的子动画）
- ★ 为什么热区要「缩成 0」★：`opacity` 淡到 0 的元素**仍然挡住点击**（opacity 不影响
  命中测试），不把热区失效掉，淡掉的那层会继续吞掉下一层的点击
- 最后一层不带动画也不带热区（没有下一层可揭）

### `wipe-reveal` — 逐条擦除揭晓

```js
{ type: 'wipe-reveal', bands: 3, height: 600, cover: '#12212b', dur: 0.5,
  content: { lines: ['擦开后看到的内容'], bg: '#f7f9fa' } }
```

- `bands` ≥ 1；内容层在最底层，上面盖 `bands` 条不透明带子
- 每条带子是一个 `<rect>`，`<animate attributeName="height">` 是它的**直接子元素**
  （调研 §五#2 的原生写法）——点哪条擦哪条，不需要额外热区
- 带子的 y/height 用 `splitZones` 分配，首尾相接、总和恰为内容高 → 天然不重叠（§八#5）
- ★ 只能「从下往上擦」★：实测 SMIL 里 `<rect>` 上**只有 height / width 能被动画**，
  `x`/`y` 动画写了静默失败。想从上往下擦，就改成「一层盖整块、点一次 height 归零」

### `frame-anim` — 序列帧动画（GIF 替代）

```js
{ type: 'frame-anim', height: 600, perFrame: 0.5, loop: true,
  frames: [{ src, alt, bg }, { lines: ['文字帧'], bg: '#eef' }, { html: '<p>…</p>' }] }
```

- `frames` ≥ 2，否则抛错；每帧写法同 `tap-switch` 的项（`lines` / `src` / `html`）
- ★ 结构是「帧带 + 一条 animateTransform 跳帧」★：N 帧横着排开（第 i 帧在
  `x = i×677`），整条帧带挂在**一个 `<g>`** 里，那条 `<g>` 上挂**唯一一条**
  `<animateTransform type="translate">`（`values` 逐帧给偏移、`keyTimes` 均分 N 段、
  `calcMode="discrete"`、`dur = N×perFrame`、`repeatCount="indefinite"`），
  **靠 svg 的 `overflow:hidden` 把视口外的帧裁掉**——初始停在 identity（第 0 帧）
- ★ 不要再写「每帧一条 opacity 动画 + base opacity="0"」 ★：那是旧机制，
  `begin="click"` 时实测坏掉（点击只命中顶帧的子树 → 其余帧永远等不到点击 →
  整块变白）。新结构**不需要**任何一帧写 base `opacity="0"`
- ★ values / keyTimes **各恰等于帧数** ★：`discrete` 下值 k 管辖
  `[keyTimes[k], keyTimes[k+1])`，写成 N−1 段的话末帧永远走不到、且不报错
  （实测 4 帧动画有 1/4 的时间全黑）
- `begin` 默认 `'0s'`（自动播放）；给 `'click'` 就是「点一下才开始」
- 为什么用序列帧代替 GIF：微信会压缩降质 GIF，而序列帧是普通 `<img>`，不被压

### `popup-card` — 弹出海报 / 点击返回

```js
{ type: 'popup-card', height: 800, dur: 0.5,
  coverLines: ['点我弹出'], popupLines: ['海报内容', '点一下返回'] }
```

- `coverLines` 必填（封面层是点击热区）；`popupLines` 可空（纯图海报）
- 结构是**嵌套两层 `<g>`**：外层 P 管「弹出」（opacity 0→1），内层 Q 管「返回」
  （opacity 1→0）。两个热区分放在 P 内/Q 外 与 Q 内，靠 SMIL 的祖先链规则
  实现「点触发热区只弹出、点返回热区只收回」
- ★ 外层 P 必须写 base `opacity="0"` ★：`begin="click"` 在点击前不产生值，
  不写基值的话弹窗层初始就可见，整个组件一上来就是展开态
- 返回热区自带 `height`/`width` → 0 的子动画（理由同 `layer-reveal`）
### `parallax-scroll` — 自动视差 / 倾斜视差

```js
{ type: 'parallax-scroll', height: 500, dur: 8, tilt: 3,
  layers: [{ src, alt, bg, speed: 0.4 }, { src, alt, bg, speed: 0.7 }, { src, alt, bg, speed: 1.0 }] }
```

- `layers` ≥ 2，否则抛错；数组顺序即绘制顺序，第一个在最底层
- `speed` 越大越快，时长 = `dur / speed`。**速度差靠时长实现，不靠距离**——
  所有层都平移一个拷贝宽（677），平移量必须恰等于拷贝宽，否则接缝露出来
- 每层画**两份拷贝**（x=0 与 x=677），平移 0 → -677 后 `repeatCount="indefinite"`
  → 第一份移出视口时第二份补位，看不出接缝
- 拷贝宽 = 视口宽 677，**一度都不能比视口宽**（2026-10-31 真机反馈「图片宽度
  还是比屏幕宽」：微信不把 foreignObject 内容裁进其边界，按 CSS px 直接渲染，
  拷贝宽出多少就横向溢出多少）
- `tilt`（默认 0）= skewX 往复的最大角度（度）。倾斜挂在**外层 `<g>`**、平移挂在内层
  `<g>`——同一个元素上挂两条 animateTransform 会互相覆盖（SMIL 默认非 additive），
  必须嵌套才能同时生效。⚠ 拷贝宽 = 视口宽时，倾斜会让上下边缘横移
  tan(tilt)×height px、左右露出底层背景（3° + 420 高 ≈ 22px）；覆盖它需要
  比视口更宽的内容，与「不溢出」不可兼得，所以 tilt 宜小或为 0
- ⚠ **这是自动播放式视差，不是跟手视差**。真视差要把手指位移喂给各层，
  SMIL 的时间轴是预定义的、读不到触摸位置——那需要 JS，而微信禁 `<script>`。
  复刻这个效果时必须说清楚，否则是对竞品效果的误导性宣传

### `danmaku` — 图片弹幕

```js
{ type: 'danmaku', height: 500, tracks: 4, dur: 6, bg: '#12212b',
  items: [{ text: '第一条' }, { text: '第二条', bg: 'rgba(0,0,0,0.6)', color: '#ffe9c9' }] }
```

- `items` ≥ 1；`text` 不能为空（空串抛错）。也可给 `src` 当底图，否则用纯色 `bg`
- 轨道：第 i 条占第 `i % tracks` 条，垂直均分、留 8% 上下边距
- 节奏：时长 = `dur` × (0.8 ~ 1.2)，**确定性伪随机**（黄金比例取模）——
  完全同速会像传送带；但不能用 `Math.random`，否则产物不可复现、测试没法断言
- ★ 嵌套两层 `<g>` ★：动画挂外层、定位（`translate(677 y)`）挂内层。
  `<animateTransform>` 会覆盖元素自身的 transform 属性（SMIL 默认非 additive）
- 平移量 = 677 + 自身宽 → 内容刚好完全移出左边界时循环归位，看不出接缝
- 默认值走 design token：底色 `night.bg`（`#12212b`）、文字 `night.ink`（`#f2f7f9`）、
  字号 `type.lead.size`（24px）、气泡圆角 `radius.pill`（`999px`）、
  基准时长 `motion.pace.danmaku`（6s）
- **性能注意**：每条弹幕 = 1 个 g + 2 个动画元素 + 1 个 foreignObject。
  竞品案例有用到几十条的，但微信的 X5 / WKWebView 上元素越多掉帧越明显，
  **建议 ≤ 12 条**

### `svg-card` — 纯 SVG 图解卡片（逐条点亮，零点击）

```js
{ type: 'svg-card', title: '图解标题', height: 720,
  items: [{ text: '第一条' }, { text: '第二条' }, { text: '第三条' }] }
```

- `items` 必填（空数组、空 `text` 都抛错）；`title` 可选，排在条目上方
  （`titleSize` 默认 30 = `type.title.size`、`titleColor` 默认 `#1f2d33` = `paper.ink`）。
  条目可给 `size`（默认 20 = `type.item.size`）/ `color`（默认 `#1f2d33` = `paper.ink`）
- ★ 文字全原生 `<text><tspan leaf="">`，**零 foreignObject** ★：真机上 viewBox
  svg 里 foreignObject 的 HTML 子元素（p/span 文字）会被丢弃，只剩 section
  自己的背景色（2026-10-31 两轮真机反馈「翻牌卡片没有字」「三条带子那里前面
  还是没有文字」，截图证据是矩形渲染了、文字没渲染）。E2 流派参考文章
  30 张卡 490 个 text 全是原生 SVG 写法
- **切行是调用方的契约**：SVG `<text>` 不自动换行，`items[i].text` 给多长排多长，
  超宽横向溢出画布，组件不切行也不截断（同 `card-flip` 的「每行一句」）
- 逐条点亮 = **共享时钟**：每条一个 opacity 动画，共用同一个 `dur` + 同一套
  `keyTimesFor(n)`，`calcMode="discrete"` 下每条自己的 `1` 落在自己那段；
  三条一律 `begin="0s"`——**零点击**，读者往下滑自然看完。段数取 n 段而非
  n+1 段：多出来那段落在 t=1 处没有区间可占（与指示器圆点同一条约束，
  本项目最易做错的一处）
- `dur` 默认 0.9s；`dim` 默认 0.25（未点亮条目的保持透明度）；`loop` 默认
  `true` 循环重播。`loop:false` 时**冻在最后一条**：去掉 `repeatCount`、加
  `fill="freeze"`，末段归属最后一条（同时挂 `repeatCount` 就永远循环不到冻结）。
  ⚠ `dim`/`dur` 的 `null` 在本组件内归一化成默认值，但底层
  `stageRevealPhase` 只认 `undefined`，别传 `null`
- `height` 默认 720；内容底边 + 上下边距（`pad` 默认 48）超出 `height`
  **抛错**（调大 height 或减少条目）。标题与每条各占一行盒，盒高 = 字号×1.7，
  盒间 `gap` 默认 16
- `bg` 默认 `#f7f9fa`（= `paper.bg`）；`rx` 默认 10（= `radius.card`；`null` 与「没给」同义——写成 `rx="null"`
  会让矩形退化成椭圆）；`stroke` / `dash` 可选描边
- `image` 走 `bgImageLayer`：foreignObject + 一个**无子元素**的 section 扛
  `background-image`（微信图片组件会按变换后的容器宽度重算 `<img>`，背景图不走
  图片组件；SVG `<image>` 的 `href` 是禁用属性、注入时被插件剥掉，不可用）。
  有图时卡片 rect 改 `fill:none`，只当圆角裁切容器；`scrim` 也只在有图时渲染
  （压在图上让文字可读，无图时渲染它会糊掉底色）
- 单条特例：`keyTimes="0"` + `values="1"`（一段可分，直接点亮）
- 产物：`<svg viewBox="0 0 677 H" width="677" preserveAspectRatio="xMidYMin slice">`，
  **不写 `height` 属性**（微信把 svg 盒钳到正文框宽时不缩 height，写了会比按比例
  应有的高一截、背景图被 cover 裁放大）；图层序自底向上：背景图 → 卡片 rect →
  遮罩 → 标题 → 各条目

### `image-card` — 纯图卡（通栏长图流 / 全宽图块）

```js
{ type: 'image-card', src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',
  ratio: 1.161111,            // 高/宽比；与 height 二选一
  seam: '-0.33vw' }           // 负 margin 拼缝，挂最外层 svg；默认关
```

- `src` 必填（空串抛错）。尺寸**二选一**：给 `ratio` → `H = round(677 × ratio)`
  （按设计稿比例反算，cover 裁切量与设计稿一致）；给 `height` → `H = height`
  （调用方自己算好 viewBox 高）。**都传或都不传一律抛错**——静默默认值正是
  「viewBox 高与设计稿比例漂移」的根因（`svgBgCard` 因此也不设 height 默认值）
- ★ 双 carrier，按验证程度分档 ★：
  - `carrier: 'fo'`（**默认**）—— `bgImageLayer`：foreignObject + 一个**无子元素**
    的 section 扛 `background-image`。本项目唯一走过完整编辑器注入管线的图片路线
    （wipe-reveal 真机验证同款），所以是默认
  - `carrier: 'svg'`（opt-in）—— `svgBgCard`：**根 `<svg>` 自身**扛背景，单标签
    零子元素。源码级验证充分（a6 实测 2026-11-01），但「过插件注入后在真机编辑器里」
    这条链路还没走完，要显式 opt-in。此时**不再套 P.svg**（svgBgCard 自己就是完整
    svg 标签，套一层会变成 svg 套 svg，缩放比与 seam 挂点全错）
- 两条路都不把背景图放在 SVG **图形子元素**上（rect/circle 没有盒，
  `background-image` 无处可画，见 `primitives.js` `imageRect` 上方的渲染边界表），
  也不用 SVG `<image href>`（插件剥 href）
- `seam`（负 margin 拼缝，如 `-0.33vw`）**只挂最外层 svg**：挂内层 foreignObject
  或 section 上会被微信正文流规则吞掉，且内层还带着 `max-width:none !important`
  对抗宽度约束。无 seam 时干脆不给 style
- `bg` 默认 `#f0f0f0`（占位底色，图没加载出来时不能透明）；`alt` 默认 `'插图'`，
  以 `role="img"` + `aria-label` 落在最外层 svg 上（两个 carrier 一致）
- `radius` **预留未实现**（YAGNI）：参考文章的图卡全是直角通栏图，传了忽略
- 产物同样是 `viewBox="0 0 677 H" width="677"` + `preserveAspectRatio="xMidYMin slice"`
  且**不写 `height` 属性**；`url()` 不带引号（sanitizeSVG 会改写带引号的形态）

### `ghost-links` — 尾部隐形外链阵列（底图 + 透明热区）

```js
{ type: 'ghost-links', src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',
  height: 500,                 // 底图高 = viewBox 高，必填
  links: [                     // 隐形外链阵列，1..8 条
    { href: 'https://weibo.com/DJIChina', x: 80,  y: 380, width: 160, height: 120 },
    { href: 'https://xiaohongshu.com/user/profile/5ae96bae', x: 260, y: 380, width: 160, height: 120 },
    { href: 'https://space.bilibili.com/232472043', x: 440, y: 380, width: 160, height: 120 },
  ],
  columns: 'auto' }            // 默认 auto：按 links 数量均分列宽（a1 是 3×33%）
```

**契约**：
- `src` / `height` 必填（空抛错）——底图走 `svgBgCard`（根 `<svg>` 自身扛
  `background-image`，`viewBox="0 0 677 500" width="677"`，不写 `height` 属性）
- `links` 必填且 ≤ 8 条（尾部社媒行是有限的，超量不是排版需求而是滥用）；
  每条 `href` 必填，`x`/`y`/`width`/`height` 是 677 画布上的绝对坐标
- `columns` 只支持 `'auto'`：按 links 数量把 677 画布均分列宽，走
  `P.splitZones(n, 677)`——**末段吸收取整残余**，所以各列宽之和恰好 677
  （自己算 `round(677/n)` 会让 2 列时 339+339=678，溢出 1px）。
  link 未显式给 `x`/`width` 时按列补（`x` = 该列起点、`width` = 该列宽），`y` 未给
  默认 0、`height` 未给默认底图高——即「整列热区」，正是 a1 的 3×33% 形态。
  显式给了坐标的一律以显式值为准。其余值抛错，不静默降级
- 产物 = 零高外层 `section`（`height:0px;isolation:isolate`，不占布局高度，
  底图与热区都溢出可见——尾部阵列不该把后面的内容推下去）+ 底图 svg +
  每条 link 一个 foreignObject 透明热区 + 文末 `<mp-style-type>`
- **本块是尾部件**：后面还有内容时，必须在块包裹层上用 per-block `style`
  （demo：`style: 'height:500px'`）留出底图高，否则底图会盖住后面那块
  （demo block 24 后面跟 zone-flip 时实测盖掉 zone-flip 顶部约 500px）；
  不能用 `spacer-collapse` 留版面（0.3s 后塌到 0，塌完版面照样被盖）
- 热区是 `opacity:0` 的 `<a>`：`opacity:0` **不阻止点击**（`pointer-events` 仍是
  auto），所以读者看到的是完整底图、点到的是隐形外链。**不写 `pointer-events:none`**
- 无 SMIL、无 `begin`——这是第三种非交互形态（另两个是 `svg-card` / `image-card`），
  热区常驻可点

**与 a1 的差异（三句）**：
1. a1（`案例分析-a1-大疆MicMini2S.md` §效果 8）用 flex 三列
   （`display:flex;justify-content:center` + 每列 `width:33%`）做相对布局，
   热区是「整列」；本项目用**绝对坐标**的 foreignObject 热区（每条 link 自带
   `x/y/width/height`）——编辑器排版工具的 flex 列宽依赖容器宽度换算，绝对坐标
   在 677 画布上一比一。效果等价：点图标所在区域跳转
2. a1 每列内是 `<span leaf=""><a href><img></a></span>`（图标由图里那张底图提供，
   热区里还挂一张 img）；本项目每链一个 foreignObject 内的 `<a>` + 一个占位
   section，**不挂 img**——图标全画在底图里，热区只是一个透明可点的盒子
   （少一层图片，也少一次图片上传）
3. **href 必须落在 foreignObject 内**：插件 `sanitizeSVG` 剥 svg 内非 fo 元素的
   href（`SVG_BANNED_ATTRS` 含 href，`content.js:696`、`:839-848`），但用
   `!el.closest('foreignObject')` 把 fo 里的 HTML 整棵排除在 scrub 之外
   （`content.js:869-884`）——fo 是外链在编辑器注入链路唯一可能存活的载体。
   **不写 xmlns**：fo 内是 **HTML 解析上下文**，`<a>` 天生就是 HTML anchor，
   不需要命名空间声明来纠偏——a1 写 `xmlns="http://www.w3.org/1999/xhtml"`
   是**它**的解析上下文需要（在 SVG 上下文里把 `<a>` 强制成 XHTML 命名空间
   元素）。注意 `xmlns="…"`（无冒号）**不会**被插件剥掉，被剥的是
   `xmlns:xlink` 这类**带冒号**的前缀——所以理由是解析上下文，不是「会被剥」。

**href 双链路现状**（重要，别当成已闭环）：
- **编辑器链路**（插件注入）：`<a>` 装进 foreignObject 后 href **不被 scrub**
  （这是本组件把 `<a>` 装进 fo 的原因，`content.js:869-884` 的
  `!el.closest('foreignObject')` 把整棵 fo 排除在 scrub 之外）。`verify17` 的
  判据已按这个事实订正（fix round 2）：它现在断言的是**抠掉 foreignObject 之后
  全文无 `\bhref=`**——既不再被 fo 内的 `<a href>` 误伤，也不会漏掉
  `<image href>` / `xlink:href` 这类 SVG 侧残留。真实微信编辑器对正文 `<a>`
  还有自己的过滤，**未经真机验证**
- **发布链路**（发布后的文章页）：a1 原文的 `<a>` 在发布态完整存活（§四 foreignObject
  双管线结论，4/4 实测），但本项目这条链路**未做真机验证**——在验证通过前，
  不要把外链热区当成已确认可用的跳转手段

### `zone-flip` — 图上热区切态（N 态叠放 + 透明热区）

```js
{ type: 'zone-flip', height: 800,
  states: [{ src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png' }, … ],  // >= 2 个状态图，叠放
  zones: [                     // 图上热区，target = 状态索引（0-based）
    { x: 75, y: 600, width: 240, height: 150, target: 1 },
    { x: 360, y: 600, width: 240, height: 150, target: 2 },
  ],
  fade: '0.3s',                // 态切换的 opacity 过渡时长，默认 0.3s
  trigger: 'click',            // click | dblclick | touchstart，默认 click
  once: false,                 // true = 点过的热区灭区（banishX 的 x→10000）
  float: { dx: 20, axis: 'x' } }  // 可选轻摇（a1 原文背景层行为），不传不加
```

**契约**：
- `states` ≥ 2（空/单项抛错），每项 `src` 必填；`zones` 非空，每条
  `x/y/width/height` 必须是有限数值、`target` 必须在 `[0, states.length)` 内
- **热区几何不重叠**：水平 + 垂直两轴同时压上才算重叠（判据同 `tap-switch`），
  重叠的热区会互相吞掉点击（调研 §八#5）
- `height` 必填（画布高 = viewBox 高，调用方按设计稿比例算好）；产物是
  `viewBox="0 0 677 H" width="677"` + `preserveAspectRatio="xMidYMin slice"`，
  **不写 `height` 属性**（微信钳宽时不缩 height，背景图会被 cover 裁放大）
- 结构：一个 svg 内 N 个状态层**嵌套**（第 0 态在最外 = 绘制在最底、初始可见），
  每层 = `<g>` + 基值/触发两条 opacity 动画 + `bgImageLayer` 状态图；
  M 个热区是 `P.hotspot` 的透明 rect，**按 target 放在对应那一层里**——
  点热区 k 会点亮它祖先链上的所有状态层（E0..Ek），视觉态 = 最深的点亮层
- 状态图走 `bgImageLayer`（foreignObject + 无子元素 section 扛
  `background-image`），**不用嵌套的 svgBgCard**：根 `<svg>` 才有盒扛背景图，
  嵌套 svg 作为图形元素实测不绘制（432px Chrome 实测，与渲染边界表同结论）；
  顺带整块只出 1 个 svg 元素
- `once: true` 时每个热区 rect 内部挂一条 `banishX`（x→10000、0.01s、freeze），
  点过即永久移出画布（`opacity:0` 不阻止点击，只能移走）
- `float` 挂在**容器 `<g>`** 上（`P.floatLoop` 的 opts 包 `P.smilAnimateTransform`，
  begin 默认 0s + indefinite，点击不会重启它）；不传则整条不加
- `trigger` 三态（click/dblclick/touchstart）由 `P.beginOf` 放行，与其余点击型
  组件同一套语义

**与 a1 的差异（三句，效果等价、机制不同）**：
1. a1（`案例分析-a1-大疆MicMini2S.md` §效果 1/效果 2）用「translate 停车编时
   （`values="1080 0;1080 0;0 0;0 0" dur="1000s" keytimes="0;0.0003;0.00031;1"`）
   + `height:0px` 壳 + `touchstart`/`click+0.31s` 级联」实现 N 态互斥，
   热区 1/2 在层内「在位 / `translate(1080 0)` 画布外待命」、跨层再对调一次；
   **那是编辑器排版工具的机械**（该文也记了「本地复现 touchstart 不触发、
   真机/发布态未测」）。本项目复刻取效果等价物：**任意时刻只有目标态可见、
   热区互不重叠**，机制是项目惯用的 opacity discrete 跳转 + 透明热区
   `begin=click`（与 `tap-switch` / `layer-reveal` / `popup-card` 同一套
   SMIL 归属规则）
2. 结构差异：原文是「多 section 各自带 svg + CSS height 动画」，本项目是
   「一个 svg 内嵌套状态层 + 按 target 定深的热区」；原文的状态层内容是
   「共享背景层 + 薄状态层」，本项目每态一张整图（`states:[{src}]`，
   背景层方案留待后续有真实需求时再收）
3. 运行时差异（**平台限制，不是没做**）：前进切换（点 target 更深的热区）全程
   正确（Chrome 实测 0→1→2 逐一核对、0→2 直跳也对），**回退到更浅态做不到**。
   容易猜错的归因先排掉：**不是**「初始态没有热区指向它」——实测加一个
   `target: 0` 的热区，从态 2 点它依然回不到态 0。机制上热区按 target 定深后
   只能**打开**它祖先链上的状态层前缀（E0..Ek），关掉更深层需要那个点击落在
   更深层的子树里，而纯 SMIL（无 id，`begin="x.click"` 被插件剥）表达不出
   「点浅热区 → 关深层」；展示过更深态后它的层就冻在 opacity=1。准确规则：
   **从态 j 起只有 `target > j` 的热区有效，`target ≤ j` 的都是 no-op**
   （点当前态的热区本来就不该有效果）。`zones` 可 target 任意态含 0（校验放行），
   但加上也换不回退。与 `popup-card`「收回后无法再次弹出」是同一条平台限制。
   原文机制全记录见案例分析-a1 效果 1

### `clip-reveal` — 超慢 width 扩张展开（点击展开长图）

```js
{ type: 'clip-reveal',
  coverSrc: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',  // 折叠态露出的封面图（必填）
  coverH: 126,               // 封面高（必填，677 画布下的设计高度）
  fullSrc: 'https://mmbiz.qpic.cn/…/1?wx_fmt=png',   // 展开态全图（必填，含封面那一段）
  fullH: 2166,               // 全图高（必填）
  dur: 1.2,                  // 展开时长（秒）；内部换算 smilDur = dur/0.0001（默认 12000s）
  easing: '0.42 0 0.58 1',  // 每条 keySpline 相同，自动复制成 2 条；false = 关掉缓动（linear）；默认 = motion.curve.inOut
  trigger: 'click',          // click | dblclick | touchstart，默认 click
  gapTop: 0,                 // 全图 margin-top 负值（a6 用 1 消拼缝）；0 = 用固定 -1px 拼缝
  gapBottom: 0,              // 扩张器宿主 margin-bottom 负值（a6 用 2）；0 = 不写
  hotzone: 'auto',           // 'auto' = 生成覆盖全卡的透明 rect + x→10000 灭区；null = 调用方自己给
  once: true }               // true → restart:'never'（a6 的做法，误触第二次无反应）
```

**契约**：
- `coverSrc` / `fullSrc` / `coverH` / `fullH` 必填（空/非正抛错）；`coverW` / `fullW`
  可省，给了必须 = 677（画布宽 = 微信正文容器宽）
- **两条内部计算组件自算**（本组件的主要价值，别推给调用方——a6 §5.2 明言）：
  - `expandPct = ((coverH + fullH - gapTop - gapBottom) / coverH * 100)`，输出
    `toFixed(1)` 且 **ceil 到 0.1 精度**（宁多勿少：多撑只多露几像素白，少撑会
    露出没展开完的图）。a6 实例 (125+2251-1-2)/125×100 = **1898.4**（a6 手写
    1899，留了点余量）
  - `smilDur = dur / keyTimes[1] = dur / 0.0001`，默认 1.2/0.0001 = **12000s**；
    `keyTimes` 固定 `'0;0.0001;1'`——段 1 = [0, 0.0001] 承载真正的过渡，段 2 是
    expandPct%→expandPct% 的常量保持，**有效时长 = dur × 0.0001 = 1.2s**
- 结构：三层壳一个不能少——**裁剪窗** `section`（`overflow:hidden`，高度由唯一
  在流内的兄弟决定）→ **零高壳** `section`（`height:0`，装封面 + 全图两张底图，
  都溢出）→ **扩张器宿主** `section`（`pointer-events:none`，`margin-bottom` 负值）
  → **扩张器 svg**（`viewBox="0 0 677 {coverH}"`，不写 width/height 属性 +
  `max-width:none !important`，装灭区热区 rect + width 动画）。两张底图走
  `svgBgCard`（根 `<svg>` 自身扛 background-image，a6 路线 A），全图带
  `margin-top` 负拼缝（a6 固定 -1px；`gapTop>0` 时取 gapTop）
- **四条实现红线**：① `values`/`keyTimes`/`keySplines` 段数必须齐（3/3/2）——
  少一条 keySpline 浏览器整条丢弃动画，不报错、不降级；② expandPct 不小于
  `(coverH+fullH-gapTop-gapBottom)/coverH×100`（ceil01 保证）；③ **绝不给 width
  动画加 `repeatCount="indefinite"`**（2022.3 后循环失效）；④ 扩张器根 svg 的
  style 里**手写 `outline:none`**（sanitizeSVG 的 outline 补齐只作用于后代，
  根 svg 收不到）
- `once: true` → 扩张动画 `restart="never"` + 灭区热区（点完整个块彻底 inert，
  误触第二次没有任何反应）；`once: false` 只把 restart 放开成 `whenNotActive`，
  **热区仍会灭区**（hotzone:'auto' 的契约）——两者都放开才能重触发
- 产物 = 三层壳 + 文末 `<mp-style-type>`；`validate` 0 error 由
  `tests/t_skill_components.js` 第 15 节钉住（36 条断言）

**与 `reveal` 的分工（两个都要留，按内容类型选）**：`reveal` 动 `height`、
内容在 foreignObject 里（HTML 富排版）、**已真机验证**；`clip-reveal` 动
`width`、内容是**图不是 HTML**、**只有本机 Chromium 证据**（a6 §2.5 逐帧
实测：374→7102px、1.185s 完成、ease-in-out 中点 0.524）。机制上是同一招的
镜像用法——`keyTimes` 的「退化小段」：reveal 的小段保持折叠态、大段做过渡；
clip-reveal 的小段做过渡、大段保持终态。**真机缺口**（width 百分比 +
freeze + restart=never 在微信里的冻结语义、keyTimes 小写纠正、touchstart、
负 margin 小值）见 `docs/COMPONENT_SPEC.md` §19 与案例分析-a6 §六。

### `dismiss-overlay` — 全屏浮层点击退场（点击关闭的开屏卡）

```js
{ type: 'dismiss-overlay',
  src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',  // 浮层底图（必填，根 svg background-image）
  viewH: 1385,              // 浮层卡高（必填，677 画布下的设计高度 = 677×设计高宽比）
  growPct: 6.969,           // 放大量（倍数口径：6.969 = 696.9%；与 marginTop 耦合，见下）
  growDur: 3.0,             // 放大有效时长（秒）；内部换算 smilDur = growDur/0.0001（30000s）；可省，默认 3.0 = motion.dur.grow
  fadeDur: 0.4,             // 渐隐时长（秒，线性）；可省，默认 0.4 = motion.dur.switch
  slideX: -1254,            // 外层 <g> 左移量（用户单位；a6 原值 -2000，677 派换算）
  slideDelay: 0.4,          // fade 结束后再滑的偏置（秒）；可省，默认 0.4 = motion.dur.switch
  trigger: 'click',         // click | dblclick | touchstart，默认 click
  viewW: 677 }              // 可省；给了必须 = 677（画布宽 = 微信正文容器宽）
```

**契约**：
- `src` / `viewH` / `growPct` / `growDur` / `fadeDur` / `slideX` / `slideDelay` 必填
  （空/非正抛错；`slideX` 允许任意有限数值含 0，`slideDelay` 必须非负）；
  `trigger` 三态由 `P.beginOf` 放行，非法抛错
- **growPct↔marginTop 耦合，组件从一个推另一个**（本组件的主要价值，别推给
  调用方——a6 §5.3 明言「这是 a6 这套写法最容易抄错的地方」）：
  `marginTop% = -(growPct × viewH / viewW) × 100`，输出 `toFixed(1)`。
  扩张后的卡高（`viewH × growPct` 用户单位）必须 ≈ |marginTop|（按包含块**宽**
  解析的百分比），两个数相等卡片才能从「一屏」长到「盖住全文」。
  实例：-(6.969×1385/677)×100 = **-1425.7%**（a6 手写 -1425.5%，与它自己的
  growPct 差 0.26% 舍入）；demo 实例（viewH=1382, growPct=10.248）= **-2092.0%**
  （= 1382×10.248/677×100 = 2092.01… → toFixed(1)）
- 另一条内部换算：`smilDur = growDur / keyTimes[1] = growDur / 0.0001`
  （默认 3.0/0.0001 = 30000s）；`keyTimes` 固定 `'0;0.0001;1'`，段 1 承载过渡、
  段 2 常量保持，**有效时长 = growDur × 0.0001 = 3.0s**
- 结构（a6 §2.6 原文 + 2026-11-14 F1 修复，见下）：外层 `section`（大负
  `margin-top` + `pointer-events:none` + `line-height:0;font-size:0`）→ 根 `svg`
  （`viewBox="0 0 677 {viewH}"`，**不写 width 属性**（fluid by design：width 要从
  100% 动画到 growPct%）、`max-width:none !important`、手写 `outline:none`、
  只留 `background-color` 兜底（**不再有 background-image**））→ 外层 `<g>`
  （**可见底图图层** foreignObject + 无子元素 `<section>` 扛 `background-image:url(底图)`
  + 灭区热区 rect + 左移 `animateTransform`）→ 根 svg 上两条直接子级 `<animate>`：
  渐隐 `opacity` 与放大 `width`
- **F1 修复（2026-11-14，`内部设计记录（未随公开导出提供）`）**：
  旧结构把底图放在**根 svg 的 CSS `background-image`** 上，被 fade 的 `<g>` 里只剩
  灭区热区 rect + 两条 animate = **空 fading**——CSS background 画在根 svg 自己的
  背景层，不受子 `<g>` 的 opacity 影响，底图恒为 1；width 动画又把根 svg 撑到整篇大
  （实测 675×1378 → 6917×14121，约 28×），退场后整页竖向取色全是底图基色、文章被
  完全盖住。改法：① 底图下沉到 `<g>` 的 foreignObject（`P.bgImageLayer`，与 image-card
  `carrier:'fo'` 同款；**不用 `<img>`**——微信图片组件会按变换后的容器宽度双重缩放；
  也不用 `<image href>`——插件 sanitizeSVG 剥掉 SVG 元素上的 href）；
  ② 渐隐从 `<g>` 改挂**根 `<svg>`**（作用于整棵子树，退场后整块才真正不可见；
  `<g>` 的 opacity 在微信里管不到 foreignObject 里的 HTML）；
  ③ **slide 仍留在 `<g>`**——SMIL `animateTransform` 打在根 `<svg>` 上无效（最外层
  svg 没有 transform 呈现属性，Chrome 实测 transform 恒为 none）。
  修复**不改变 extent**：A/B 实测同一份 demo 只换 block 33 形态，extent 逐位相同
  （根 svg 的盒由 viewBox 比例决定，foreignObject 子节点不参与）
- **块包裹层 style（必须）**：`style: 'display:flex;flex-direction:column;position:relative;z-index:1'`。
  `display:flex` 阻止外层 section 的大负 `margin-top` 从包裹层塌陷出去（否则父容器
  auto height 被算成卡片高度、后续块被 `overflow:hidden` 裁掉）；`position:relative;z-index:1`
  修正绘制次序（根 `<svg>` 是 `display:block`，实测会画在其他组件的
  inline SVG 之下，文档序靠后也不够）；`validate` 的 `POSITION_NO_FLEX` 要求
  `position` 与 `display:flex` 同一条 style。`growPct` 按文章实际 extent 算：
  `growPct = extent / viewH`，向上取整到 3 位（demo block 33 于 F1 修复后重测：
  14161.92/1382 = 10.24741 → **10.248**；extent 按 677px 画布宽、预览缩放=1 量
  （viewport 1000×800），用本地化副本量；同一产物在 viewport 1400 下读到
  14160.61，~1.3px 是预览外壳的亚像素舍入；旧值 13300.73/9.625 是带预览缩放的
  旧口径，已作废），文章块变化后重算。
- **退场四连击**（a6 §2.6 全部实测，① 的作用对象 2026-11-14 由 `<g>` 改为根 `<svg>`）：
  ① **根 `<svg>`** 的 opacity 1→0（`begin="click"`，
  **线性**——a6 实测 +200ms 时 0.500；`P.smilAnimate` 默认 discrete 会变成末段
  瞬移，必须显式 `calcMode="linear"`）；② `<g>` 的 transform → `{slideX} 0`
  （`begin="click+{slideDelay}s"`，`values` 不用 `to`——SKILL.md 硬约束 7）；
  ③ 根 svg 的 width 100%→growPct%（`begin="click+{slideDelay}s"`，spline +
  两条 keySplines）；④ 热区 rect 的 x→10000（`begin="click"` 0.01s 永久出画）
- **四条实现红线**（同 clip-reveal）：① values/keyTimes/keySplines 段数齐
  （3/3/2）；② width 动画**绝不加 `repeatCount="indefinite"`**（2022.3 后循环
  失效）；③ 根 svg style 里**手写 `outline:none`**（sanitizeSVG 补不到根自身）；
  ④ url() 不带引号 + fade 显式 linear
- **灭区之后整块 inert**：外层 section 与根 svg 都 `pointer-events:none`
  （扩张后 svg 盒有整篇文章高，不能吞文章点击——a6 原参），点击面只留热区
  rect 的 `pointer-events:painted`（painted 不看 opacity，`opacity:0` 照样接点击）；
  热区 x→10000 后整块彻底 inert，文章才可读
- **为什么根 svg 仍然不走 svgBgCard**：svgBgCard 硬写 `width="677"`，与 width 动画的
  fluid 前提冲突（初始盒与正文框宽不一致、且与 CSS 动画路径打架）。根 svg 只保留
  `background-color` 兜底，可见底图改由 `<g>` 内的 fo 图层承担（见 F1 修复条）
- **a6 的 1080 派 → 本项目 677 派换算**（比 = 677/1080 ≈ 0.6270）：只有用户
  单位/像素量要换算——viewH 2214→**1385**（2214×677/1080 = 1385.05）、
  slideX -2000→**-1254**（-1253.7）；growPct（无量纲倍数）与三个秒数原样搬
- 可选序列帧（a6 §5.3 草案的 `frames`/`frameStep`/`fps`）**未实现**：走带复刻已由
  `auto-carousel` 扩权落地（Task 6，`seamless:false` + `perFrame` fps 档位），本组件
  只做单图浮层；接口位置在根 svg 的
  `<g>` 内（与 a6 原文同构），不需要改 props 形状
- 产物 = 外层 section + 根 svg + 文末 `<mp-style-type>`；`validate` 0 error 由
  `tests/t_skill_components.js` 第 16 节钉住（38 条断言）

**与 `clip-reveal` 的分工（a6 同篇的两招式，都要留）**：`clip-reveal` 是
**展开**（露长内容，点击后块留在流里长高）；`dismiss-overlay` 是**退场**
（盖住第一屏的开屏卡，点击后整块消失、文章才可读）。两者共用同一套 SMIL
手法（超慢 width + 退化小段 + 灭区热区），但一个把内容展开、一个把自己收起。
**真机缺口**（大负 margin-top 是否被微信拦截、width 冻结语义、keyTimes 小数
解析、touchstart）见 `docs/COMPONENT_SPEC.md` §20 与案例分析-a6 §六#1/#12。

### `spacer-collapse` — 占位塌陷（编辑器排版工具手法，**非读者效果**）

```js
{ type: 'spacer-collapse', height: 100000, delay: 0.3, dur: '0.01s' }
```

- `height` 占位高度（默认 100000，a1 原参的「百万像素级」）；正有限数，非正/非数抛错
- `delay` 加载后多久开始塌陷（秒，默认 0.3，a1 原参）；非负有限数，负值抛错
- `dur` 塌陷时长（默认 `'0.01s'`，a1 原参；兼容数值与 `'Ns'` 字符串）；有限正秒数，非正抛错

**契约**：
- ★ 语义边界（a1 案例分析 §效果 6 原文：「这是**编辑器排版工具**的手法，不是
  给读者看的效果……在图片未加载完成时锁住滚动位置、防内容跳动」）★
  ① **读者看不到任何动画**——0.01s 塌陷比一帧（16ms）还短，观感只是「版面先
  撑开后归位」；② **作用是撑开版面再收起、防内容跳动**——图片未加载完成时
  先把版面撑到最终高度锁住滚动位置，图片落定后再把占位高度收掉；③ **不许
  为了「看起来在动」加花哨动画**——产物只有一条 height 动画、一次性、无
  `repeatCount`，任何额外缓动/循环/渐隐都是把工具手法伪装成读者效果
- 结构（a1 效果 6 原样，750 派 → 677 派）：`<svg viewBox="0 0 677 {height}"
  width="677" style="display:block">` + **直接子元素**上的一条 `<animate
  attributeName="height" begin="{delay}s" dur="{dur}" values="{height};0"
  calcMode="spline" keySplines="1 0 1 0" fill="freeze"/>`。SMIL 动画作用于
  自己的父元素，所以 animate 必须是 `<svg>` 的直接子元素（同 reveal 的实测纪律）。
  **`display:block` 必须写**（2026-11-14 审计 F3）：inline SVG 在块容器里会留下
  一个 `line-height:normal` 的行盒（16px 字体约 21px），height 动画归零后版面
  仍残高；块级化后行盒消失，塌陷结束块高才真正归 0
- **不写 height 属性**（同 svgBgCard/image-card 约定）：微信把 svg 盒钳到正文
  框宽时不缩 height 属性，写了盒子就是「框宽 × 写死高」；不写则盒高按 viewBox
  比例随宽度等比缩放，画布 1:1 时正好 = height，初始占位高度与动画首值天然相等
- `keySplines="1 0 1 0"` 是 a1 原参（一条 = values 两段 − 1，段数齐；缺它
  smilAnimate 的 spline 守卫会抛错）；0.01s 里缓动不可感知，保留只为与原参一致
- `fill="freeze"` + 无 `repeatCount`：塌一次永久停在 0（height 动画配
  `repeatCount="indefinite"` 在 2022.3 后循环失效，且语义上就该塌一次）
- validate ②c「viewBox 高 ≥ 动画最大值」只认 svg 直接子元素上的 height 动画；
  本组件 viewBox 高 = 动画首值 = height，天然相等通过（单体 `validate` 0 error
  由 `tests/t_skill_components.js` 第 17 节钉住（13 条断言））
- **巨型 spacer（a6 的 33340 高、F15）不在本组件范围**（a6 分析建议先不
  复刻，controller 裁定）；本组件只收 a1 效果 6 的占位塌陷形态

**与其余组件的分工**：它是唯一的「布局工具型」组件——不演绎内容、不承载图片、
不接交互，产出的是一个会自己消失的占位块。demo 里它放在 `dismiss-overlay`
之前（后者必须是最后一个块：大负 `margin-top` 要靠文档序靠后绘制在上层）。

### `motion-in` — 入场动效（旋转 / 滑出 / 淡入 / 放大）

```js
{ type: 'motion-in', effect: 'rotate', stagger: 0.3, height: 300,
  items: [{ lines: ['一'], bg: '#eef' }, { lines: ['二'], bg: '#efe' }] }
```

- `effect`：`rotate`（绕自身中心转 180°→0）/ `slide-up` / `slide-left` /
  `zoom`（0.6→1）/ `fade`。非法值抛错
- `stagger`（默认 0.25s）：第 i 项起步延迟 = i × stagger，用 SMIL 的时钟值偏移
  （`begin="0.3s"`）。不用「上一条结束事件」链式触发——那要求 WeChat 实现
  beginEvent，风险比绝对时间高
- `trigger` 默认 **`'loop'`**（循环重播），另有 `'load'`（加载播一次）/ `'click'` /
  `'touch'`。非法值抛错
- `cycle`（默认 6s）：循环一轮的总时长。入场段占 `dur/cycle`，末尾 4% 是退场
- ⚠ **click 模式下 stagger 不级联**：`begin="click+0.3s"` 的含义是「点击落在
  该 animate 父元素的子树内且再过 0.3s」，每项的动画挂在它自己的 `<g>` 上，
  点第一项只触发第一项。要级联入场请用 `'loop'` 或 `'load'`
- ★ 为什么默认 loop 而不是 load ★（2026-10-30 用户实测反馈）
  `begin="0s"` 的动画在 **SVG 加载时**就跑完。组件放在长文靠下位置时，用户滚到那儿
  动画早演完、什么都看不到。循环重播保证最多等一个 `cycle` 就能看到入场。
- ★ 滚动触发做不到 ★
  微信的 SMIL 只认 `click` / `dblclick` / `mousedown` / `touchstart` + 时间偏移
  （调研 §四），**没有「进入视口」事件**——那需要 JS 读滚动位置，而微信禁
  `<script>`。loop 是纯声明式能做到的最接近近似，不是完整复刻竞品的滚动触发。
- ★ 退场段必须在循环边界前把 opacity 归 0 ★
  `repeatCount="indefinite"` 的边界会把值**跳**回第一帧。opacity 不先归 0 的话这个
  跳变肉眼可见（内容闪一下复位）；归 0 之后 transform 趁看不见跳回起点，完全无感。
  这也是 loop 模式的 values 必须是 4 段（`起点;终点;终点;起点`）而不是 2 段的原因。

- ★ 每项的 `<g>` 必须写 base `opacity="0"` ★：`begin="0.3s"` 在开始前不产生值，
  不写基值的话错峰的后几项在轮到自己前就是 opacity 1 + 无 transform 的终态
- `rotate` 的 values 必须带**旋转中心**（`角度 cx cy`），绕视图原点转会甩弧线

### `auto-motion` — 自动编排动效（9 个 effect 预设）

```js
{ type: 'auto-motion', effect: 'scale-in', items: [{ lines: ['一'] }], height: 500 }
{ type: 'auto-motion', effect: 'switch', trigger: 'click', mode: 'scale',
  items: [{ lines: ['A'] }, { lines: ['B'] }], hold: 2, cycle: 6 }
```

- `effect`：`scale-in`（0.6→1）/ `scale-out`（1→0.6）/ `center-shrink`（1→0.8，
  只缩不淡）/ `rotate-out`（绕画布中心转 `angle`）/ `slide-out`（按 `direction`
  位移 `distance`）/ `shake-out`（7 段固定抖动）/ `stamp-in`（外层 2→1 + 内层
  -15°→0° + 淡入）/ `limited`（显示 hold 秒后淡出）/ `switch`（点击切层）。
  非法值抛错
- `items` ≥ 1；`switch` 恰好 2 项。每项内容用 `lines` / `src` / `html` **恰好一种**：
  `lines` 走 SVG `<text><tspan leaf="">`，`src` 走 `bgImageLayer`，`html` 走
  `foreignObject`
- `trigger` 默认 `auto`（加载即播，无热区）；`click` 时**每个 item 的动画 `<g>`
  内自带全舞台透明热区**，内容组 `pointer-events:none`。不用共享顶层热区——
  SMIL 的 `begin="click"` 只被动画父元素子树内的点击触发
- `dur` / `delay` / `hold` / `cycle` / `stagger` / `easing` / `direction` /
  `distance` / `angle` / `from` / `to` / `height` / `width`；`items[i]` 可覆盖
  `dur` / `delay` / `distance` / `angle` / `from` / `to`
- ★ `switch` 的真实语义：**一次性 / 循环 + 自动回位，不是持久双向开关** ★
  底层 B 静态常显（`pointer-events:none`）；顶层 A 点击后 opacity `1;0;0;1`，
  **`dur` 秒内 A 由 1 淡到 0 → 保持 0 共 `hold` 秒 → 自 `dur + hold` 起淡回 1，
  到 `cycle` 时刻完全回到 A**。淡回**不是瞬时的**：淡回时长 = `cycle - dur - hold`。
  keyTimes = `0;dur/cycle;(dur+hold)/cycle;1`（动画自身 `dur = cycle`）；
  `hold:0` 时后两个分界点相等，组件给 `holdEnd` 一个 `1e-6` 极小平台保持 keyTimes
  严格递增。`cycle <= dur + hold` 时组件抛错（原文：`effect="switch" 的 cycle
  必须大于 dur + hold（当前 cycle=…，dur=…，hold=…；要留出 A 淡入的时间）`）。
  `restart="never"` 保证跑完后重复点击是 no-op；
  `loop:true` 时第一次点击启动无限循环。纯 SMIL 没有 id / 脚本 / 点击计数，
  做不到「点一下切 B、再点一下切回 A」
- ★ loop 边界纪律 ★ 出场类 `opacity` 用 `0;1;1;0`、transform 用
  `起点;起点;终点;起点`，首尾都停在不可见状态，`repeatCount="indefinite"`
  的边界不会闪一下全尺寸内容。`stamp-in` loop 同样把盖章动作放在可见段
  （`2;2;1;2` / `-15°;-15°;0°;-15°`）；`center-shrink` loop 用 `1;0.8;1;1`
  （缩→长回弹→停），避免末 4% 可见快弹回
- `click` + `loop:true` 只允许 `switch`；其余 effect 抛错（点击只触发一次，
  loop 会变成「永远不触发第二次」）。要循环请用 `trigger:'auto'`
- 11 条清单需求收成 effect 预设：`#339` / `#340` / `#142` / `#105` / `#2628` /
  `#2467` / `#2125` / `#1244` / `#1728` / `#6` / `#77`；编号和中文名可直接当
  `type` 写，preset 自动补齐 effect / trigger / mode 等默认值

### `nested-reveal` — 展开套展开

```js
{ type: 'nested-reveal', coverLines: ['外层封面'],
  inner: { type: 'reveal', coverLines: ['内层封面'], bodyLines: ['内层正文'], height: 300 } }
```

- `inner` 目前仅支持 `type:"reveal"`；缺 `inner` / 空 `coverLines` / 非 reveal 的 inner 都抛错
- 外层展开高 = 封面高 + 内层**展开后**的高，所以内层展开时刚好长在外层框里，不会被裁
- 两步手势不会互相打扰：外层折叠时内层封面被视口裁掉、点不到；外层的 height 动画是
  `restart="never"`，展开完永久冻住 → 之后点内层不会再触发它
- 画布 1:1（2026-10-30）后内层不再比外层窄：内层 svg 的 width 677 正好铺满外层
  foreignObject 的 677 单位，两层同宽（旧规约下内层会显示成 ≈ 611，窄 10%）
- 底层依赖 `reveal` 的 `bodyRaw`（原样透穿 HTML）。`bodyHtml` 是老写法，会把标签剥掉
  按字数粗切，往里嵌组件时内层 `<svg>` 会在生成期就被剥成文字

- **已知限制：收回后无法再次弹出。** SMIL 没有反向播放，`restart="always"` 能让
  弹出动画重跑，但重跑会把 P 打回 0 再升上来——返回那一刻 P 和 Q 同时在中点，
  乘积约 0.25，肉眼能看到一次闪烁。两害相权取「不闪」

## 三、通用约定

- 每个组件是 `(props) => html 字符串`，产出自带 `<mp-style-type>`；
  `render.js` 会剥掉块内那份，只在全文末尾留一份
- **画布 1:1**：顶层 `viewBox` 宽度 = svg 的 `width` 属性 = **677**（微信正文容器宽），
  `height` 直接写坐标系数值。缩放比恒为 1 —— 这是 2026-10-30 才定下来的：
  旧规约是「viewBox 750 + width 677 + height = viewBox高×677/750」，靠 0.9027 的
  缩放比工作；但**微信对 foreignObject 里的 HTML 不走 viewBox 缩放**（按 CSS px
  直接渲染），750px 内容落进 677px 容器宽出 10.8%，真机两次反馈「展开时继续变大」。
  画布与 width 一致后，缩不缩放都是 1:1，两个渲染器结果一致
- 图片一律 HTML `<img>` + `<span leaf="">` 包裹，不用 SVG `<image>`（href 被禁）、
  也不用 SVG **图形子元素**上的 `background-image`（连 Chrome 都不渲染，无盒；
  根 `<svg>` 元素上的背景图可用，见 `image-card` 的 `carrier:'svg'`）
- 轮播类组件少于 2 张图直接抛错
- 所有产物必须过 `lib/validate.js` 的检查（`tests/t_skill_components.js` 守着：
  无禁用属性、viewBox 宽 = width = 677、height ≤ viewBox 高、`tspan leaf`、
  `mp-style-type` 唯一且在末尾、SMIL 段数自洽、指示圆点住在帧层内（每层恰一枚、
  自身 opacity 1、`pointer-events:none`、无独立圆点行）、热区不重叠）

## 四、图片 src 的三种形态

| src | 插件行为 |
| --- | --- |
| `https://mmbiz.qpic.cn/...`（含 `mmbiz`） | 微信自有域名，跳过上传直接用 |
| `data:image/...;base64,...` | 自动上传到素材库 |
| 其他 http(s) URL | 先下载再上传到素材库 |
| 本地路径 `./a.png` | 不会自动处理，需用户在面板里手动选文件 |

## 五、组件状态总览

26 个组件全部实现并通过校验（`render.js` 的 REGISTRY 是唯一权威清单）：

`drag-carousel`、`swipe-gallery`、`auto-carousel`、`snap-gallery`、`layout-box`、
`tap-slider`、`tap-switch`、`reveal`、`card-flip`、`door-reveal`、`layer-reveal`、
`wipe-reveal`、`frame-anim`、`popup-card`、`nested-reveal`、`parallax-scroll`、
`motion-in`、`auto-motion`、`danmaku`、`svg-card`、`image-card`、`ghost-links`、
`zone-flip`、`clip-reveal`、`dismiss-overlay`、`spacer-collapse`

`ghost-links` 是唯一的「链接型」组件：它不演绎动画，只提供常驻可点的透明外链热区
（`opacity:0` 不阻止点击）。href 的双链路现状见上面它的小节——编辑器链路靠
foreignObject 豁免 scrub，发布链路未做真机验证。

`zone-flip` 是「N 态互斥」型：N 个状态层叠放 + 透明热区 `begin=click`，
任意时刻只有目标态可见；前进切换全程可用，回退到更浅态受 SMIL 平台限制
（见上面它的小节「与 a1 的差异」第 3 句）。

`clip-reveal` 是「图的长内容展开」型：折叠态露封面图，点击后扩张器的
`width` 从 100% 超慢涨到 expandPct%（高度按 viewBox 比例跟着涨），把零高壳里
藏着的全图自上而下露出来。与 `reveal`（动 height、内容 HTML、已真机验证）
按内容类型二选一；clip-reveal 只有本机 Chromium 证据，真机缺口见它的小节。

`dismiss-overlay` 是「开屏浮层退场」型：大负 `margin-top`
（`-(growPct×viewH/viewW)×100%`，与 growPct 耦合自算）把动画卡拉到文章顶上
盖住第一屏，点击后 width 撑大 + opacity 渐隐 + `<g>` 左移三段编排退场，
热区同步灭区、整块 inert。只有本机 Chromium 证据，真机缺口见它的小节。

`spacer-collapse` 是唯一的「布局工具型」组件，**不是读者效果**（a1 效果 6）：
一个百万像素级的 svg 在图片未加载完成时先把版面撑开、锁住滚动位置，加载后
0.3s 用 0.01s 把占位高度打到 0 并冻结，防内容跳动。读者看不到任何动画
（10ms 比一帧还短）——它的全部价值就是「不跳」，别当动效用，也别为它加
花哨动画。巨型 spacer（a6 的 33340 高）不在本组件范围。

`snap-gallery` 是「共享画布」型：a4 小米长图流 14 组在用的结构——第一帧不透明图
进 `height:0` 壳当共享画布（不占文档流高度但照样画出来），其余透明帧进 scroll-snap
横滚条、用 `-0.33vw` 负 margin 与画布同 y 同高叠上去，于是「章节标题钉住不动、
下面的卡片左右可滑」。同组帧必须同 `ratio`（viewBox 高相同才叠得齐）；第一帧须
不透明、其余须透明由调用方保证（滑帧 section 底色默认 transparent）。与另两种
轮播的分工见上面它的小节与 SKILL.md「三种轮播的分工」。

早期规划里的 `parallax` / `frame-animation` / `modal-poster` / `double-tap-like`
已分别落成 `parallax-scroll` / `frame-anim` / `popup-card` / `trigger:'dblclick'`；
`tab-switcher` 的能力由 `tap-switch`（点热区切任意内容）覆盖。

平台对标（哪些效果做了、哪些受平台限制做不了）见
内部调研记录（未随本次公开导出提供）。

新增组件前先在 `shared/wechat-limits.json` 确认所需属性在白名单内，
再在 `docs/COMPONENT_SPEC.md` 补 props 契约、在 `docs/WECHAT_LIMITS.md` 记录新边界。

## 六、Design Token 速查表

默认值全部来自 [`../lib/tokens.js`](../lib/tokens.js)（**唯一事实源**，组件不硬编码审美值）。
本表是 `SKILL.md` 同源不同详略——这里多一列「消费方」。

**「消费方」一列是 2026-11-14 对 `components/` 下每个源码文件逐个 grep `T.<path>`
得到的，不是推演的。**
写「无消费方」的叶子 token 仍然留在表里，因为它们是主题层
（`T.withTheme` / `capabilities.js` 的 `themeSchema`）的可覆盖面，删表是 spec 级变更；
`tests/t_tokens_guard.js` 有一份显式白名单登记它们，**新增无消费方 token 必须登记理由**。

### 六.1 色板

| token | 值 | 消费方 |
| --- | --- | --- |
| `color.night.bg` | `#12212b` | auto-motion / card-flip / danmaku / popup-card / reveal / wipe-reveal |
| `color.night.surface` | `#1b2f3d` | 无消费方（主题层可覆盖） |
| `color.night.ink` | `#f2f7f9` | 同 `night.bg` 那 6 个 |
| `color.night.muted` | `#9fb3bf` | 无消费方 |
| `color.paper.bg` | `#f7f9fa` | card-flip / frame-anim / layer-reveal / motion-in / popup-card / reveal / svg-card / tap-switch / wipe-reveal |
| `color.paper.surface` | `#ffffff` | 无消费方 |
| `color.paper.ink` | `#1f2d33` | 同 `paper.bg` 那 9 个 + layout-box |
| `color.paper.muted` | `#5c6b76` | layout-box（图片副说明） |
| `color.line` | `#e8e8e8` | 无消费方 |
| `color.lineNight` | `rgba(255,255,255,0.12)` | 无消费方 |
| `color.media` | `#fff` | auto-carousel / layer-reveal / popup-card / swipe-gallery / tap-switch（指示圆点、热区填充） |
| `color.placeholder` | `#f0f0f0` | auto-motion / dismiss-overlay / door-reveal / drag-carousel / frame-anim / image-card / layer-reveal / layout-box / motion-in / parallax-scroll / snap-gallery / svg-card / tap-switch / wipe-reveal（14 个，图未加载兜底） |
| `color.bubble` | `rgba(0,0,0,0.45)` | danmaku（气泡底） |

### 六.2 字号阶（5 阶上限）

| token | 值（size / leading） | 消费方 |
| --- | --- | --- |
| `type.hint` | 13 / 1.5 | layout-box（图片副说明） |
| `type.para` | 16 / 1.7 | reveal（正文；`bodySize` 冻结在此） |
| `type.item` | 20 / 1.6 | layout-box / svg-card（条目） |
| `type.lead` | 24 / 1.5 | auto-motion / card-flip / danmaku / frame-anim / layer-reveal / motion-in / nested-reveal / popup-card / reveal / tap-switch / wipe-reveal |
| `type.title` | 30 / 1.35 | card-flip / popup-card / svg-card（封面主标 / 卡片标题） |

### 六.3 间距阶（4px 网格）

| token | 值 | 消费方 |
| --- | --- | --- |
| `space.xs` | 4 | layout-box |
| `space.sm` | 8 | auto-motion / card-flip / frame-anim / layer-reveal / motion-in / popup-card / reveal / svg-card（多行 SVG `<text>` 行距） |
| `space.md` | 12 | 无消费方 |
| `space.lg` | 16 | svg-card（条目间距） |
| `space.xl` | 20 | motion-in / nested-reveal / reveal（内边距 / 项间距） |
| `space['2xl']` | 24 | card-flip / popup-card（内边距） |
| `space['3xl']` | 32 | 无消费方 |
| `space['4xl']` | 48 | svg-card（内边距） |

> `tap-switch` 与 `wipe-reveal` 的行距**还是裸 `8`**（与 `space.sm` 同值、未归口）。
> 这是已登记的待办，见 [`styling-rules.md`](styling-rules.md) §九。

### 六.4 圆角

| token | 值 | 消费方 |
| --- | --- | --- |
| `radius.none` | 0 | 无消费方（各组件默认不写圆角） |
| `radius.card` | 10 | svg-card |
| `radius.frame` | 20 | 无消费方 |
| `radius.pill` | `999px`（**字符串档**） | danmaku（气泡） |

### 六.5 动效

| token | 值（秒） | 消费方 |
| --- | --- | --- |
| `motion.dur.switch` | 0.4 | auto-motion / card-flip / dismiss-overlay / layer-reveal / popup-card / tap-switch / wipe-reveal |
| `motion.dur.expand` | 3 | reveal（慢展签名值） |
| `motion.dur.open` | 1.2 | clip-reveal |
| `motion.dur.grow` | 3 | dismiss-overlay（放大） |
| `motion.dur.float` | 1 | `P.floatLoop` 的默认时长（zone-flip 的 `float` 走它） |
| `motion.pace.carousel` | 1.2 | auto-carousel / swipe-gallery |
| `motion.pace.danmaku` | 6 | danmaku |
| `motion.pace.parallax` | 8 | parallax-scroll |
| `motion.pace.cardReveal` | 0.9 | svg-card（逐条点亮） |
| `motion.pace.zoneFade` | 0.3 | zone-flip |
| `motion.pace.banish` | 0.01 | clip-reveal / dismiss-overlay（灭区）+ `P.banishX` 默认 |
| `motion.curve.inOut` | `0.42 0 0.58 1` | auto-motion / card-flip / clip-reveal / door-reveal / layer-reveal / motion-in / parallax-scroll / popup-card / reveal / wipe-reveal（配 `P.splines(curve, n)`） |
| `motion.curve.out` | `0.22 1 0.36 1` | auto-motion（入场） |
| `motion.curve.expo` | `0.16 1 0.3 1` | 无消费方 |
| `motion.curve.collapse` | `1 0 1 0` | spacer-collapse（a1 效果 6 原参；2026-11-14 B2 新增） |
| `motion.stagger.item` | 0.25 | auto-motion / motion-in（错峰） |

### 六.6 文章精度常量

| token | 值 | 消费方 |
| --- | --- | --- |
| `article.canvas` | 677 | `P.WECHAT_BODY_WIDTH` 的来源（组件通过 primitives 间接消费） |
| `article.seam` | `-0.33vw` | 无消费方（推荐值；`image-card` 的 `seam` 默认仍关） |
| `article.seamPx` | `-1px` | clip-reveal（拼缝） |
| `article.walk.fps10` / `fps12` | 0.1 / 0.083 | 无消费方（`perFrame` 的取值指导） |
| `article.float.amp` | 12.5 | `P.floatLoop` 默认振幅（zone-flip 的 `float` opt-in） |
| `article.dot.r` / `gap` | 6 / 30 | tap-switch（指示圆点几何） |

> `snap-gallery` 的负 margin 拼缝**还是裸 `-0.33vw`**，没走 `article.seam` /
> `article.seamPx`；`frame-anim` 的 `perFrame` 默认值也没落到 `article.walk.*`。
> 同属已登记待办，见 [`styling-rules.md`](styling-rules.md) §九。

### 六.7 预览外壳系统层

`shell.*`（bg / surface / ink / line / muted / type / radius / sys 三态色）只进
[`../lib/render.js`](../lib/render.js) 的浏览器预览页，**不进文章**。组件一律不消费它。

### 六.8 消费规则

- props 覆盖写成 `props.x === undefined ? T.* : props.x`（`0` / `false` 是合法值，
  别用 `||`）。
- 新增组件禁止硬编码审美值；新增 token 必须有消费方（否则进 §六 的「无消费方」并登记理由）。
- 多段 `keySplines` 用 `P.splines(pair, n)`，不要手写 `'a;b;c'`。
- 时长 token 是**数字秒**，拼进 SMIL 前过 `P.fmtSec()`。
- 每个组件「该用哪些角色」的角色化配方见 [`styling-rules.md`](styling-rules.md) §八。

## 七、别名 / 编号（清单 → canonical type）

用户给的编辑器组件清单共 748 项、22 个类别。清单里的**中文名**和**编号**可以直接
当 `type` 写，渲染层自己归一化成 canonical type：

```json
{ "type": "无缝图（深色模式高亮）" }   // 清单中文名
{ "type": 1 }                          // 清单编号
{ "type": "drag-carousel" }            // canonical type
```

清单项带的 `preset` 是**默认 props**，spec 里显式写的同名 prop 覆盖它
（`{ "type": 1, "seam": "0" }` 的 seam 是 0，不是 preset 里的 -0.33vw）。
做不到的项**不悄悄降级**：直接报错，并说清是「已登记但未实现」还是「平台不支持」、
属于哪个族、优先级多少、还有哪三个组件最接近。

| canonical type | 清单里的叫法（编号 + 名字） |
| --- | --- |
| `auto-carousel` | #640 无限刷新（默认5图）、#782 循环刷新切换 |
| `auto-motion` | #105 限时可见、#77 点击撤场（默认向左）、#1728 单图旋转式切换、#142 中心缩小、#339 切换放大、#1244 全局缩小-消失、#2125 相对位移-消失（向上）、#340 切换缩小、#2467 盖章认证、#2628 抖动消失、#6 旋转撤场 |
| `card-flip` | #137 单面翻转（默认左右）、#67 双面翻转（默认左右） |
| `clip-reveal` | #5 点击-伸长 |
| `danmaku` | #229 弹幕（默认左移） |
| `dismiss-overlay` | #73 浮层 |
| `drag-carousel` | #130 汉堡包滑动（换汉包）、#68 汉堡包滑动（换堡）、#792 抖音滑动 |
| `frame-anim` | #2748 自定义高速序列帧（默认自动循环） |
| `ghost-links` | #2159 无图标超链接 |
| `image-card` | #1 无缝图（深色模式高亮）、#1153 背景图片 |
| `layer-reveal` | #2 渐进效果、#1016 层层点击进场（默认3图） |
| `motion-in` | #49 点击渐现、#522 点击浮现、#2372 滚动入场（默认从左至右）、#626 点击入场（默认向左）、#354 纵向位移、#355 横向位移、#271 单图渐现、#141 中心放大（默认初始可见）、#2177 放大出现、#464 自动出现、#2852 标题侧滑入场（默认由左向右） |
| `nested-reveal` | #1120 层层伸长（默认4图） |
| `parallax-scroll` | #1922 全局视差（默认10图）、#986 视差卡片（默认X轴倾斜） |
| `popup-card` | #17 弹出式海报、#539 热区型弹出式海报 |
| `reveal` | #2438 惊喜揭幕（默认向上）、#703 全名展开、#535 点击下拉信息框（下拉展示内容） |
| `snap-gallery` | #1659 客户/产品墙轮播（默认3图小程序） |
| `spacer-collapse` | #568 占位（默认透明）、#100 留白 |
| `svg-card` | #336 动态文本、#1311 E2星星评分 |
| `swipe-gallery` | #1937 渐现渐隐轮播（默认3图-小程序） |
| `tap-slider` | #815 汉堡包切换（默认横向）、#676 换装式点击切换（默认4组） |
| `tap-switch` | #48 点击切换、#751 连续切换、#972 拍一拍切换、#342 常规答题（默认上下2选项）、#2126 重置式连续切换器（默认4图） |
| `wipe-reveal` | #60 点击擦除（默认自下而上）、#1309 单图擦除（默认自下而上） |
| `zone-flip` | #1870 互斥翻牌（默认2图）、#639 二选一切换、#763 三选一切换、#1515 四选一切换 |

清单全貌（22 类的状态分布、20 个族、下一批待实现）见
[`component-roadmap.md`](component-roadmap.md)，机器可读版是同目录的
`component-roadmap.json`；命令行 `node cli.js roadmap [--json]`。

清单里**还没被现有组件覆盖**的项分两类：`planned`（需要新机制或新组件）与
`unsupported`（需要 JS / 随机数 / 真 3D / 音视频自动播放等微信正文不支持的能力）。
这两类在解析层直接抛错，不产出「长得不像」的降级产物。
