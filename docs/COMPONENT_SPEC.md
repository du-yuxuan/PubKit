# 组件规格

> 每个组件的 props 契约与微信约束依据。通用硬约束见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md)，不在此重复。
> 源码在 `skill/mp-wechat-layout/components/`，原子构造器在 `lib/primitives.js`；
> Agent 侧一页速查表在 [`component-catalog.md`](../skill/mp-wechat-layout/references/component-catalog.md)。
> **完整机器可读契约**（每个组件的 props 名称/类型/必填/默认值/取值范围 + 可主题化
> token 全表 + 块级保留键）用 `node skill/mp-wechat-layout/cli.js capabilities --json`。

---

## 通用约定

- 每个组件是 `(props) => html字符串`，产出自带 `<mp-style-type>`（渲染层会剥掉块内那份，只在全文末尾留一份）
- 顶层 `viewBox` 宽度恒为 **677**（微信正文容器宽）；reveal 家族不写 viewBox（高度动画，1:1 渲染）
- 图片赶走 `foreignObject` + HTML section 的 `background-image`（不用 `<img>`——会被图片组件双重缩放；不用 SVG `<image>`——href 被过滤）；drag-carousel 除外（正文流，无变换）
- 少于 2 张图的轮播类组件直接抛错（没有滑动意义）
- 所有产物必须过 `lib/validate.js` 的 12 项检查（`tests/t_skill_components.js` 守着）

---

## 块级 schema：theme / preset / overrides / style / raw

本文档描述的是**组件**的 props 契约；组件**外面**还套着一层渲染层自由度。
完整说明见 [`agent-freedom.md`](../skill/mp-wechat-layout/references/agent-freedom.md)，
这里只列 schema 形状（`doc` 与 `block` 两级）。

```jsonc
{
  "title": "文章标题",          // 必填
  "theme": { /* 见下 */ },      // 可选：文档级主题
  "blocks": [
    {
      "type": "image-card",     // 保留键：canonical type / 清单中文名 / 清单编号
      "preset": { "seam": "-1vw" },   // 保留键：这一块的默认 props（对象或清单编号/中文名）
      "overrides": { "seam": "0" },   // 保留键：最后一层覆盖（组件 props）
      "style": "border-radius:6px",  // 保留键：包裹层 <section> 的行内样式
      "rawHtml": "<p>…</p>",         // 保留键：逃生舱（与 rawSvg 互斥、不带 type）
      "rawSvg": "<svg …>…</svg>",    // 保留键：逃生舱

      "src": "https://…", "height": 300   // ← 组件 props（普通键）
    }
  ]
}
```

- **保留键**（`type` / `preset` / `overrides` / `style` / `rawHtml` / `rawSvg`）
  **不进组件 props**——组件只看见自己的参数。
- **props 覆盖顺序（低 → 高）**：组件自身默认值 → 别名 preset（`resolveType` 带回的那份）
  → `block.preset` → 顶层显式 props → `block.overrides`。
- **`theme` 的形状**：`{color: {...}, type: {...}, space: {...}, radius: {...}, motion: {...}}`，
  深合并到基准 token 表（`lib/tokens.js` 的 `T.BASE`）。`article`（画布与平台几何）与
  `shell`（预览外壳）**不可主题化**，给了就报 `THEME_NOT_ALLOWED`。
  主题只包住**组件渲染**：预览外壳（`renderPage` / `PAGE_CSS`）不参与。
- **`style` 落在包裹层** `<section data-block="N" style="…">`，属性值做 HTML 转义；
  超长或含 `javascript:` / `expression(` / `@import` / 标签的样式报 `STYLE_INVALID`。
- **`rawHtml` / `rawSvg`**：绕过组件注册表直接进正文，**但照样过 validate**——
  微信禁用构造照旧被报成 error。`payload.meta.components` 对它们记 `raw-html` / `raw-svg`。
- 不传 theme / 传空 theme / 不传任何一层时，产物与引入这套机制之前**逐字节相同**
  （`tests/t_skill_freedom.js` 守着）。

---

## 0. `drag-carousel` — 真正的左右滑动（推荐默认）

**这是唯一能用手指拖拽的组件。** 纯 CSS 原生横向滚动，零 JS。

```js
{ type: 'drag-carousel',
  images: [{ src, alt }],   // >= 2
  height: 500,              // 每帧高度（px）；纵向模式必填（固定视口高）
  snap: true,               // 松手吸附到整帧（默认开）
  showScrollbar: false,     // 是否露出滚动条（默认藏）
  snapStop: false,          // 吸附后禁止连滑多帧（a1 细节，默认关）
  seamFix: null,            // 负 margin 拼缝灭图间白缝（a2 手法，默认关）
  direction: 'horizontal',  // 'horizontal' | 'vertical'（默认 horizontal）
  framesPerView: 1,         // 一屏并排几帧（1–4 的整数，仅横向，默认 1）
  peek: 0 }                 // 下一帧露出容器宽的百分之几（0–80，仅横向，默认 0）
```

**两个扩权 prop（2026-11-02 新增，默认全关 = 既有产物零变化）**：`snapStop:true` 给
外层容器加 `scroll-snap-stop:always`（a1 的 scroll-snap 细节——松手吸附到位后禁止
一次惯性连滑过多帧）；`seamFix:'-1px'` 给外层容器加 `margin-top:{seamFix}`（a2 的
32 处 -1px 负 margin 拼缝手法，消灭图间白缝；语义同 `image-card` 的 `seam`）。

**方向 / 多帧 / 预感应（2026-11-13 新增，默认 horizontal / 1 / 0 = 既有产物逐字节相同）**：

- `direction:'vertical'` 把外层容器变成**固定视口高**的纵向滚动条（`overflow-y:scroll`、
  `scroll-snap-type:y mandatory`、`height:{height}px`），每帧 `display:block;width:100%;
  height:{height}px`，图片 `width:100%;height:100%;object-fit:cover` 铺满一屏。
  纵向**必须**显式给 `height`（有限正数）——缺了它没法定义「一屏一帧」，组件抛错。
- 横向帧宽 = `(100 - peek) / framesPerView` **百分比**（`framesPerView` 1–4 的整数，
  `peek` 0–80 的容器宽百分比）；两者同时给时先按帧数均分、再从总量里留出 peek。
  沿用 inline-block + 百分比宽，不引入 flex-basis / calc（见下方兼容细节）。
- **纵向 + `framesPerView>1` / `peek>0` 一律抛错**：纵向一屏一帧，并排与「露出下一帧」
  都没有语义。抛错而不是静默忽略——静默忽略会让调用方以为参数生效了。
- 默认值（horizontal / 1 / 0）时产物与旧版**逐字节相同**，既有调用方与单测回归网
  不受影响。

**原理**：外层 `<section style="overflow-x:scroll;white-space:nowrap;scroll-snap-type:x mandatory;width:100%">`
+ 每帧直接作为外层子元素，`display:inline-block;vertical-align:top;width:100%`
+ `scroll-snap-align:start`。三级百分比链——外层容器 `width:100%` → 帧 `width:100%`
→ 图 `width:100%;height:auto`——全部落在正文框宽上，任何设备都是「一帧铺满一屏」。
浏览器合成线程处理滚动，不需要脚本，X5/WKWebView 同样工作。

**为什么之前误判**：把「微信禁 JS」当成了「没有拖拽」。微信禁的是 `<script>`，
但原生滚动是浏览器的能力，不是脚本能力。

**微信兼容细节**（每条都是真机踩出来的）：
- **不用 `float`** —— 微信**明确丢弃**它，帧会退化成块级堆叠（竖排）；
- **不用 `flex-basis` 百分比** —— 微信可能丢弃，帧宽塌陷同样是竖排；
- **每帧宽度走百分比链**（外层容器 `width:100%` → 帧 `width:100%` → 图 `width:100%;height:auto`）：帧宽 = 容器宽 = 一帧铺满一屏；写死 677px 会被设备右缘裁掉一半（2026-10-31 订正，组件头注释有真机截图依据）；
- `white-space:nowrap` 放在**外层滚动容器**上（它才是行内格式化上下文），
  每帧用 `white-space:normal` 让帧内文字自己换行；
- 不用 `<div>`（微信会改写），只用 `<section>`；
- 图片走 `background-image:url(...)`（**不加引号**），比 `<img>` 少一道素材库替换
- `max-width:none !important` 用来抵消微信注入的宽度约束——校验器已特判，
  不会误报 `MAX_WIDTH`
- `scrollbar-width:none` 内联隐藏滚动条；微信会剥 `<style>` 所以不能用伪元素

**与官方排版 skill 的一致性**：本组件的结构与官方排版 skill
（`gzh-design`）的横向滚动组件完全一致，且该 skill 的确定性校验器
（`scripts/validate_gzh_html.py`）可用来校验本组件产物——它把
「float 不被支持」「div 会被改写」等列为 ERROR 级规则。

**边界**：不能嵌进 SVG 内部（SVG 里没有滚动容器）。那种场景退回到 `tap-slider`。

---

## 1. `swipe-gallery` — 自动播放图册（SMIL）

用户点名的核心组件。**自动播放 + 指示器同步**。

```js
{ type: 'swipe-gallery',
  images: [{ src, alt }],   // >= 2
  height: 1000,             // 单帧高度（px）
  perFrame: 1.2,            // 每帧停留秒数
  showDots: true,
  dotColor: '#fff' }
```

**结构**：外层 `<g>` 挂 `animateTransform` 跳帧平移；每帧一个 `<g transform="translate(i*677 0)">`（内部是色块 rect + 原生 SVG text，或 foreignObject + section 背景图）
跳帧平移；下方 `indicatorDots`。

**关键约束**：
- 帧动画与圆点**共享同一个 `dur`**（= `N * perFrame`）
- `keyTimes` 为 **N 段**，`values` 也为 N 段（`0,0; -677,0; …`）
- `indicatorDots` 不传 keyTimes 时按 count 现算，传了会校验段数

**注意**：本组件是 SMIL 模拟的自动播放。**真手指拖拽请用 `drag-carousel`**——
微信禁 JS 但不禁止原生横向滚动，拖拽是能做到的（见 `WECHAT_LIMITS.md` §四点五）。
本组件保留给「必须嵌在 SVG 内部、拿不到 HTML 滚动容器」的场景。

---

## 2. `auto-carousel` — 自动轮播（无缝循环）/ 走带（序列帧自播）

```js
{ type: 'auto-carousel',
  images: [{ src, alt, href, target }],   // >= 2；href 给了则该帧整帧可点
  height: 1000,
  perFrame: 1.2,
  showDots: true,
  dotColor: '#fff',
  seamless: true }          // false = 走带（a1/a6 序列帧原样）
```

与 `swipe-gallery` 同源，区别是**带回卷**：`values` 末尾追加一段 `0,0`，
共 **N+1 段**，`keyTimes` 同步 N+1 段。末段回到起点实现无缝循环。

指示器圆点数仍为 **N**（回卷点不占圆点），`dur` 与帧动画一致。

**逐帧外链（2026-11-13 新增）**：`images` 的每一项可带可选 `href` / `target`——
给了 `href` 就在该帧的 `foreignObject` 内包一层撑满视口的 HTML `<a>`，整帧可点、
跳到外链。三条硬约束：

- **锚点只存在于 `foreignObject` 内**：它由 `P.bgImageLayer` 的 href 通道生成在
  包住背景图的 fo 里，**绝不能在 svg 图层上写 href**——插件 `sanitizeSVG` 会剥
  SVG 侧的 id/class/href/xlink:*，但用 `!el.closest('foreignObject')` 把 fo 里的
  HTML 整棵排除在 scrub 之外（与 ghost-links / layout-box 同一条「href 只活在
  HTML 侧」的裁定）。
- `href` 必须是**非空字符串**（`null` / `undefined` 视为没给，产物走旧路径；
  空串 / 非字符串抛错）。
- `target` 可选，缺省 `'_blank'`（与 ghost-links / linkZone 同语义）；空串 / `null`
  则不写 `target` 属性。

缺省（images 里不带 href/target）时产物与旧版**逐字节相同**——单测用 sha256
基线钉住这条不变性。

### 2.1 `seamless: false` — 走带模式（2026-11-01 Task 6 扩权）

机制底本：a1 大疆 MicMini2S §效果 4「胶片走带自播」（×8，**八个实例全是 10fps**：
dur 1.8s×18 帧 / 2.8s×28 帧 / 4.2s×42 帧…每帧 100ms）与 a6 OPPO FindX10 §效果 ③
「`<image href>` 序列帧」（**12fps**：48 帧 / 4.00s）。controller 裁定（六篇横评
P1 表）：走带 = **无交互轮播的特例**，扩本组件、不新开 `filmstrip`。

| prop | 轮播（`seamless:true`，默认） | 走带（`seamless:false`） |
| --- | --- | --- |
| values 段数 | **N+1**（末段 `0,0` 回卷） | **N**（= 帧数，末段即末帧） |
| keyTimes 段数 | N+1，末段 = N/(N+1) | N，末段 = (N-1)/N（延伸到循环边界） |
| dur | (N+1) × perFrame | N × perFrame |
| 循环观感 | 跳回首帧重播 | 播完 indefinite 归零重播 |
| 圆点 | N 个（默认画，N ≤ 8 时） | 默认不画（N > 8）；显式可覆盖 |

- `perFrame` 语义 = **每帧秒数**：走带按帧率取档，**10fps 用 `0.1`**（a1 八个实例）、
  **12fps 用 `0.083`**（a6 48 帧/4s）。`dur = 段数 × perFrame`（fmtSec 收敛尾差）。
- `showDots` 默认策略：帧数 ≤ 8 默认画圆点（既有行为），**> 8 默认关**——走带
  18–42 帧时圆点没有意义（圆点比帧还密，每帧 100ms 轮换下只是糊成一片）。
  显式传 `true` / `false` 永远尊重。
- **a1 点名的纪律**：`calcmode="discrete"` 下 values 段数必须与帧数严格相等——
  少一段，最后一帧永远不显示，而且不报错。这正是走带不能用「N+1 段回卷」的原因：
  回卷段既让段数 ≠ 帧数，又在末帧与首帧之间多插一次跳变。

**与 a1/a6 走带原文的两处差异（记档，有意不复刻）**：
① 原文帧轨道步长 **2000**（a1 是 viewBox 宽 800 的 2.5 倍、a6 是 viewBox 宽 1080
的 1.85 倍）；离散跳帧下步长只影响轨道
总长度、不影响观感，本项目步长 = 帧宽 **677**（轨道紧贴，第 i 帧 offset = i×677，
画布 1:1 约定下的等价物）。
② 原文外层有「卡片底图（根 svg background-image）+ inset 视口（foreignObject
x=79 y=345 + border-radius:20px）」的窗口结构，走带轨嵌在视口里；本项目复刻取
**全幅紧贴轨道**（轨即画面，无卡片底图、无 inset 圆角视口）——窗口结构属 P2
锦上添花。另：原文帧载体是 `<image href>`，本项目用不了（href 被微信禁，见
`primitives.svgImageFrame` 注释），走 foreignObject + section 背景图。

---

## 3. `tap-slider` — 指示器点击滑帧

「左右滑动」的手动形态：点圆点/热区滑到指定帧。

```js
{ type: 'tap-slider',
  images: [{ src, alt }],   // >= 2
  height: 1000,
  transition: 0.4,          // 切帧过渡时长（秒）
  dotColor: '#fff' }
```

**结构**（2026-11-05 起，2026-11-14 补圆点）：N 个**并列的帧层 `<g>`**。
第 i 层 = 本帧内容组（`pointer-events:none`）+ 本帧透明热区 `<rect>` +
本帧指示圆点 `<circle>` + 一条 `begin="click"` 的 opacity 触发动画。
点第 i 个热区只触发第 i 层（SMIL 的 `begin="click"` 只沿祖先链触发），
**不再有**「独立图带 + 静态圆点行」。

**热区是重点**：
- 用 `primitives.splitZones(N, 677)` 把 677 均分成 N 个**整数区间**
- 首尾相接、总和精确 677、互不重叠
- 每个热区在**本帧层内**，热区垂直范围 `y = height-80, height=80`，覆盖圆点带
- 切帧目标 = 本帧层上的 opacity 动画：首帧 `values="1"`（no-op），其余
  `values="0;1"` + `calcMode="linear"` + `dur=transition` + `fill="freeze"`

**指示圆点（2026-11-14 审计 F1 修复）**：第 i 个圆点是第 i 个帧层的**最后一个
子元素**，自身恒 `opacity:1`、`pointer-events:none`。它的可见性完全由该帧层已有的
opacity 触发动画控制：初始只有第 0 层可见 → 只有第 0 个圆点；点第 i 个热区 →
第 i 层淡入 → 第 i 个圆点随之出现。帧层满幅且按文档序叠放，上层不透明内容会盖住
下层的圆点，视觉上只剩当前帧的圆点。**不要再把圆点画成独立的静态 `<g>` 行**：
兄弟圆点收不到点击，纯 SMIL 无法做「互斥点亮」（旧实现恒亮第一个）。
残余限制：某帧内容本身透明（`bg:'transparent'` 或 html 帧不带底色）时，下层
圆点可能从透明区域透出；图片帧 / 文字帧默认都有不透明底色。

**为什么必须用 `splitZones`**：把画布均分成 N 段时，除不尽的段长一旦按段独立取整，
总数就对不上——N=4 时 `677/4 = 169.25`，四段宽度各自 round 成 169，合计只盖住
**676px**，比画布窄 1px：按「起点 = round(i×677/4)」实算，区间是
`[0,169) [169,338) [339,508) [508,677)`——第 1/2 段与第 3/4 段边界都严丝合缝，
唯独第 2 段终点 338 与第 3 段起点 339 之间留下 **1px 死区（x=338）**，
那一列点下去不触发任何一帧。换个取整方式又会把边界挤成**重叠热区**，
重叠的热区会**互相吞掉点击**，正是调研 §八#5 明令禁止的。
`splitZones` 用累加余数法分配（`floor` 逐段切、末段吸收取整残余），
实跑 `splitZones(4, 677)` = 169/169/169/170，保证首尾相接、总和精确等于画布宽 677。

**★ 切帧用 `values`，不能用 `to`** ★（2026-10-29 真机：用 `to` 时点不动）：
微信的 SVG 引擎对 `animateTransform` 的 `to=` 支持不完整。调研文档与所有真机验证过的
组件（`swipe-gallery` / `auto-carousel` / `card-flip`）一律用 `values`。
本组件当前用帧层 opacity 的 `values`（首帧 `"1"`、其余 `"0;1"`）+
`calcMode="linear"` + `fill="freeze"`，点一下淡入到那一帧并冻住；同一条
`values` 纪律在 `tap-switch`（§6）上同样成立。

**热区垂直位置**：`y = height-80, height=80`，覆盖圆点所在带，保证点圆点也触发。

**⚠ 历史缺陷与现状（2026-11-02 落档 → 2026-11-05 修复 → 2026-11-14 补圆点）**：
旧结构「每个热区各挂一条 sibling `animateTransform`」在纯 SMIL 下表达不出
「点哪个热区就切到哪一帧」——同一元素上多条同 `begin` 的动画按「begin 时间 +
文档序」决胜，真实 Chrome 实测点任何热区都跳最后一帧。2026-11-05 起已改成
「每帧一个并列 `<g>` + 每层只放一条 `begin="click"` 的 opacity 动画」，靠 SMIL
的祖先链规则做到点哪切哪（详见 §18「每层只放一条触发动画」条）。2026-11-14
审计又发现圆点恒亮第一个（F1），已把圆点并入各自帧层，让它跟着层动画亮；
点击切帧本身与圆点指示现在都符合预期。

---

## 4. `reveal` — 点击展开（容器变高式）

```js
{ type: 'reveal',
  coverLines: ['封面第一行', '封面第二行'],   // 必填，点击热区
  bodyLines:  ['正文第一行', '正文第二行'],   // 必填，展开后露出
  dur: 3,                     // 秒
  easing: true,               // 贝塞尔缓动
  coverBg: '#12212b',         // 封面底色（不透明）
  bodyBg:  '#f7f9fa' }        // 正文底色
```

> **展开 = 长高，不是淡出。**
>
> 用户反馈过「展开应该是从上到下展开下面更多的内容，而不是平铺」。
> 淡出是平铺的，展开必须是**高度增长**：上方露出更多内容，下方被推走。
>
> 机制：外层 `section` 只装一个 `<svg>`，`svg` 的 `height` 被 `<animate>` 从折叠高
> 拉到展开高 → `section` 跟着变高 → 下方内容被推下去；
> 同时遮罩矩形淡出（opacity 1→0），正文露出来。

**内容一律用 HTML，SVG 只当动画层**（2026-10 真机 + 像素级实测，见
[`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.5）：

| 写法 | 实测结果 |
| --- | --- |
| SVG 图形**子元素**（`<rect>`/`<circle>`/`<path>`）+ CSS `background-image` | ❌ 连 Chrome 都不渲染（中心像素 = 黑，无盒）；**根 `<svg>` 元素 ✅ 平反**（background-image 正常渲染，replaced element 有盒，见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.9①） |
| SVG 原生 `<text>`（**有 viewBox** 的 svg） | ✅ **平反（正常）**，且是 viewBox 组件唯一可靠的文字写法 |
| HTML `<img>` / `<foreignObject>` 里的 HTML（**无 viewBox** 的 svg） | ✅ 正常 |
| `<foreignObject>` 里的 HTML **子元素**（**有 viewBox** 的 svg） | ❌ **整个被丢弃**，只剩 section 背景色 |

> **已被证伪的旧结论**：仓库原先写「foreignObject 里的 HTML 会被微信展平」——
> 那是错的。正文区里 foreignObject **完整保留**（`DOM_ANALYSIS.md` §5 实测）。
> 真正会被展平的是 SVG 的 `<text>`。

**结构**：

```
外层 section（overflow:hidden）
└─ <svg width="677" height="折叠高">   ← 无 viewBox：用户单位 = px，无缩放路径
   ├─ <animate attributeName="height">      ← 撑开 → 下方被推下
   ├─ <foreignObject>…<p>正文</p></foreignObject>
   └─ <g><rect 遮罩/><animate opacity/></g>   ← 淡出 → 露出正文
```

**正文为什么用「行」**：内容用 HTML 承载（可正常排版），但组件按「每行一句」的
粒度拼段落，好处是高度好算、不会溢出：

| props | 含义 |
| --- | --- |
| `coverLines` / `bodyLines` | 字符串数组，每行一句（推荐） |
| `coverText` / `bodyText` | 一段文字，组件按字数粗切行（`charsPerLine` 控制字数） |
| `coverHtml` / `bodyHtml` | 旧写法，剥标签后按字数粗切（保留兼容） |
| `collapsedHeight` / `expandedHeight` | 手动指定折叠/展开高度（默认按行数算） |

**缓动**：`easing: true` 时加 `calcMode="spline"`
+ `keySplines="0 0 1 1;0.42 0 0.58 1"` + `keyTimes="0;0.0025;1"`。
`primitives.smilAnimate` 与 `smilAnimateTransform` 都会在用 spline 却没给
keySplines 时直接抛错——浏览器遇到这个组合会**丢弃整条动画声明**
（`<animate>` 退化成线性，`<animateTransform>` 则完全不触发），这是真实踩过的坑。

**段数必须三者对齐**：`values.length === keyTimes.length`，
且 `keySplines` 段数 = `keyTimes` 段数 − 1。本组件固定用 3 / 3 / 2 段。
段数不匹配时浏览器**不报错、不降级，而是让整条动画静默失效**——
只能靠真实点击断言发现（见 `tests/e2e/verify12.js`）。

**事件归属**：SMIL 的 `begin="click"` 只对**祖先链**上的元素生效（兄弟不触发），
所以遮罩矩形与 `<animate>` 必须同处一个 `<g>`；`<animate>` 作用于**自己的父元素**。

---

## 5. `card-flip` — 翻牌 / 点击显示答案

```js
// 单张
{ type: 'card-flip',
  frontLines: ['问题'],
  backLines:  ['答案'],
  width: 677, height: 400 }

// 多张
{ type: 'card-flip',
  cards: [{ frontLines, backLines }, …],
  height: 300 }              // 每张牌等高
```

**正反面文字用原生 SVG `<text><tspan leaf="">`**（viewBox svg 里 foreignObject 的 HTML 子元素真机上被丢弃，见
[`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.6）。

**结构**：每张牌 = 底层答案（底色 `rect` + `centeredTextLines` 原生文字）+ 顶层正面层
（`<g>` 包住 opacity 动画 + 底色 `rect` + `centeredTextLines` 原生文字），垂直堆叠；
第 i 张占 `[i*h, (i+1)*h)`。⚠ 文字必须传 `y: i*h` 偏移，否则每张牌的字都居中在画布顶部、幂幂重叠。

**翻面与展开的视觉区别**（用户反馈过「没区别」，后又要求「更美观一些，比如只是淡隐」）：

| | 机制 | 观感 |
| --- | --- | --- |
| `card-flip` | 正面层整体 opacity `1 → 0`（前 30% 停住） | 交叉淡入；答案层本就铺在底下，自然透出 |
| `reveal` | `height` 增长 | 容器长高，下方内容被推下去 |

旧实现是 `scaleX 1 → 0 → -1` 的 3D 翻面，已废弃：侧立帧整张卡消失（观感是“闪一下没了”），且微信对负 scaleX 会让 foreignObject 里的文字镜像抖动。

**事件归属**：淡隐动画写在正面层的 `<g>` 内（`<animate>` 作用于自己的
的父 元素）；点击落在正面的 `rect` 或文字上时，事件沿祖先链冒泡到 `<g>` 命中动画。

段数约束同 `reveal`：`values` / `keyTimes` / `keySplines` 三者必须对齐
（淡隐是 `1;1;0` = 3 / 3 / 2 段），否则整条动画静默失效。

**多张时的约束**：各牌的遮罩矩形垂直区间**严格不重叠**（第 i 张占 `[i*h, (i+1)*h)`），
这是调研 §五#3「热区不重叠、编号严格对应、图片尺寸一致」的要求。
`tests/t_skill_components.js` 会解析 x/y/width/height 算区间断言。

---

## 6. `tap-switch` — 点击切换任意内容

`tap-slider` 的通用版：每项可以是**文字、图片或 HTML**，点热区切到对应帧。
（`tap-slider` 现在就是它的图片简写——同一份 props 走同一条代码路径，
`tests/t_skill_components.js` 直接断言两者产物逐字节相等。）

```js
{ type: 'tap-switch',
  items: [{ lines: ['选项一'], bg: '#eef' },   // 文字项
          { src, alt, bg },                    // 图片项
          { html: '<p>…</p>' }],               // HTML 项（按 html/src/lines 优先级）
  height: 600,
  transition: 0.4,          // 切帧过渡时长（秒）
  dotColor: '#fff' }
```

**结构**：与 `tap-slider` 同源——N 个并列的帧层 `<g>`。每层 = 本帧内容组
（`pointer-events:none`）+ 本帧透明热区 `<rect>` + 本帧指示圆点 `<circle>` +
一条 `begin="click"` 的 opacity 触发动画；点第 i 个热区只触发第 i 层
（SMIL 祖先链规则）。指示圆点自身恒 `opacity:1`，跟着所在帧层的 opacity 动画
显示（2026-11-14 审计 F2 修复；机制与 §3 `tap-slider` 完全相同）。

**约束**：
- `items` ≥ 2，否则抛错（少于 2 项没有切换意义）
- 热区仍由 `primitives.splitZones(N, 677)` 均分：整数区间、首尾相接、
  总和恰 677、互不重叠（重叠会互相吞掉点击）
- ★ **切帧用 `values`，不用 `to`** ★：微信的 SVG 引擎对 `animateTransform` 的
  `to=` 支持不完整，2026-10-29 真机实测用 `to` 时**完全点不动**，换成 `values`
  后正常。本组件当前用帧层 opacity 的 `values`（首帧 `"1"`、其余 `"0;1"`）+
  `calcMode="linear"` + `fill="freeze"`；点一下淡入到那一帧并冻住
- 文字项 = 底色 `rect` + 原生 SVG `<text><tspan leaf="">`；
  图片项 = `foreignObject` + 一个**无子元素**的 `section` 扛 `background-image`
  （见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.4c 图片节：`<img>` 会被图片组件双重缩放）

**⚠ 历史缺陷与现状（同 §3 `tap-slider`）**：旧 sibling `animateTransform` 结构
点任何热区恒跳最后一帧，2026-11-05 已改成「帧层叠放 + 每层一条触发动画」；
2026-11-14 审计 F2 又修了「圆点恒亮第一个」——圆点并入各自帧层，跟着层动画亮。
`tap-slider` 与本节产物逐字节相等，两处同源同修。残余限制：某帧内容透明时，
下层圆点可能透出（详见 §3）。

---

## 7. `layer-reveal` — 逐层点击揭晓

N 层叠放，点一次揭掉当前层，露出下一层（竞品「逐层点击展开」）。

```js
{ type: 'layer-reveal',
  height: 400, dur: 0.5,
  layers: [{ lines: ['第一层'], bg: '#12212b', color: '#fff' },
           { lines: ['第二层'], bg: '#cfe3ff' }] }
```

**结构**：每层 = 一个 `<g>`（内容 + 淡出动画 + 位移动画 + 铺满的热区 rect）。
**层的绘制顺序是反的**：`layers[N-1]` 先画（最底），`layers[0]` 最后画（最上）
→ 初始看到的是第一层，点一次揭第二层。

**约束**：
- `layers` ≥ 2，否则抛错
- 只有「有下一层可揭」的层带动画与热区：N 层 → N−1 组。最后一层不带动画
- ★ **热区必须自带 `height` / `width` → 0 的子动画** ★：`opacity` 淡到 0 的
  元素**仍然挡住点击**（opacity 不影响命中测试）。不把热区失效掉，淡掉的那层
  会继续吞掉下一层的点击。配套再把整组 `translate 0 → -层高` 挪出视口
- 文字层 = 底色 rect + 原生 SVG `<text>`，不用 foreignObject
  （viewBox svg 里 foreignObject 的 HTML 子元素真机上被丢弃）

---

## 8. `wipe-reveal` — 逐条擦除揭晓

把内容盖成 N 条不透明带子，点一条擦一条（竞品「多次点击竖向擦除换图」）。

```js
{ type: 'wipe-reveal',
  bands: 3, height: 600, cover: '#12212b', dur: 0.5,
  content: { lines: ['擦开后看到的内容'], bg: '#f7f9fa' } }
```

**结构**：内容层（底色 rect + 原生 SVG `<text>`，或 `src` 走
`foreignObject` + 无子元素 section 背景图）画在最底层，上面盖 `bands` 条
不透明带子，每条是一个 `<rect>`。

**约束**：
- ★ **`<animate attributeName="height">` 必须是 `rect` 的直接子元素** ★
  （调研 §五#2 的原生写法）：`<animate>` 作用于自己的父元素，于是
  「点哪条擦哪条」不需要额外热区
- 带子的 `y` / `height` 由 `primitives.splitZones(bands, 内容高)` 分配：
  **首尾相接、总和恰为内容高、互不重叠**（§八#5）
- ★ **只能「从下往上擦」** ★：实测 SMIL 里 `<rect>` 上**只有 `height` /
  `width` 能被动画**，`x` / `y` 动画写了静默失败。想从上往下擦，
  改成「一层盖整块、点一次 height 归零」
- `bands` ≥ 1；`bands: 0` 也必须抛错（falsy 陷阱：`props.bands || 3`
  会把 0 悄悄换成默认值）

---

## 9. `frame-anim` — 序列帧动画（GIF 替代）

静帧堆叠 + opacity 动画按 keyTimes 错峰，模拟 GIF 播放。

```js
{ type: 'frame-anim',
  height: 600, perFrame: 0.5, loop: true,
  frames: [{ src, alt, bg },          // 图片帧
           { lines: ['文字帧'], bg: '#eef' },
           { html: '<p>…</p>' }] }
```

**为什么不用 GIF**：微信会压缩降质 GIF，而序列帧是普通素材图，不被压。

**结构**：所有帧叠在同一个位置，每帧一个 `<g>` + 一条 opacity 动画，
`calcMode="discrete"` + `dur = N × perFrame` + `repeatCount="indefinite"` 循环播放。

**约束**：
- `frames` ≥ 2，否则抛错
- ★ **非首帧的 `<g>` 必须写 base `opacity="0"`** ★：`begin` 不是 `0s` 时，
  动画开始前元素显示基值，不写的话所有帧会同时叠在上面
- ★ **首/末帧的动画是 2 值 2 keyTimes（1 段），中间帧是 4 值 4 keyTimes（3 段）** ★
  末帧若写成 `"0;0;1"` + `"0;t0;1"`（3 个值只有 2 段），第三个值**永远走不到**
  → 末帧不显示。实测 4 帧动画有 1/4 的时间全黑
- `begin` 默认 `'0s'`（自动播放）；给 `'click'` 就是「点一下才开始」
- 只动画 opacity，不动画 width：`<animate attributeName="width">` +
  `repeatCount="indefinite"` 在 2022.3 后循环会失效（保存时被改成 `undefined`）

---

## 10. `popup-card` — 点击弹窗海报

封面上一张海报，点热区弹出大图/长图，点返回区收回（调研 §五#3）。

```js
{ type: 'popup-card',
  height: 800, dur: 0.5,
  coverLines: ['点我弹出'],        // 必填，封面层是点击热区
  popupLines: ['海报内容', '点一下返回'] }
```

**结构**：**嵌套两层 `<g>`**——外层 P 管「弹出」（opacity 0→1），
内层 Q 管「返回」（opacity 1→0）。

```
<svg>
 底层：封面（不透明 rect + 原生 SVG 文字）——始终铺着，被弹窗层盖住
 ├─ <g opacity="0">  ← 弹窗层 P
 │   ├─ <animate opacity 0;0;1  begin=click/>   ← 弹出
 │   ├─ <rect 触发热区（透明）/>                  ← 在 P 内、Q 外
 │   └─ <g>        ← 弹窗内容 Q
 │       ├─ <animate opacity 1;1;0  begin=click/>  ← 返回
 │       ├─ <rect 弹窗底板/> + <text>内容（原生 <text><tspan leaf="">）
 │       └─ <rect 返回热区（透明）/>               ← 在 Q 内
```

**★ 本组件零 foreignObject，文字一律原生 SVG `<text><tspan leaf="">`** ★
（封面层与弹窗层都是「底色 rect + 原生文字」，见 `popup-card.js` 的
`cover` / `popupInner` 两段构造）。理由与 §6 `tap-switch` / §7 `layer-reveal` /
§8 `wipe-reveal` 同源：viewBox svg 里 foreignObject 的 HTML **子元素**
（`<p>` / `<span leaf="">` 文字）在真机上被丢弃，只剩 section 自己的背景色
（2026-10-31 真机反馈「翻牌卡片没有字」，截图证据是矩形渲染了、文字没渲染），
所以带 viewBox 的组件文字一律改原生 SVG。

**为什么必须嵌套**：`begin="click"` 只对**祖先链**上的动画生效。
触发热区在 P 内、Q 外 → 只触发弹出；返回热区在 Q 内 → 触发返回
（也冒泡到 P，但 P 已冻住，无感）。两个热区放进同一个 `<g>` 就分不开了。

**约束**：
- `coverLines` 必填（空封面抛错）；`popupLines` 可空——**本组件没有图片入参**
  （`popup-card.js` 只认 `coverLines` / `popupLines` 与配色字号，无 `src` / `image`），
  `popupLines` 为空时弹窗层只剩一块底板矩形、没有文字
- ★ **弹窗层 P 必须写 base `opacity="0"`** ★：`begin="click"` 在点击前不产生值，
  不写基值的话弹窗层初始就可见，整个组件一上来就是展开态
- 返回热区自带 `height` / `width` → 0 的子动画（opacity 淡到 0 仍挡点击）
- **已知限制：收回后无法再次弹出。** SMIL 没有反向播放；`restart="always"`
  能让弹出重跑，但重跑把 P 打回 0 再升上来——返回那一刻 P 和 Q 同时在中点，
  乘积约 0.25，肉眼能看到一次闪烁。两害相权取「不闪」

---

## 11. `parallax-scroll` — 自动视差 / 倾斜视差

多层以不同速度平移制造景深（竞品「横向滑动视差排版」「倾斜视差滑动」）。

```js
{ type: 'parallax-scroll',
  height: 500, dur: 8, tilt: 3,
  layers: [{ src, alt, bg, speed: 0.4 }, { src, alt, bg, speed: 1.0 }] }
```

**结构**：每层画**两份拷贝**（x=0 与 x=677），`animateTransform translate
0 → -677` + `repeatCount="indefinite"`。第一份移出视口时第二份补位，
看不出接缝。倾斜（`tilt`）是 skewX 往复，挂在**外层 `<g>`**。

**约束**：
- `layers` ≥ 2，否则抛错（单层没有视差可言）；数组顺序即绘制顺序，第一个在最底
- **速度差靠时长实现，不靠距离**：时长 = `dur / speed`（speed=1 用基准时长）。
  所有层都平移一个拷贝宽——靠距离会破坏无缝性
- ★ **拷贝宽 = 视口宽 677，一度都不能比视口宽** ★（2026-10-31 真机反馈
  「图片宽度还是比屏幕宽」）：微信**不把 foreignObject 内容裁进其边界**，
  按 CSS px 直接渲染，拷贝宽出多少就横向溢出多少
- ★ **倾斜与平移必须挂在嵌套的两层 `<g>` 上** ★：同一个元素上挂两条
  `animateTransform` 会互相覆盖（SMIL 默认非 additive）
- ⚠ 拷贝宽 = 视口宽时，倾斜会让上下边缘横移 `tan(tilt) × height` px、
  左右露出底层背景（3° + 420 高 ≈ 22px）。覆盖它需要比视口更宽的内容，
  与「不溢出」不可兼得 → tilt 宜小（≤2°）或为 0（默认值就是 0）
- ⚠ **这是自动播放式视差，不是跟手视差**。真视差要把手指位移喂给各层，
  SMIL 的时间轴是预定义的、读不到触摸位置——那需要 JS，而微信禁 `<script>`

---

## 12. `danmaku` — 图片弹幕

文字 / 图片气泡从右往左飘过，叠加在底图上（135「图片弹幕」）。

```js
{ type: 'danmaku',
  height: 500, tracks: 4, dur: 6, bg: '#12212b',
  items: [{ text: '第一条' }, { text: '第二条', bg: 'rgba(0,0,0,0.6)', color: '#ffe9c9' }] }
```

**结构**：每条弹幕 = **嵌套两层 `<g>`**——外层挂循环平移动画，
内层 `<g transform="translate(677 y)">` 把内容放到右侧屏幕外。
平移量 = 677 + 自身宽 → 内容刚好完全移出左边界时循环归位，看不出接缝。

**约束**：
- `items` ≥ 1；`text` 不能为空（空串抛错）。也可给 `src` 当底图，否则用纯色 `bg`
- `tracks` ≥ 1；**`tracks: 0` 必须抛错**——用 `props.tracks || 4` 会把 0
  这个 falsy 值悄悄换成默认值 4，非法输入永远不报错
- 轨道：第 i 条占第 `i % tracks` 条，垂直均分、留 8% 上下边距
- 节奏：时长 = `dur × (0.8 ~ 1.2)`，**确定性伪随机**（黄金比例取模）——
  完全同速会像传送带；但不能用 `Math.random`，否则产物不可复现、测试没法断言
- ★ **为什么必须嵌套两层 `<g>`** ★：`<animateTransform>` 会**覆盖**元素自己的
  `transform` 属性（SMIL 默认非 additive），定位与动画不能挂同一个元素
  （与 `parallax-scroll` 的 tilt/translate 同一个坑）
- **性能注意**：每条弹幕 = 2 层 `<g>`（动画层 + 定位层）+ 1 个 `animateTransform`
  + 1 个 `foreignObject`（气泡内容）。竞品案例有用到几十条的，
  但微信的 X5 / WKWebView 上元素越多掉帧越明显，**建议 ≤ 12 条**

---

## 13. `motion-in` — 入场动效（旋转 / 滑出 / 淡入 / 放大）

```js
{ type: 'motion-in',
  effect: 'rotate',        // rotate / slide-up / slide-left / zoom / fade
  stagger: 0.3,            // 第 i 项起步延迟 = i × stagger（秒）
  trigger: 'loop',         // loop / load / click / touch
  cycle: 6, dur: 1,        // 循环一轮总时长 / 入场段时长
  height: 300,
  items: [{ lines: ['一'], bg: '#eef' }, { lines: ['二'], bg: '#efe' }] }
```

**每项 = 两层 `<g>`**：外层 `<g opacity="0">`（动画层）+ 内层
`<g transform="translate(x 0)">`（定位层）。机制上就是「一条
`animateTransform` + 一条 opacity」，工作量在把几种效果的参数配对搞对：

| effect | animateTransform | 配 opacity |
| --- | --- | --- |
| `rotate` | `type="rotate"` −180 → 0（绕自身中心） | 0 → 1 |
| `slide-up` | `type="translate"` 0,H → 0,0 | 0 → 1 |
| `slide-left` | `type="translate"` W,0 → 0,0 | 0 → 1 |
| `zoom` | `type="scale"` 0.6 → 1 | 0 → 1 |
| `fade` | 不需要 transform | 0 → 1 |

**约束**：
- ★ **每项都必须写 base `opacity="0"`** ★：`begin` 非 `0s` 时动画不产生值，
  不写基值的话错峰的后几项在轮到自己前就是 opacity 1 + 无 transform 的终态
- `rotate` 的 values 必须带**旋转中心**（`角度 cx cy`）——绕视图原点转会甩弧线
- 错峰用 SMIL 的**时钟值偏移**（`begin="0.3s"` / `begin="click+0.3s"`），
  不用「上一条结束事件」链式触发（那要求 WeChat 实现 beginEvent，风险更高）
- ⚠ **click 模式下 stagger 不级联**：`begin="click+0.3s"` 的含义是
  「点击落在该 animate 父元素的子树内且再过 0.3s」，每项的动画挂在它自己的
  `<g>` 上，点第一项只触发第一项。要级联入场请用 `'loop'` 或 `'load'`
- ★ **默认 `trigger:'loop'` 而不是 `'load'`** ★（2026-10-30 用户实测反馈）：
  `begin="0s"` 的动画在 **SVG 加载时**就跑完，组件放在长文靠下位置时用户滚到那儿
  什么都看不到。循环重播保证最多等一个 `cycle` 就能看到入场。
  **滚动触发做不到**——SMIL 没有「进入视口」事件，那需要 JS
- ★ **退场段必须在循环边界前把 opacity 归 0** ★：
  `repeatCount="indefinite"` 的边界会把值**跳**回第一帧，opacity 不先归 0 的话
  这个跳变肉眼可见（内容闪一下复位）。loop 模式的 values 必须是 4 段
  （`起点;终点;终点;起点`）：入场 → 停留 → 退场 → 复位
- 非法 `effect` / 空 `items` / 非法 `trigger` 都抛错

---

## 14. `nested-reveal` — 展开套展开

外层展开后，里面还能再展开一次（E2「展开套展开」）。

```js
{ type: 'nested-reveal',
  coverLines: ['外层封面'],
  inner: { type: 'reveal', coverLines: ['内层封面'], bodyLines: ['内层正文'], height: 300 } }
```

**实现是 `reveal` 组合，不是新机制**：把内层 reveal 的 HTML 原样嵌进外层
reveal 的正文区（`bodyRaw`，见 §4 的 `bodyRaw` 说明），外层的高度按
「封面高 + 内层**展开后**的高」算——内层展开时刚好长在外层框里，不会被裁。

**约束**：
- `inner` 目前**仅支持 `type:"reveal"`**；缺 `inner` / 非 reveal 的 inner /
  空 `coverLines` 都抛错
- 外层展开高 = 封面高 + 内层展开高（注意 `reveal` 的 props 语义：
  `collapsedHeight` 是封面段高、`expandedHeight` 是正文段高，
  `fullH` = 两者相加，算的时候不能把封面加两遍）
- 两步手势不会互相打扰：外层折叠时内层封面被视口裁掉、点不到；
  外层的 height 动画是 `restart="never"` + `fill="freeze"`，展开完永久冻住
  → 之后点内层不会再触发它
- 画布 1:1 后内层不再比外层窄：内层 svg 的 width 677 正好铺满外层
  foreignObject 的 677 单位，两层同宽（旧 750 规约下内层会显示成 ≈ 611）
- 底层依赖 `reveal` 的 `bodyRaw`（原样透穿 HTML）。`bodyHtml` 会把标签剥掉
  按字数粗切，往里嵌组件时内层 `<svg>` 会在生成期就被剥成文字

---

## 15. `svg-card` — 纯 SVG 图解卡片（逐条点亮，零点击）

E2 流派「一张卡一个 viewBox svg」：文字全原生 `<text><tspan leaf="">`，
动效是「逐条点亮」的定时循环。**没有任何点击交互**——读者往下滑自然看完，
不需要找地方点。

```js
{ type: 'svg-card',
  title: '图解标题',                 // 可选，排在条目上方
  height: 720,
  items: [{ text: '第一条' }, { text: '第二条', color: '#47423B' }] }
```

**产物形态**：`<svg viewBox="0 0 677 H" width="677" preserveAspectRatio="xMidYMin slice">`，
**不写 `height` 属性**（微信把 svg 盒钳到正文框宽时不缩 height，写了会比按比例
应有的高一截、背景图被 `cover` 裁放大）。图层序自底向上：
背景图 → 卡片 rect（圆角裁切）→ 遮罩 → 标题 → 各条目。

**布局算法**：一个 cursor 从上往下走，标题与每条各占一行盒
（盒高 = 字号 × 1.7），盒间用 `gap` 隔开，`centeredTextLines` 负责把单行文字
在盒内水平 + 垂直居中。收尾减去最后一次多算的 `gap` 得到内容底边。

**为什么文字必须是纯 SVG，不能走 foreignObject**：真机上 viewBox svg 里
foreignObject 的 HTML **子元素**（`<p>` / `<span leaf="">` 文字）会被丢弃，
只剩 section 自己的背景色（2026-10-31 两轮真机反馈「翻牌卡片没有字」
「三条带子那里前面还是没有文字」，截图证据是矩形渲染了、文字没渲染）。
E2 流派参考案例（`mp.weixin.qq.com/s/lcIkBMOKHSvkRYELgkduMg`）30 张卡
**490 个 `<text>`** 全是原生 SVG 写法，已发布文章里渲染正常。
分析见 `立项调研资料：案例分析-E2动态图解卡片.md`。

**共享时钟（本项目最易做错的一处）**：每条一个 opacity 动画，共用**同一个
`dur` + 同一套 `keyTimesFor(n)`**，`calcMode="discrete"` 下值 j 作用于
`[keyTimes[j], keyTimes[j+1])`——只有时钟相同，各自的 `1` 才会落在同一组
离散区间上依次点亮。每条一律 `begin="0s"`。段数取 **n 段而非 n+1 段**：
多出来那段落在 `t=1` 处没有区间可占（与指示器圆点同一条约束）。
时钟由 `primitives.stageRevealPhase` 统一产出。

**约束**：
- `items` 必填：空数组、空 `text` 都抛错
- ★ **切行是调用方的契约** ★：SVG `<text>` 没有自动换行，`items[i].text`
  给多长就排多长，超宽会横向溢出画布——本组件**不切行也不截断**
  （测试「长条目不折行」把这条钉死了）
- `height` 默认 720；内容底边 + 上下 `pad`（默认 48）超出 `height` **抛错**
  （调大 height 或减少条目）。`gap` 默认 16，条目 `size` 默认 20，
  `titleSize` 默认 30，`titleColor` / `color` 默认 `#47423B`
- `dur` 默认 `0.9s`；`dim` 默认 0.25（未点亮条目的保持透明度）；
  `loop` 默认 `true` 循环重播。`loop:false` 时**冻在最后一条**：去掉
  `repeatCount`、加 `fill="freeze"`，末段归属最后一条
  （同时挂 `repeatCount` 就永远循环不到冻结）
- ⚠ `dim` / `dur` 传 `null` 在本组件内被归一化成默认值，但底层
  `stageRevealPhase` 只认 `undefined`——别传 `null`
- `bg` 默认 `#FBF8F1`；`rx` 默认 10（`null` 与「没给」同义——写成 `rx="null"`
  会让矩形退化成浏览器默认，卡片变成椭圆）；`stroke` / `dash` 可选描边
- `image` 走 `primitives.bgImageLayer`：`foreignObject` + 一个**无子元素**的
  section 扛 `background-image`。不走 `<img>`（微信图片组件会按变换后的容器
  宽度重算 `<img>`，真机只剩 64% 宽），也不走 SVG **图形子元素**上的 background-image
  （连 Chrome 都不渲染，无盒；根 `<svg>` 元素上的可用，见 §3.9①），更不走 SVG `<image>` 的 `href`（禁用属性，
  注入时被插件剥掉，见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.8）。
  **有图时卡片 rect 改 `fill:none`**，只当圆角裁切容器；`scrim` 也只在有图时
  渲染（压在图上让文字可读，无图时渲染它会糊掉底色）
- 单条特例：`keyTimes="0"` + `values="1"`（一段可分，直接点亮）

---

## 16. `image-card` — 纯图卡（通栏长图流 / 全宽图块）

给一张图，产出铺满正文框的图卡。出处是 2026-11-01 六篇发布级文章横评里
a2（大疆珠峰二十年）/ a4（小米 18 Pro 长图流）/ a5（华为 Mate90 Pro Max）
三篇的共同基建——「一张图占满正文宽、高按设计稿比例算」的段落级图块。
三篇各自手写了同一段 markup，这里收成一个组件。

```js
{ type: 'image-card',
  src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',
  ratio: 1.161111,            // 高/宽比；与 height 二选一
  seam: '-0.33vw' }           // 负 margin 拼缝，挂最外层 svg；默认关
```

**产物形态**：`<svg viewBox="0 0 677 H" width="677" preserveAspectRatio="xMidYMin slice">`，
**不写 `height` 属性**（微信把 svg 盒钳到正文框宽时不缩 height，写了会比按比例
应有的高一截、背景图被 `cover` 裁放大——同 `svg-card`）。

**尺寸契约**：`ratio` 与 `height` **二选一**，都传或都不传一律抛错。
给 `ratio` → `H = Math.round(677 × ratio)`，按设计稿比例反算，`cover` 的裁切量
与设计稿一致；给 `height` → `H = height`（调用方自己算好 viewBox 高）。
静默默认值正是「viewBox 高与设计稿比例漂移」的根因——`svgBgCard` 因此也不设
`height` 默认值，同一条纪律。

**双 carrier（按验证程度分档）**：

| carrier | 载体 | 验证程度 | 定位 |
| --- | --- | --- | --- |
| `'fo'`（默认） | `bgImageLayer`：foreignObject + **无子元素** section 扛 `background-image` | 走过完整编辑器注入管线（wipe-reveal 真机验证同款） | 默认路线 |
| `'svg'`（opt-in） | `svgBgCard`：**根 `<svg>` 自身**扛背景，单标签零子元素 | 源码级验证充分（a6 实测 2026-11-01），插件注入后的真机链路未走完 | 显式 opt-in |

两条路都不把背景图放在 SVG **图形子元素**上（rect/circle 没有盒，
`background-image` 无处可画，见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.4c），
也不用 SVG `<image href>`（插件剥 `href`）。`carrier: 'svg'` 时直接返回
`svgBgCard(...) + mpStyleType()`，**不再套 `P.svg`**——套了就变成 svg 套 svg，
缩放比与 seam 挂点全错。

**seam 只挂最外层**：负 margin 拼缝（如 `-0.33vw`）挂最外层 svg（`carrier:'svg'`
时由 `svgBgCard` 挂在根 svg 上）。挂内层 foreignObject 或 section 上会被微信正文流
规则吞掉，且内层还带着 `max-width:none !important` 对抗宽度约束，拼缝语义只对
参与 HTML 盒模型的最外层元素成立。无 seam 时干脆不给 style。

**`url()` 不带引号**：sanitizeSVG 会把带引号的 `url("...")` / `url('...')` 改写掉，
所以先给不带引号的形态（`bgImageLayer` / `svgBgCard` 都已保证，validate ③ 查这条）。

**约束**：
- `src` 必填，空串抛错；`bg` 默认 `#f0f0f0`（占位底色，图没加载出来时不能透明）；
  `alt` 默认 `'插图'`，以 `role="img"` + `aria-label` 落在最外层 svg 上
  （两个 carrier 一致，a4 的 76/76 全带）
- `radius` **预留未实现**（YAGNI）：三篇参考文章的图卡全是直角通栏图，
  圆角图卡没有真实需求，传了忽略
- fo carrier **不套 `<span leaf="">` 外壳**（与其余 25 个组件一致，且内层与
  `bgImageLayer` 逐字节相同）。不走 `P.svg` 是因为其 `buildAttrs` 入参里没有
  `role` / `aria-label`，塞不进去（`svgBgCard` 的注释记着同一条）

---

## 17. `ghost-links` — 尾部隐形外链阵列（底图 + 透明热区）

底部一张**画好了社媒图标的整图**，上面盖几条透明外链热区。出处是
`立项调研资料：案例分析-a1-大疆MicMini2S.md` §效果 8（位于全文 98.1%–99.8%，
四个域名：weibo / xiaohongshu / bilibili / plus.dji.com）。

```js
{ type: 'ghost-links',
  src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',
  height: 500,                 // 底图高 = viewBox 高，必填
  links: [                     // 隐形外链阵列，1..8 条
    { href: 'https://weibo.com/DJIChina', x: 80,  y: 380, width: 160, height: 120 },
    { href: 'https://xiaohongshu.com/user/profile/5ae96bae', x: 260, y: 380, width: 160, height: 120 },
    { href: 'https://space.bilibili.com/232472043', x: 440, y: 380, width: 160, height: 120 },
  ],
  columns: 'auto' }            // 默认 auto：按 links 数量均分列宽（a1 是 3×33%）
```

**产物形态**：零高外层 `<section style="height:0px;isolation:isolate">`（不占布局高度，
底图与热区都溢出可见——尾部阵列不该把后面的内容推下去）→ 底图 svg
（`svgBgCard`：`viewBox="0 0 677 500" width="677"` + 根 svg 自身扛
`background-image`，不写 `height` 属性）→ 每条 link 一个 foreignObject 透明热区
→ 文末 `<mp-style-type data-value="10000">`。

**布局契约（尾部件的硬约束）**：本块是**尾部**件——外层 section 高 0、底图与
热区溢出可见，所以它必须排在文章末尾；若它后面还要跟内容，底图会盖住后面那块
的头几百像素（demo block 24 后面跟 zone-flip 时实测盖掉了 zone-flip 顶部约
500px）。正确做法：在**块包裹层**上用 per-block `style` 留出底图高——
`style: 'height:500px'`（渲染器把块级 style 落在 `<section data-block="N">` 上，
见 `skill/mp-wechat-layout/lib/render.js` 的 `renderBody`），demo 现在就是这么做的。
**不要用 `spacer-collapse` 留版面**：它是 0.3s 后塌到 0 的占位塌陷（编辑器排版
工具手法），塌完版面照样被盖。

**`<a>` 为什么装在 foreignObject 内**：插件 `sanitizeSVG` 对 svg 根 + 全部后代
剥 `id/class/defs/href/xlink:*`（`plugin/content/content.js:696`、`:839-848`），
但用一个 `!el.closest('foreignObject')` 过滤器把 foreignObject 里的 HTML 整棵排除
（`:869-884`：「foreignObject carries ordinary HTML that WeChat renders as body
content, not as SVG graphics」）。**fo 是外链在编辑器注入链路唯一可能存活的载体**。
**不写 xmlns**：fo 内是 **HTML 解析上下文**，`<a>` 天生就是 HTML anchor，不需要
命名空间声明来纠偏——a1 写 `xmlns="http://www.w3.org/1999/xhtml"` 是**它**的
解析上下文需要（在 SVG 上下文里把 `<a>` 强制成 XHTML 命名空间元素）。
（事实澄清：`xmlns="…"`（无冒号）**不会**被插件剥掉——被剥的是 `xmlns:xlink`
这类**带冒号**的前缀。所以结论保留、理由换成解析上下文这一条。）

**热区怎么摆到位**：`opacity:0` 的 `<a>`，**不写 `pointer-events:none`**——
`opacity:0` 不阻止点击（`pointer-events` 仍是 auto），读者看到的是完整底图、
点到的是隐形外链。热区用 **foreignObject 自己的几何属性**定位
（`x/y/width/height` 是 SVG 用户单位，与底图同一套坐标系），`<a>` 自己
`display:block;width:100%;height:100%` 撑满 fo 视口（否则锚点是行内盒、
点不到整个热区）。外层 section 高 0，底图与热区都溢出可见、不占布局高度。
无头 Chrome 实测：三条热区分别精确落在声明坐标上，`elementFromPoint` 全部命中
`<a>`，外层 section 高 0。

**与 a1 的差异（三句，效果等价、机制不同）**：
1. a1 用 flex 三列（`display:flex;justify-content:center` + 每列 `width:33%`）做
   相对布局，热区是「整列」；本项目用**绝对坐标**的 foreignObject 热区——
   编辑器排版工具的 flex 列宽依赖容器宽度换算，绝对坐标在 677 画布上一比一
2. a1 每列内是 `<span leaf=""><a href><img></a></span>`（热区里还挂一张 img）；
   本项目每链一个 fo 内的 `<a>` + 一个占位 section，**不挂 img**——图标全画在
   底图里，热区只是透明可点的盒子（少一层图片，也少一次图片上传）
3. href 要落在 fo 内才不被插件 scrub（见上），所以 `<a>` 装在 foreignObject 里；
   a1 的 xmlns 写法是**它**的解析上下文需要（SVG 上下文里 `<a>` 要强制成
   XHTML 元素），本项目的 fo 内已是 HTML 解析上下文，不需要它

**href 双链路现状（重要，别当成已闭环）**：
- **编辑器链路**（插件注入）：`<a>` 装进 fo 后 href 不被 scrub——这是本组件把
  `<a>` 装进 fo 的原因。但真实微信编辑器对正文 `<a>` 还有自己的过滤，
  **未经真机验证**；`verify17` 的假编辑器只能证明「fo 内 href 活着过 sanitizeSVG」
- **发布链路**（发布后的文章页）：a1 原文的 `<a>` 在发布态完整存活（§四
  foreignObject 双管线结论，4/4 实测），但本项目这条链路**未做真机验证**。
  在验证通过前，不要把外链热区当成已确认可用的跳转手段

**validate ③ 的 fo 例外（2026-11-01 fix round 1，controller 裁定）**：`lib/validate.js`
检查③原本用 `/<svg\b[\s\S]*?<\/svg>/` 圈出 svg 块，对块内**任何**元素的禁用属性
报 `BANNED_ATTR_IN_SVG`，**没有 foreignObject 例外**——与插件侧
`content.js:873-881` 的 fo 豁免不对称（探针复现：
`<svg><foreignObject><a href></foreignObject></svg>` → 1 条
`BANNED_ATTR_IN_SVG`）。它禁掉的正是插件明确允许、且本组件依赖的载体。
③ 已加 fo 例外，与插件**逐条对齐**（语义 = `!el.closest('foreignObject')`，
closest 含自身，fo 的开/闭按全文文档顺序配平），所以热区 fo 块可以**放在底图
svg 内部**、用 svg 坐标定位——不必再绕开 svg 用流式偏移。
钉例见 `tests/t_skill_validate.js` 的 ②b ①~⑧（不误报 / 不放松 / 边界）。

**约束**：
- `src` / `height` 必填（空抛错）；`links` 必填且 ≤ 8 条（尾部社媒行是有限的，
  超量不是排版需求而是滥用）；每条 `href` 必填
- `columns` 只支持 `'auto'`：按 links 数量把 677 画布均分列宽，走
  `P.splitZones(n, 677)`——**末段吸收取整残余**，所以各列宽之和恰好 677
  （自己算 `round(677/n)` 会让 2 列时 339+339=678，溢出 1px）。
  link 未显式给 `x`/`width` 时按列补（`x` = 该列起点、`width` = 该列宽），`y` 未给
  默认 0、`height` 未给默认底图高——即「整列热区」，正是 a1 的 3×33% 形态。
  显式给了坐标的一律以显式值为准。其余值抛错，不静默降级
- 无 SMIL、无 `begin`——第三种非交互形态（另两个是 `svg-card` / `image-card`），
  热区常驻可点

---

## 18. `zone-flip` — 图上热区切态（N 态叠放 + 透明热区）

底图上画几个区域，点哪个区域切到对应状态图，N 态互斥。出处是
`立项调研资料：案例分析-a1-大疆MicMini2S.md` §效果 1（双态热区翻页，
麦克风「四发一收」指示灯区：点左边 → 左灯亮图；点右边 → 右灯亮图）与
§效果 2（三态热区翻页，「两级 AI 降噪 / 三种音色预设」参数对比区：点第 N 个
按钮 → 主体图切成第 N 态）。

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

**产物形态**：一个 svg（`viewBox="0 0 677 H" width="677"` +
`preserveAspectRatio="xMidYMin slice"`，不写 `height` 属性）→ 容器 `<g>`
（可选轻摇）→ N 个状态层**嵌套**（第 0 态在最外 = 绘制在最底、初始可见）→
每个状态层 = 基值/触发两条 opacity 动画 + `bgImageLayer` 状态图 +
按 target 归类的透明热区 → 文末 `<mp-style-type data-value="10000">`。

**N 态互斥的实现（2026-11-01 真实 Chrome 实测定）**：SMIL 的动画只被「**它父
元素的子树内**的点击」触发（事件沿祖先链冒泡，popup-card 注释同款结论）。
状态层嵌套、热区按 target 放在对应层里，点热区 k 就点亮它祖先链上的所有状态
层（E0..Ek），视觉态 = **最深的点亮层**（内层绘制在外层之上）。于是初始
（只有 E0 亮）看到态 0；点 target=1 的热区 → E0/E1 亮 → 态 1；点 target=2 的
热区 → E0/E1/E2 亮 → 态 2。**前进导航全程正确**（Chrome 实测 0→1→2 三次点击
逐一核对过，0→2 直跳也正常）。

**每层只放一条触发动画**：同一元素多条同 begin 的动画会互相打断（SMIL 优先级
= begin 时间，同时间按文档序后者赢）。tap-switch 那种「每热区一条 sibling
animateTransform」的写法在 Chrome 里实测**点任何热区都跳最后一帧**（本条与
zone-flip 同批实测确认，属既有组件问题，未改动）；zone-flip 每层一条触发动画
（`restart="never"`，亮过就冻住），不依赖多条动画的胜负，与 X5 的优先级实现
差异无关。

**与 a1 的差异（三句，效果等价、机制不同）**：
1. a1 用「translate 停车编时 + `height:0px` 壳 + `touchstart`/`click+0.31s`
   级联」实现 N 态互斥（热区 1/2 层内「在位 / `translate(1080 0)` 待命」、跨层
   对调）——**那是编辑器排版工具的机械**（a1 案例分析效果 1 有全记录，该文
   也记了「本地复现 touchstart 不触发、真机/发布态未测」）。本项目取效果等价
   物：任意时刻只有目标态可见、热区互不重叠，机制是项目惯用的 opacity
   discrete 跳转 + 透明热区 `begin=click`
2. 结构上原文是「多 section 各自带 svg + CSS height 动画」，本项目是「一个
   svg 内嵌套状态层 + 按 target 定深的热区」；原文「共享背景层 + 薄状态层」
   省图，本项目每态一张整图（`states:[{src}]`，背景层方案留待有真实需求时再收）
3. 运行时上**回退到更浅态做不到**（平台限制，不是没做）：容易猜错的归因先排掉——
   **不是**「初始态没有热区指向它」，实测加一个 `target: 0` 的热区，从态 2 点它
   依然回不到态 0。机制上热区按 target 定深后只能**打开**它祖先链上的状态层
   前缀（E0..Ek），关掉更深层需要那个点击落在更深层的子树里，而纯 SMIL
   （无 id，`begin="x.click"` 被插件剥）表达不出「点浅热区 → 关深层」；展示过
   更深态后它的层就冻在 opacity=1。准确规则：**从态 j 起只有 `target > j` 的
   热区有效，`target ≤ j` 的都是 no-op**（点当前态的热区本来就不该有效果）。
   `zones` 可 target 任意态含 0（校验放行），但加上也换不回退。与 §7 `popup-card`
   「收回后无法再次弹出」是同一条平台限制。原文机制全记录见案例分析-a1 效果 1 / 效果 2

**状态图为什么走 `bgImageLayer` 而不是嵌套 `svgBgCard`**：根 `<svg>` 元素
（replaced element，参与 HTML 盒模型）才能扛 CSS background-image；嵌套 svg
作为**图形子元素**没有盒，实测**不绘制**（432px Chrome 实测，与
[`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.9① 的渲染边界表同一条结论——
那里平反的只是「根 `<svg>`」）。用 `bgImageLayer`（foreignObject + 无子元素
section 扛背景图，wipe-reveal/tap-switch 同款真机验证路线）顺带让整块只出
1 个 svg 元素。

**`once` 灭区**：`opacity:0` 的 rect 照样接点击（pointer-events:painted 不看
opacity），所以「点过的热区失效」只能把它挪出取景框——热区 rect **内部**挂
一条 `banishX`（x→10000、dur 0.01s、fill=freeze，a6 效果 ⑥ 原参）。与 onTap
的 animateTransform 定位相反：后者动画的是调用方的 `<g>`，必须是 rect 的
兄弟；灭区动画的靶子是 rect 自己，必须在 rect 内部（SMIL 动画作用于父元素）。

**约束**：
- `states` ≥ 2、`zones` 非空、`height` 非空、每项 `src` 非空，否则抛错；
  热区 `x/y/width/height` 必须是有限数值，`target` 必须在 `[0, states.length)`
- 热区几何不重叠：水平 + 垂直两轴同时压上才算重叠（判据同 `tap-switch`），
  重叠的热区会互相吞掉点击（调研 §八#5）
- `fade` 经 `fmtSec` 收敛；`trigger` 三态由 `P.beginOf` 放行，非法值抛错
- `float` 的 opts 原样透传 `P.floatLoop`（axis 只支持 x/y，非法抛错），
  挂在容器 `<g>` 上，begin 默认 0s + indefinite——点击不会重启它
  （事件只重启事件启动的动画）

---

## 19. `clip-reveal` — 超慢 width 扩张展开（点击展开长图）

折叠态露一张封面图，点击后靠「撑大裁剪窗口」展开一张长图。出处是
`立项调研资料：案例分析-a6-OPPOFindX10.md` §2.5（效果 ④，svg#43 点击
展开块：折叠封面 1080×125 + 展开全图 1080×2251 + 扩张器 1080×125，
`width` 100%→1899% / `dur=12000s` / `keyTimes="0;0.0001;1"`）与 §5.2（props
契约草案 + 两条内部计算公式 + 四条实现红线）。本组件照 §5.2 草案落地，
画布换成本项目的 677。

```js
{ type: 'clip-reveal',
  coverSrc: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',  // 折叠态露出的封面图（必填）
  coverH: 126,               // 封面高（必填，677 画布下的设计高度）
  fullSrc: 'https://mmbiz.qpic.cn/…/1?wx_fmt=png',   // 展开态全图（必填，含封面那一段）
  fullH: 2166,               // 全图高（必填）
  dur: 1.2,                  // 展开时长（秒）；内部换算 smilDur = dur/0.0001（默认 12000s）
  easing: '0.42 0 0.58 1.0', // 每条 keySpline 相同，自动复制成 2 条；false = 关掉缓动（linear）
  trigger: 'click',          // click | dblclick | touchstart，默认 click
  gapTop: 0,                 // 全图 margin-top 负值（a6 用 1 消拼缝）；0 = 用固定 -1px 拼缝
  gapBottom: 0,              // 扩张器宿主 margin-bottom 负值（a6 用 2）；0 = 不写
  hotzone: 'auto',           // 'auto' = 生成覆盖全卡的透明 rect + x→10000 灭区；null = 调用方自己给
  once: true }               // true → restart:'never'（a6 的做法，误触第二次无反应）
```

**产物形态**：三层壳——外层**裁剪窗** `section`（`overflow:hidden;line-height:0;
font-size:0`，高度由唯一在流内的兄弟决定）→ **零高壳** `section`
（`height:0`，装封面 + 全图两张 `svgBgCard`，都溢出、被裁剪窗裁）→
**扩张器宿主** `section`（`pointer-events:none`，`gapBottom>0` 时带
`margin-bottom` 负值）→ **扩张器 svg**（`viewBox="0 0 677 {coverH}"`，
不写 width/height 属性、`max-width:none !important`、手写 `outline:none`），
里面是灭区热区 `<g><rect>` + 根 svg 上的 `<animate attributeName="width">`。
文末 `<mp-style-type data-value="10000">`。

**两条内部计算（组件自算，不推给调用方）**：

| 量 | 公式 | 默认实例 |
| --- | --- | --- |
| `expandPct` | `((coverH + fullH - gapTop - gapBottom) / coverH * 100)`，`toFixed(1)` 且 ceil 到 0.1（宁多勿少） | (125+2251-0-0)/125×100 = **1900.8**；a6 实例 (125+2251-1-2)/125×100 = **1898.4**（a6 手写 1899） |
| `smilDur` | `dur / keyTimes[1] = dur / 0.0001` | 1.2/0.0001 = **12000s** |

`keyTimes` 固定 `'0;0.0001;1'`：段 1 = [0, 0.0001] 承载真正的过渡
（100%→expandPct%），段 2 是 expandPct%→expandPct% 的常量保持，**有效时长 =
dur × 0.0001 = 1.2s**。把 `dur` 撑到 12000s 的功能收益是动画「永不结束」
（≈3.3 小时），配 `fill="freeze"` + `restart="never"` → 一次性、永久、不可
重触发，用户误触第二次没有任何反应（a6 §2.5 实测语义）。

**四条实现红线**（每条都有本机实测或本项目历史背书）：
1. `values`/`keyTimes`/`keySplines` **段数必须齐**（3/3/2）——3 个 values 需要
   2 条 keySplines（段数 - 1），少一条浏览器**整条丢弃**动画，不报错、不降级；
2. `expandPct` **不能小于** `(coverH+fullH-gapTop-gapBottom)/coverH×100`——
   本组件用 ceil01（向上取到 0.1 精度）实现「宁多勿少」：多撑只多露几像素白，
   少撑会露出没展开完的图；
3. **绝不给这条 width 动画加 `repeatCount="indefinite"`**——width/height 动画 +
   repeatCount=indefinite 在 2022.3 后循环失效（`content.js:724-730` 的
   warnSVGPitfalls 会告警），a6 的两条 width 动画也都没写（有限次 + freeze）；
4. 扩张器根 svg 的 style 里**手写 `outline:none`**——sanitizeSVG 的 outline
   补齐只作用于后代（`querySelectorAll('*')` 不含根自身，`content.js:873-894`），
   根 svg 收不到，Android 点击后的焦点框要自己写。

**与 `reveal` 的分工（§7 的姊妹，按内容类型选）**：`reveal` 动 `height`、
内容在 foreignObject 里（HTML 富排版）、**已真机验证**（五轮真机反馈收敛）；
`clip-reveal` 动 `width`、内容是**图不是 HTML**、**只有本机 Chromium 证据**
（a6 §2.5 逐帧实测：扩张器宽 373.94→7102.25px、过渡 1.185s 完成、
ease-in-out 中点进度 0.524；外层容器高 41.3→820px、全图露出 0→778/779.5px）。
机制上是同一招的镜像用法——`keyTimes` 的「退化小段」：reveal 的小段保持折叠
态、大段做过渡；clip-reveal 的小段做过渡、大段保持终态。两条路线别互相搬：
图走根 `<svg>` 的 CSS background-image（`svgBgCard`，a6 路线 A——根 svg 是
replaced element 有盒；SVG 图形子元素无盒不绘制，见
[`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.9①），HTML 走 foreignObject。

**约束**：
- `coverSrc` / `fullSrc` / `coverH` / `fullH` 必填（空/非正抛错）；
  `coverW` / `fullW` 可省，给了必须 = 677
- `dur` 兼容数值与 `'1.2s'` 字符串，必须为正；`gapTop` / `gapBottom` 必须
  非负有限；`hotzone` 只接受 `'auto'` / `null`；`easing` 为非空字符串或
  `false`（关缓动，`calcMode` 退 linear——不能省，`smilAnimate` 默认
  discrete 会把展开变成跳变）；`trigger` 三态由 `P.beginOf` 放行，非法抛错
- 灭区热区走 `P.hotspot` 的 `killAfter`/`killTo`/`killBegin`（Task 3 扩权）：
  灭区动画的靶子是热区 rect 自己，必须在 rect **内部**（SMIL 动画作用于父元素）；
  `killTo` 10000 远超 viewBox 宽 677，绝对出画
- `once: true`（默认）→ width 动画 `restart="never"` + 灭区热区，点完整个块
  彻底 inert；`once: false` 只把 restart 放开成 `whenNotActive`，**热区仍会
  灭区**（hotzone:'auto' 的契约）——两者都放开才能重触发

**真机验证缺口（只有本机 Chromium 证据，未经编辑器注入链路 / 微信真机）**：
1. **width 百分比 + `fill=freeze` + `restart=never` 在微信里的冻结语义**：
   微信若忽略 width 的 CSS 动画路径，展开块直接不动。验证法：注入最小实例，
   真机点一下，量外层 section 高度变化。
2. **keyTimes 小数 + 超大 dur 在微信解析器下的行为**：a6 原文写的是小写
   `keytimes`，靠 HTML 解析器的 SVG 属性大小写纠正表才变成 `keyTimes`；本组件
   直接产 camelCase（不依赖纠正表），但微信解析器是否同样容忍未经实测。
3. **`begin="touchstart"`**：本机 Chromium 认，微信是否认未测（a6 案例分析 §六#5 同款缺口；机制见 §2.8）。
4. **负 margin 拼缝（`margin-top:-1px`）**：微信已知抹平负 margin-left，负
   margin-top 只在**小值**上验证过（a6 原文同值）。

---

## 20. `dismiss-overlay` — 全屏浮层点击退场（点击关闭的开屏卡）

盖住文章第一屏的动画卡，点击后 zoom + slide + fade 三段编排退场。出处是
`立项调研资料：案例分析-a6-OPPOFindX10.md` §2.6（效果 ⑤，svg#49：
`margin-top:-1425.5%` 的 1080×2214 卡，点击后 opacity 1→0 + 左移 2000 单位 +
width 100%→696.9%，四连击全部 🔬 实测）与 §5.3（props 契约草案 +
growPct↔marginTop 耦合公式）。本组件照 §5.3 草案落地，画布换成本项目的 677。

```js
{ type: 'dismiss-overlay',
  src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',  // 浮层底图（必填，走 <g> 内 foreignObject 的 section background-image）
  viewH: 1385,              // 浮层卡高（必填，677 画布下的设计高度）
  growPct: 6.969,           // 放大量（倍数口径：6.969 = 696.9%；与 marginTop 耦合，见下）
  growDur: 3.0,             // 放大有效时长（秒）；内部换算 smilDur = growDur/0.0001（30000s）
  fadeDur: 0.4,             // 渐隐时长（秒，线性）
  slideX: -1254,            // 外层 <g> 左移量（用户单位；a6 原值 -2000，677 派换算）
  slideDelay: 0.4,          // fade 结束后再滑的偏置（秒）
  trigger: 'click',         // click | dblclick | touchstart，默认 click
  viewW: 677 }              // 可省；给了必须 = 677（画布宽 = 微信正文容器宽）
```

**产物形态**（2026-11-14 F1 修复后）：外层 `section`（`margin-top:-{pct}%` 大负
百分比 + `pointer-events:none` + `line-height:0;font-size:0`）→ 根 `svg`
（`viewBox="0 0 677 {viewH}"`，**不写 width/height 属性**、
`max-width:none !important`、手写 `outline:none`、只留 `background-color` 兜底、
`pointer-events:none`）→ 外层 `<g>`（**可见底图图层** `foreignObject` + 无子元素
`<section>` 扛 `background-image` + 灭区热区 `<rect>` + 左移
`<animateTransform>`）→ 根 svg 上的两条直接子级 `<animate>`：渐隐
`opacity 1;0` 与放大 `width`。文末 `<mp-style-type data-value="10000">`。

**底图为什么在 `<g>` 的 foreignObject 里、渐隐为什么打在根 svg 上**（F1 修复，
`内部设计记录（未随公开导出提供）` F1）：
旧写法把底图放在**根 svg 的 CSS `background-image`** 上，而被 fade 的外层 `<g>`
里只剩灭区热区 rect + 两条 animate = **空 fading**——CSS background 画在根 svg
自己的背景层，不受子 `<g>` 的 opacity 影响，底图恒为 1，最后还被 width 动画撑到
整篇大（实测 675×1378 → 6917×14121，整页竖向取色全是底图基色，文章被完全盖住）。
现行结构两条硬理由：① 图不能照抄 a6 原文的 `<g>` 内 `<image href>`——插件
`sanitizeSVG` 把 SVG 元素上的 `href`/`xlink:href` 无条件剥掉
（`content.js:696`、`:839-848`，foreignObject 内除外 `:873-881`），所以走仓库里
已验证可过 sanitize 的 **fo 载体**（`P.bgImageLayer`，与 image-card `carrier:'fo'`
同款；**不用 `<img>`**——微信图片组件会按变换后的容器宽度双重缩放，见
`docs/WECHAT_LIMITS.md` §3.4c 图片节）；② 渐隐改挂**根 `<svg>`**——根 svg 的
opacity 作用于整棵子树（fo 图层 + 热区），退场后整块才真正不可见，而 `<g>` 的
opacity 在微信里管不到 foreignObject 里的 HTML（`references/styling-rules.md`
「需要一层盖住另一层时」的实测结论）。**slide 仍留在 `<g>` 上**：SMIL 的
`animateTransform` 打在**根 `<svg>`** 上无效（SVG 1.1 里最外层 `<svg>` 没有
transform 呈现属性，Chrome 实测 `transform` 恒为 `none`），所以「内容左移」必须
挂在装着可见底图的 `<g>` 上。

**为什么盖得住第一屏**：`margin-top` 是**按包含块宽度解析**的百分比。卡片自然
位置在文章很靠下处（它是最后一个块——demo 与 a6 原文都如此），负 margin 把它
整体上拉 |marginTop%|×框宽 px。a6 实测：容器宽 374px 时 -1425.5% = -5329px，
卡片从 y≈5484 拉到 y=155 = 文章最顶上，高 767px ≈ 一屏。

**块包裹层 style（必须）**：仅靠「文档序靠后」**不够**。实测（2026-11-13，
demo block 33）两件事必须由块包裹层同时解决：

```js
{ type: 'dismiss-overlay', …,
  style: 'display:flex;flex-direction:column;position:relative;z-index:1' }
```

1. **`display:flex;flex-direction:column` 阻止 margin collapse**：组件外层
   section 的大负 `margin-top` 会从块包裹层塌陷出去，父容器的 auto height 被
   算成「卡片自己的高度」，`overflow:hidden` 再把后续块裁掉——表现就是文章
   后半段不可达、`scrollHeight` 远小于真实文章高度。flex 容器不塌陷 margin。
2. **`position:relative;z-index:1` 修正绘制次序**：组件根 `<svg>` 是
   `display:block`，实测会画在其他组件的 inline SVG **之下**（文档序靠后也
   救不回来）。`position/z-index` 把它抬成定位元素，才真正盖住前面的内容。
   `validate` 的 `POSITION_NO_FLEX` 规则要求 `position` 必须和 `display:flex`
   写在同一条 style 里——上面这条组合正好满足。

`growPct` 必须按**文章实际 extent** 算：`growPct = extent / viewH`，向上取整到
3 位（demo 的 block 33 于 F1 修复后重测为 `14161.92 / 1382 = 10.24741` →
**10.248**；组件据此输出 `margin-top:-2092.0%`，展开后卡高
`1382 × 10.248 = 14162.74` ≥ extent）。**extent 必须按 677px 画布宽、预览缩放
= 1 量**：在 Chromium 里把预览缩放强制为 1（`#pv-zoom-inner.style.zoom=1`）后，
量 `#pv-zoom-inner` 的高度（viewport 1000×800）。测量用的是**本地化副本**——
把远程图替换成同 intrinsic 尺寸的 data-URI，等图片全部落定后再量；原 demo 的
远程图在离线浏览器里不触发 `load`，未加载完的布局高度不可信。
- 口径统一后三次测量：**14161.92**（viewport 1000×800，两次独立跑逐位相同）、
  **14160.61**（viewport 1400）——同一份产物在不同外层视口下差 ~1.3px，是预览
  外壳的亚像素舍入，不是文章内容变化。取文档口径（1000×800）的 **14161.92**。
- 上一轮（spacer-collapse 修复后）记的 14161.53 是同一批块、另一个探针读到的值，
  与 14161.92 差 0.39px（0.003%），在噪声带内。A/B 实测（同一份 demo，只把
  block 33 换回修复前形态）extent 逐位相同，**fo 图层不改变 extent**（根 svg
  的盒由 viewBox 比例决定，foreignObject 子节点不参与）。
- 旧值 13300.73 是在较小的预览视口下带着 ~0.939 的预览缩放量的，口径不同
  （低估约 6%），已作废；按旧值 9.625 算出的浮层在当前 demo 里会落在文顶下方
  约 860px，盖不住第一屏。
spacer-collapse 修复（`display:block`）使 extent 从 14182.67 降到 ~14161
（减少 21.14px，正是 inline SVG 行盒的高度）。文章块增删或高度变化后要重算
extent / growPct，否则负 margin 落不到文章顶部 / 展开高盖不满全文。

**两条内部计算（组件自算，不推给调用方）**：

| 量 | 公式 | 默认实例 | a6 实例 |
| --- | --- | --- | --- |
| `marginTopPct` | `-(growPct × viewH / viewW) × 100`，`toFixed(1)` | -(6.969×1385/677)×100 = **-1425.7%** | -(6.969×2214/1080)×100 = -1428.6%（a6 手写 -1425.5%，差 0.26% 舍入） |
| `smilDur` | `growDur / keyTimes[1] = growDur / 0.0001` | 3.0/0.0001 = **30000s** | 30000s（同） |

**growPct↔marginTop 耦合**（§5.3 明言「别推给调用方」，这是 a6 这套写法最容易
抄错的地方）：扩张后的卡高 = `viewH × growPct` 用户单位，|marginTop| =
框宽 × |marginTop%|/100，两者必须相等——卡片才能从「一屏」长到「盖住全文」。
直觉校验（a6 原值）：最终高 = 374 × 6.969 × (2214/1080) = 5343px，负 margin
绝对值 = 5329px，5343 ≈ 5329。

`keyTimes` 固定 `'0;0.0001;1'`：段 1 = [0, 0.0001] 承载真正的过渡
（100%→growPct%），段 2 是 growPct%→growPct% 的常量保持，**有效时长 =
growDur × 0.0001 = 3.0s**。把 dur 撑到 30000s 的功能收益是动画「永不结束」
（≈8.3 小时），配 `fill="freeze"` + `restart="never"` → 一次性、永久、不可
重触发（与 clip-reveal 同一招）。

**退场四连击**（a6 §2.6 全部 🔬 实测）：

| 动作 | 属性 | 时序 | 实测 |
| --- | --- | --- | --- |
| ① 内容淡出 | **根 `<svg>`** 的 `opacity` 1→0 | `begin="click"` `dur=fadeDur` | +200ms 时 opacity=0.500（**线性**） |
| ② 内容左移 | 外层 `<g>` 的 `transform` → `{slideX} 0` | `begin="click+slideDelay"` `dur=1000s` | 冻结在 -4827px（= 2000 单位 × 2.413 新缩放比） |
| ③ 整体放大 | 根 `<svg>` 的 `width` 100%→growPct% | `begin="click+slideDelay"` `dur=30000s` | 393→717→1885→2606px，+3.4s 冻结 |
| ④ 热区灭杀 | 热区 `<rect>` 的 `x` → 10000 | `begin="click"` `dur=0.01s` | 见 §19 与 a6 §2.7 |

为什么要「放大到盖住全文」再淡出：放大让卡片从一屏变成一整篇，配合淡出就是
「开门」式退场，比原地淡出有空间感；左移 2000 单位（≈1.85 屏）再加一个横向
甩出去的力。**三个变换叠加 = zoom + slide + fade。**

**四条实现红线**（每条都有本机实测或本项目历史背书）：
1. `values`/`keyTimes`/`keySplines` **段数必须齐**（3/3/2）——少一条 keySpline，
   浏览器**整条丢弃**动画，不报错、不降级；
2. **绝不给这条 width 动画加 `repeatCount="indefinite"`**（2022.3 后循环失效，
   `content.js:724-730`；a6 这条也没写，有限次 + freeze）；
3. 根 svg 的 style 里**手写 `outline:none`**——sanitizeSVG 的 outline 补齐
   只作用于后代（`querySelectorAll('*')` 不含根自身，`content.js:873-894`）；
4. **url() 不带引号** + fade **显式 `calcMode="linear"`**——`P.smilAnimate` 的
   calcMode 默认 `discrete`，会把 opacity 1→0 变成末段瞬移；a6 实测是线性
   （+200ms = 0.500），不写 linear 就丢了这条实测语义。

**与 `clip-reveal` 的分工（a6 同篇的两招式，都要留）**：`clip-reveal`（§19）是
**展开**——露长内容，点击后块留在流里长高；`dismiss-overlay` 是**退场**——盖住
第一屏的开屏卡，点击后整块消失、文章才可读。两者共用同一套 SMIL 手法（超慢
width + 退化小段 + 灭区热区），一个把内容展开、一个把自己收起。

**约束**：
- `src` / `viewH` / `growPct` / `growDur` / `fadeDur` / `slideX` / `slideDelay`
  必填（空/非正抛错；`slideX` 允许任意有限数值含 0，`slideDelay` 必须非负）；
  `viewW` 可省，给了必须 = 677；`trigger` 三态由 `P.beginOf` 放行，非法抛错
- 根 svg **不走 `svgBgCard`**：它硬写 `width="677"` 属性，与 width 动画的 fluid
  前提冲突（初始盒与正文框宽不一致、且与 CSS 动画路径打架——点击瞬间先跳回
  100% 再涨）。底图样式在本组件手写（清单顺序以 svgBgCard 为基准），与
  clip-reveal 扩张器是同一条理由的同类偏离
- 灭区热区走 `P.hotspot` 的 `killAfter`/`killTo`/`killBegin`（Task 3 扩权）：
  灭区动画的靶子是热区 rect 自己，必须在 rect **内部**；`killTo` 10000 远超
  viewBox 宽 677，绝对出画
- **a6 的 1080 派 → 本项目 677 派换算**（比 = 677/1080 ≈ 0.6270）：只有用户
  单位/像素量要换算——viewH 2214→**1385**（2214×677/1080 = 1385.05）、
  slideX -2000→**-1254**（-1253.7）；growPct（无量纲倍数）与三个秒数原样搬
- 可选序列帧（a6 §5.3 草案的 `frames`/`frameStep`/`fps`）**未实现**：走带复刻已由
  `auto-carousel` 扩权落地（Task 6，`seamless:false` + `perFrame` fps 档位，见 §2.1），
  本组件只做单图浮层；接口位置在根 svg 的 `<g>` 内
  （与 a6 原文同构：外层 `<g>` 管 fade/slide，帧组是它的子 `<g>`），不需要改
  props 形状

**真机验证缺口（只有本机 Chromium 证据，未经编辑器注入链路 / 微信真机）**：
1. **大负 margin-top（-1425.7% 量级）是否被微信拦截**：本项目已知微信抹平负
   margin-left，负 margin-top 只在**小值**上验证过（-1px 量级，clip-reveal 的
   拼缝）。大负值是否被特例拦截**未测**——这是本组件成立的前提，风险最高。
   验证法：注入最小实例，真机看浮层是否落在文章顶上（a6 §六#12 同款缺口）。
2. **width 百分比 + `fill=freeze` + `restart=never` 在微信里的冻结语义**：微信若
   忽略 width 的 CSS 动画路径，放大不动（浮层会原地淡出，不退场）。验证法：
   注入后真机点一下，量根 svg 的计算宽度变化。
3. **keyTimes 小数 + 超大 dur 在微信解析器下的行为**：a6 原文写小写 `keytimes`，
   靠 HTML 解析器的 SVG 属性大小写纠正表才变成 `keyTimes`；本组件直接产
   camelCase（不依赖纠正表），但微信解析器是否同样容忍未经实测。
4. **`begin="touchstart"`**：本机 Chromium 认，微信是否认未测（a6 案例分析 §六#5 同款缺口；机制见 §2.8）。

---

## 21. `spacer-collapse` — 占位塌陷（编辑器排版工具手法，**非读者效果**）

先把版面撑开、再把占位高度收掉的**排版工具**组件。出处是
`立项调研资料：案例分析-a1-大疆MicMini2S.md` 效果 6（×2 实例，位于全文
6.2% 与 44.6%）。a1 原文的定性先照抄：「这是**编辑器排版工具**的手法，不是
给读者看的效果……在图片未加载完成时锁住滚动位置、防内容跳动」。

```js
{ type: 'spacer-collapse',
  height: 100000,           // 占位高度（默认；a1 原参的「百万像素级」）
  delay: 0.3,               // 加载后多久开始塌陷（秒，默认；a1 原参）
  dur: '0.01s' }            // 塌陷时长（默认；a1 原参，兼容数值与 'Ns' 字符串）
```

**产物形态**：`<svg viewBox="0 0 677 {height}" width="677" style="display:block">` +
**直接子元素**上的一条 `<animate attributeName="height" begin="{delay}s" dur="{dur}"
values="{height};0" calcMode="spline" keySplines="1 0 1 0" fill="freeze"/>`，
文末 `<mp-style-type data-value="10000">`。没有 `<section>` 外壳、没有
foreignObject、没有任何图形子元素——整块就是一个会自己塌掉的占位。

**`display:block` 是必须的（2026-11-14 审计 F3 修复）**：根 `<svg>` 默认是
inline 元素，即使 height 动画把 SVG 自身 computed height 打到 0，它在块容器里
仍会留下一个 `line-height:normal` 的行盒（16px 字体约 21px），版面收不干净。
`display:block` 让 svg 变成块级盒，行盒消失，塌陷后所在块的高度才真正归 0。
动画参数（delay/dur/values）不变，仍是 a1 原参。

**三条语义边界（本组件的头等大事）**：

1. **读者看不到任何动画**。塌陷 `dur` 默认 0.01s（10ms，比一帧 16ms 还短），
   `delay` 0.3s 也在加载窗口内；观感上只是「版面先撑开后归位」，没有任何可
   感知的形变动画。
2. **作用是撑开版面再收起、防内容跳动**。图片未加载完成时正文高度是塌的，
   后续内容会往上窜、滚动位置锁不住；百万像素级的 svg 先把版面撑到最终高度，
   图片落定后再用 10ms 把占位高度打到 0 并冻结。
3. **不许为了「看起来在动」加花哨动画**。这个组件的全部价值就是「不跳」——
   任何额外的缓动、循环、渐隐都是把工具手法伪装成读者效果，违背复刻初衷。
   所以产物里只有一条 height 动画、一次性的、无 `repeatCount`。

**机制细节**：

- SMIL 动画作用于**自己的父元素**，所以 `<animate>` 必须是 `<svg>` 的直接子
  元素（嵌进 `<g>`/`<rect>` 动的就是那层，不是版面——reveal 2026-10-25 的
  实测纪律同款）。
- **不写 height 属性**（与 svgBgCard / image-card 同一约定）：微信把 svg 盒钳
  到正文框宽时**不缩 height 属性**，写了盒子就是「框宽 × 写死高」；不写则盒高
  按 viewBox 比例随宽度等比缩放（= width × height/677），画布 1:1 时正好是
  `height`，初始占位高度与动画首值天然相等。
- `keySplines="1 0 1 0"` 是 a1 原参，一条 = values 两段 − 1（段数齐；缺它
  `smilAnimate` 的 spline 守卫会抛错，浏览器也会整条丢弃缓动声明）。0.01s 的
  塌陷里缓动曲线观感上不可感知，保留只为与原参一致。
- `fill="freeze"` + 无 `repeatCount`：塌一次永久停在 0。height 动画配
  `repeatCount="indefinite"` 在 2022.3 后循环失效（`warnSVGPitfalls` 会告警，
  a1/a6 的 width/height 动画也都没写），且本手法语义上就该塌一次。
- a1 的 750 派 → 本项目 677 派：a1 原文是 `viewBox="0 0 750 750"` +
  `width="100%"` + `height="1000000"`；本项目统一成画布 677（viewBox 宽 =
  width = 677，见通用约定），viewBox 高取 `height` 本身（a1 的 viewBox 是正方
  形 750×750、盒高全靠 height 属性，本项目不写 height 属性，盒高由 viewBox
  比例导出——两条路初始盒高都 = height）。

**约束**：
- `height` 必须是正有限数（数字；字符串 `'100000'` 一类静默接受正是 viewBox
  与设计稿漂移的根因，同 ghost-links 的 Minor ③ 纪律）
- `delay` 必须是非负有限秒数（负延迟 = 文档加载即塌，占位形同虚设）
- `dur` 必须有限正秒数（兼容数值与 `'Ns'` 字符串，与 `P.fmtSec` 同源；
  0 或负数 SMIL 直接不收）
- **巨型 spacer（a6 的 33340 高、F15）不在本组件范围**（a6 分析建议先不
  复刻，controller 裁定）；本组件只收 a1 效果 6 的占位塌陷形态

**与 validate 的既有关系**：`validate.js` ②c「有 height 动画的 SVG，viewBox 高
必须 ≥ 动画最大值」只认 `<svg>` **直接子元素**上的 height 动画（嵌套在
rect/g 里的是热区缩成 0 那类，跟 svg 自身高度无关，排除在外——语义一致）。
本组件的动画正是直接子元素、且 viewBox 高 = 动画首值 = `height`，天然相等
通过，不需要为它改校验器。单体 `validate` 0 error 与全部契约由
`tests/t_skill_components.js` 第 17 节钉住（12 条断言）。

**真机验证缺口**：
1. **height 属性动画 + `fill="freeze"` 在微信里的冻结语义**：本机 Chromium 认
   （reveal 的展开就是同一机制、已实测），但微信是否同样在 0.01s 后把盒高冻在
   0 未测。验证法：注入最小实例，等 1s 后量根 svg 的渲染高度是否为 0。
2. **`begin="0.3s"` 的延迟起点**：SMIL 的 begin 计时从「动画元素开始活跃」算，
   组件在长文靠下位置时起点是**滚到它**还是**文档加载**，未测（a1 原文同款
   用法，两实例分布在 6.2% 与 44.6%，暗示按文档加载计时）。

---

## 22. `snap-gallery` — 共享画布轮播（height:0 壳 + 透明滑帧，a4 carousel 模式）

先把版面撑开再收掉的占位是 §21；这一节是反过来的「**钉住**」——第一帧不透明图
进 `height:0` 壳当共享画布（不占文档流高度但照样画出来），其余透明帧进
scroll-snap 横滚条、用 `-0.33vw` 负 margin 与画布同 y 同高叠上去，于是
「章节标题固定不动、下面的卡片左右可滑」。出处
`立项调研资料：案例分析-a4-小米18Pro长图流.md` §2.5（机制）与 §5.2
（carousel 模式 props 草案的收窄版）；a4 原文 71 个 section 里 14 组轮播在用，
是单张图做不到的结构。

```js
{ type: 'snap-gallery',
  ratio: 1.161111,           // 必填：高/宽比（同组所有帧必须同它——叠得齐的前提）
  frames: [                  // ≥ 2；第一帧 = 不透明画布，其余 = 透明滑帧
    { src, alt: '插图', bg: '#f0f0f0' },   // 画布帧：占位底色默认 #f0f0f0
    { src, alt: '插图', bg: 'transparent' }, // 滑帧：底色默认 transparent（透出画布）
  ],
  snap: true,                // 默认 scroll-snap-type:x mandatory
  showScrollbar: false }     // 默认藏滚动条（scrollbar-width:none）
```

**产物形态**（a4 §2.5 实测机制，两层壳）：

```
<section style="height:0px;line-height:0;margin-top:-0.33vw">   ← 零高壳（seam 挂这里）
  <svg viewBox="0 0 677 786" width="677" …            ← 画布：P.svgBgCard 根 svg 背景
       style="…background-image:url(…)"></svg>         ← 画布不带 margin（见下方「为什么」）
</section>
<section style="display:flex;overflow-x:scroll;…;     ← 横滚条（不带 margin，顶边落在壳底）
                scroll-snap-type:x mandatory">
  <section style="min-width:100%;scroll-snap-align:start;flex-shrink:0;line-height:0">
    <svg viewBox="0 0 677 786" … style="margin-top:0;line-height:0">   ← 滑帧（无 width 属性）
      <foreignObject x="0" y="0" width="677" height="786">              ← P.bgImageLayer
        <section style="…background-image:url(…);background-color:transparent"></section>
      </foreignObject>
    </svg>
  </section>
  … × (N-1)
</section>
<mp-style-type data-value="10000"></mp-style-type>
```

**两条硬不变量（抛错，不静默）**：

1. **同组所有帧必须同 `ratio`**——viewBox 高相同才叠得齐（a4 §1.4 实测：同组
   轮播的所有帧共用同一个 viewBox 高，7-0 组四个帧全是 400.583333；最高频的
   四个高度值正好是四组轮播的画布高）。顶层 `ratio` 必填（正有限数）；帧内可
   覆盖但必须与顶层**严格相等**，不等抛错——静默取其中一个正是「viewBox 高与
   设计稿比例漂移」的根因（同 image-card 的 ratio|height 二选一纪律）。
2. **`frames` ≥ 2**——少于 2 张没有「画布 + 滑帧」可分，单帧抛错。另一半
   不变量「第一帧不透明、其余透明」是**图片属性不是 spec 属性**，组件不做
   强校验、由调用方保证；组件能做的是把滑帧 section 的底色默认成
   `transparent`——不透明占位色会把透明 PNG 的透明区盖掉、画布透不出来，
   共享画布就废了（画布帧相反，默认 `#f0f0f0` 占位：图没加载出来时不能透明）。

**机制细节**（三条同时成立才叠得齐，a4 §2.5 证据二 Chrome 实测同 y 同高）：

- **零高壳 `height:0px`**：画布不占文档流高度，但 overflow 默认 visible，图
  照样画出来——「零高度浮层」的教科书用法。壳**不能加 `overflow:hidden`**：
  画布 svg 的 seam 负 margin 把顶边拉出壳顶 1.24px，会被裁掉（a4 的轮播画布壳
  就是裸 `height:0`，只有最外层文档壳才 `overflow:hidden`）。壳的高度写死
  `0px` 而非 `auto` 还挡住一件事：父子 top margin 只在父高 auto 时折叠，
  画布的 `-0.33vw` 因此不会被壳吃掉（a4 实测：壳 y=3626.75、壳内 svg 与
  滑动条同 y=3625.52，各 −1.2375px @375px 视口）。
- **seam（`-0.33vw`）挂在零高壳上**：壳被顶上移一个 seam，画布 svg（无 margin）
  的顶边就在壳顶；壳高写死 `0px`，横滚条（无 margin）的顶边落在壳底 = 壳顶——
  画布与第一个滑帧天然同 y 同高（Chrome 实测 delta = 0、画布高 786 不变）。
  seam 不做成 prop——调用方改这个值就会破坏对齐，而这正是本组件唯一的机制前提
  （换算与选型理由见 §16 image-card 的 seam 与 `docs/WECHAT_LIMITS.md` §3.5：
  0.33vw ≡ 2.23px @677 画布）。拼缝功能不变：壳被顶上移，画布顶边与上一个块
  重叠 0.33vw（a4 §3.4 的跨渲染器保险）。
- ★ 为什么 seam 不挂画布 svg（与 a4 原文的唯一结构差别）★：a4 把 `-0.33vw`
  挂在画布 svg 与横滚条两处（它的画布 svg 是 inline，margin 不参与折叠，两处
  同值于是同 y）。本项目画布复用 `P.svgBgCard`（display:block），块级子元素的
  margin-top 会与零高壳的 top margin **穿壳折叠**——Chrome 实测：壳被顶上移
  一个 seam、画布跟在壳顶，横滚条自己的 seam 再叠一个，画布与滑帧错位整整一个
  seam（0.33vw）。两个候选修法都实测过：给壳加 `display:flex` 挡折叠——flex 把
  786 高的画布压成 seam 高（2.97px），否掉；照 a4 手写 inline 画布——能用但放弃
  svgBgCard（brief 指定的画布载体）。最终取「seam 挂壳」：壳的 margin 是普通
  兄弟折叠，画布与横滚条都不带 margin-top，不依赖任何折叠语义。
- **滑帧内部强制 `margin-top:0`**（a4 的 `-0vw`）：滑帧在 flex 行里左右排，
  纵向拼缝对它们没有意义（a4 §3.1：`-0.33vw` 只给顶层块，41 个滑帧一律
  `-0vw`）；`line-height:0` 杀掉 inline svg 的 baseline 间隙（a4 实测：
  `line-height:0` 时间隙 0，默认 17px 容器里 9.75px）。

**载体与两个有意为之的写法**：

- 画布帧走 `P.svgBgCard`（根 `<svg>` 自身扛 background-image，单标签零子元素，
  a6 实测过编辑器链路）；滑帧走 `P.bgImageLayer`（foreignObject + 无子元素
  section 背景图，项目里唯一真机验证过的 svg 内图片路线）。两条路都不把背景图
  放在 SVG 图形子元素上（rect/circle 没有盒，见 WECHAT_LIMITS §3.9①）。
- **滑帧 svg 不写 width 属性**（a4 原文 76/76 一个都不写，§2.1）：有 viewBox
  而无显式尺寸时，svg 按内在比例定尺——盒宽 = 包含块宽（滑帧壳的 100%），盒高
  = 盒宽 × viewBox 高宽比，画布与滑帧天然同高（a4 Chrome 实测 375px 视口：壳 /
  画布 / 滑动条 / 滑帧四者高全是 435.41）。写了 `width="677"` 反而错：滑帧在
  正文流里（不是被微信钳宽的顶层 svg），677px 的帧会比横滚条宽。代价是滑帧
  svg 落在 verify17 的 fluid 宽名单里（该名单 2 → 4）。
- **横滚条不写 `width:100%`、滑帧壳用 `flex-shrink:0`**：都源于 validate ④ 的
  FLEX_BASIS_PERCENT 判据形态——「style 里同时出现 `flex:` 与 `%`」就报。
  横滚条带 `display:flex`，再写任何百分比都会误触（块级 section 默认铺满包含块，
  官方排版 skill 的横向滚动组件也只写 `overflow-x:scroll`）；滑帧壳的
  `flex-shrink:0` 与 a4 原文的 `flex:none` 计算值相同（0 0 auto），但不含
  `"flex:"` 令牌，`min-width:100%`（a4 的帧宽机制）得以保留。
- `scroll-snap-align` 取 `start` 而非 a4 原文的 `center`：帧宽 = 容器宽时两者
  数学等价（吸附位都是 i·W，a4 §P2 自证），而本项目 drag-carousel 2026-10-30
  真机结论是 center 会让首帧偏出半帧——取 start 与项目既有组件一致，少一个
  未实测变量。

**与 validate 的既有关系**：单体 `validate` 0 error，不需要为它改校验器——
负 margin 只禁 `margin-left`（拼缝是 `margin-top`，a4 同款）；`max-width:none
!important` 是判据的显式例外；滑帧 svg 无 width 属性，⑥/PERCENT_WIDTH 无从触发；
产物无 SMIL、无 `<img>`、无 `<text>`，⑬ 的中文只在 `aria-label` 属性值里
（剥标签后不判）。全部契约由 `tests/t_skill_components.js` 第 18 节钉住
（11 条断言）；画布与滑帧的**几何对齐**（同 y 同高、横滚条可拖）另有无头
Chrome 实测（渲染层回归，报告见 SDD task-3-report.md）。

**与其余 25 个组件的关系**：三种轮播按结构分工——`drag-carousel` 是正文流
`<img>` 横滚（inline-block + `white-space:nowrap` 派，帧不透明、无共享画布）；
`auto-carousel` 是 SMIL 自动轮播（无交互拖动）；本组件是「画布钉住 + 透明滑帧
手滑」的共享画布模式（flex 派）。`image-card`（§16）是它的单图形态：同一个
`svgBgCard` / `bgImageLayer` 载体、同一条 seam 纪律，只是没有轮播壳。

**真机验证缺口**：
1. **`min-width:100%` + flex 派帧宽**：a4 是已发布文章的证据（微信收），但
   本项目（WECHAT_LIMITS §3.1b）实测过的是 inline-block + 写死像素派，flex 派
   未在本项目结构上真机验证。验证法：注入最小实例，真机量滑帧宽 = 正文框宽、
   且横向可拖。
2. **滑帧 svg 无 width 属性**依赖浏览器的 SVG 内在比例规则（a4 Chrome 实测
   成立、本机 Chromium 复测成立）；微信渲染器是否同样处理未测。
3. **`scroll-snap-align:start` 在微信里的吸附行为**：本项目真机结论来自
   drag-carousel（inline-block 派），flex 派同值未测。

---

## 23. `auto-motion` — 自动编排动效

清单里散落的 11 条动效需求（`#339` / `#340` / `#142` / `#105` / `#2628` /
`#2467` / `#2125` / `#1244` / `#1728` / `#6` / `#77`）共同点是「同一块画布上，
内容按时间轴缩放 / 旋转 / 位移 / 抖动 / 盖章 / 限时显隐 / 切层」。逐条实现会让
9 份 SMIL 编时各自漂移，所以收成一个组件，用 `effect` 选预设。

```js
{ type: 'auto-motion', effect: 'scale-in', items: [{ lines: ['一'] }], height: 500 }
{ type: 'auto-motion', effect: 'switch', trigger: 'click', mode: 'scale',
  items: [{ lines: ['A'] }, { lines: ['B'] }], hold: 2, cycle: 6 }
```

**props**：

| prop | 默认 | 说明 |
| --- | --- | --- |
| `items` | 必填 | ≥ 1 项；`switch` 恰好 2 项。每项 `lines` / `src` / `html` 恰好一种 |
| `effect` | `scale-in` | 9 个预设之一，见下表 |
| `trigger` | `auto` | `auto` 加载即播（无热区）/ `click` 每项动画 `<g>` 内自带全舞台热区 |
| `mode` | `scale` | `switch` 专用：A 层退场变换 `scale` / `rotate` / `fade` |
| `dur` | `0.8` | 单次动画时长；`switch` 默认 `token:motion.dur.switch`（0.4），只控制 A 的淡出段 |
| `delay` | `0` | 整体起步延迟（秒，非负） |
| `hold` | `2` | `limited` 的停留时长；`switch` 中 A 淡出到 0 之后停多久再开始淡回（可为 0） |
| `cycle` | `6` | `loop` 一轮时长；`switch` 为 A→B→A 总时长，必须大于 `dur + hold`（否则 `validate` 报错）；A 的淡回时长 = `cycle - dur - hold` |
| `loop` | `false` | `repeatCount="indefinite"`；`switch` 点击启动后循环，其余 click+loop 抛错 |
| `stagger` | `token:motion.stagger.item` | 非 switch 多 item 的逐项起步间隔（秒，非负） |
| `easing` | `true` | `true` = `calcMode="spline"` + token 曲线；`false` = `linear` 且无 `keySplines` |
| `direction` | `left` | `slide-out` 方向：`left` / `right` / `up` / `down` |
| `distance` | `677` | `slide-out` 位移距离（px，正数） |
| `angle` | `-180` | `rotate-out` 终点角度（度）；`switch` rotate 默认 `-90` |
| `from` / `to` | 按 effect | scale 类起点 / 终点；`items[i]` 可逐项覆盖 |
| `height` | `500` | 画布高度（px，正数） |
| `width` | `677` | 画布宽度（px，正数） |

`items[i]` 可覆盖 `dur` / `delay` / `distance` / `angle` / `from` / `to`。

**9 个 effect 的语义**：

| effect | transform | opacity | 备注 |
| --- | --- | --- | --- |
| `scale-in` | `scale` 0.6 → 1，围绕画布中心 | 0 → 1 | 入场 |
| `scale-out` | `scale` 1 → 0.6 | 1 → 0 | 出场 |
| `center-shrink` | `scale` 1 → 0.8 | 恒 1 | 只缩不淡，`fill="freeze"` |
| `rotate-out` | `rotate` `0 cx cy` → `angle cx cy` | 1 → 0 | 绕画布中心 |
| `slide-out` | `translate` `0 0` → 方向 × `distance` | 1 → 0 | 默认向左 677 |
| `shake-out` | 7 段 `0,0;-8,0;8,0;-6,0;6,0;0,0;0,0` | 1;1;0 | keyTimes `0;.1;.2;.3;.4;.6;1` |
| `stamp-in` | 外层 `scale` 2 → 1 + 内层 `rotate` -15° → 0° | 0 → 1 | 三条动画同 begin / dur |
| `limited` | 无 | 1;1;0 | 总时长 `hold + dur`，keyTimes `0;hold/(hold+dur);1` |
| `switch` | 按 `mode` 作用于 A 层 | 1;0;0;1 | 单层覆盖 + 自动回位，keyTimes `0;dur/cycle;(dur+hold)/cycle;1`，见下 |

**结构纪律**：

- **scale 围绕画布中心用三明治**：`translate(cx cy)` → 动画 `scale` 的 `<g>` →
  `translate(-cx -cy)` → 内容。`animateTransform` 会替换元素自身的 `transform`
  属性，把动画直接写在带 `translate` 的 `<g>` 上会把位移一起抹掉。
- **`switch` 是单层覆盖 + 自动回位，不是持久双向开关**：底层 B 静态常显、
  `pointer-events:none`；顶层 A 点击后 opacity `1;0;0;1`，**A 在 `dur` 秒内由
  1 淡到 0 → 保持 0 共 `hold` 秒 → 自 `dur + hold` 起淡回 1，到 `cycle` 时刻
  完全回到 A**。淡回**不是瞬时的**，**淡回时长 = `cycle - dur - hold`**（不是
  `hold`，也不是「立刻」）。A 的 opacity 动画是
  `values="1;0;0;1"` + `keyTimes="0;dur/cycle;(dur+hold)/cycle;1"`，动画自身的
  `dur = cycle`；`hold:0` 时 `dur/cycle` 与 `(dur+hold)/cycle` 相等，组件给
  `holdEnd` 一个 `1e-6` 的极小平台，保证 keyTimes 严格递增。
  A 的内容组 `pointer-events:none`，全舞台透明热区在 A 的 `<g>` 内、
  位于最上层。`restart="never"` 保证动画跑完后重复点击是 no-op；`loop:true` 时
  第一次点击启动无限循环。纯 SMIL 没有 id / 脚本 / 点击计数，做不到「点一下
  切 B、再点一下切回 A」。
- ★ **`begin="click"` 的热区必须在该动画的祖先 `<g>` 内** ★：SMIL 只把点击
  派发给「动画父元素子树内」的触发点，兄弟 `<g>` 的动画收不到。`switch` 的
  热区在 A 的动画 `<g>` 内；其余 `trigger:'click'` 效果每个 item 的动画 `<g>`
  内自带热区，不用共享顶层热区。`opacity:0` 仍参与命中测试，淡出的层会继续
  吞点击——这是平台规则，靠 `restart="never"` 让重复点击成为 no-op。
- ★ **loop 循环边界不能闪帧** ★：`repeatCount="indefinite"` 在边界把值跳回
  第一帧。出场类 opacity 用 `0;1;1;0`、transform 用 `起点;起点;终点;起点`，
  首尾都停在不可见状态；`stamp-in` loop 同样用 `2;2;1;2` / `-15°;-15°;0°;-15°`，
  让 2→1、-15°→0° 的盖章动作发生在可见段；`center-shrink` loop 用 `1;0.8;1;1`
  （缩→长回弹→停），避免末 4% 可见快弹回。
- **段数自洽**：所有动画 `values` 段数 = `keyTimes` 段数；`easing:true` 时
  `keySplines` 段数 = `values − 1`，`calcMode="spline"`；`easing:false` 时
  `calcMode="linear"` 且不写 `keySplines`。`P.smilAnimate` 的默认 `calcMode`
  是 `discrete`，所以 linear / spline 都必须显式写。
- 根 `<svg>`：`viewBox="0 0 W H"`、`width="W"`、`height="H"`、
  `preserveAspectRatio="xMidYMin slice"`，`W` 默认 677。内容三种载体：
  `src` → `foreignObject` + 无子元素 section 背景图（`P.bgImageLayer`）；
  `html` → `foreignObject` 原样透传；`lines` → 背景 rect +
  `P.centeredTextLines`（`tspan leaf`）。颜色 / 时长 / 曲线全部走 `T.*`，
  末尾只出一份 `P.mpStyleType()`。
- 禁用 `<script>` / `<style>` / `id` / `class` / `defs` / `href`；文本走
  `<tspan leaf="">`。

**错误路径**：`items` 缺失 / 空 / 非数组，`effect` / `trigger` / `mode` /
`direction` 非法，`switch` 不是恰好 2 项，非 switch 的 `click + loop`，
`limited` 的 `hold <= 0`，`switch` 的 `cycle <= dur + hold`（原文：
`effect="switch" 的 cycle 必须大于 dur + hold（当前 cycle=…，dur=…，hold=…；要留出 A 淡入的时间）`），
`items[i]` 内容
不是恰好一种，`dur` / `distance` / `width` / `height` / `cycle` 非正数，
`delay` / `stagger` 负数，以及 `items[i]` 的覆盖值非法，全部抛带
`auto-motion:` 前缀的中文错误，不静默降级。

**与其余 25 个组件一致**：单体 `validate` 0 error，`render.js` 只保留文末
一份 `<mp-style-type>`，别名层（编号 / 中文名）与 canonical 输入逐字节一致。
与 `motion-in`（§13）的分工：`motion-in` 是「多 item 横向排布的入场编排」，
`auto-motion` 是「同一画布上单层 / 多层的缩放、旋转、位移、抖动、盖章、限时、
切层」；需要横向错峰入场用前者，需要单块内容的动效预设用后者。

契约由 `tests/t_skill_auto_motion.js` 的 551 条断言钉住（9 种 effect、
段数自洽、switch 热区祖先链、loop 首尾值、11 个别名、capabilities 与
roadmap 状态）。

---

## 24. `door-reveal` — 双开门揭晓

两扇半门盖住底图，点哪扇哪扇滑走。出处：清单第 123 项「左右双开门滑动」
（roadmap 滑动族）。视觉模型是「两扇各占半屏的门板合起来是一张完整图，
点开一扇露出底下的另一张图」。

```js
{ type: 'door-reveal',
  src: 'https://mmbiz.qpic.cn/…/0?wx_fmt=png',  // 底图（必填，门滑走后露出的图）
  leftSrc: null,            // 左门图；缺省 = src
  rightSrc: null,           // 右门图；缺省 = src
  height: 500,              // 画布高（必填有限正数，底图与两扇门共用）
  bg: '#f0f0f0',            // 图片未加载时的占位底色
  alt: '双开门揭晓',         // 无障碍标签（最外层 svg 的 aria-label）
  dur: 0.6,                 // 单扇门滑走时长（秒，有限正数）
  easing: '0.42 0 0.58 1',  // 贝塞尔四值字符串（spline）或 false（linear）
  trigger: 'click',         // click | dblclick | touchstart
  mode: 'independent' }     // 目前唯一模式：两扇门各点一次
```

**产物形态**：`<svg viewBox="0 0 677 H" width="677" preserveAspectRatio="xMidYMin slice">`
→ `foreignObject` 全宽底图（`P.bgImageLayer`，先画、压在下面）→ 左门板 `<g>`
（半宽 `foreignObject` 背景图层 + 透明热区 rect + `begin="click"` 的
`animateTransform`，`to="-677 0"`）→ 右门板 `<g>`（同构，`to="677 0"`）→
文末 `<mp-style-type>`。两扇门各用**整图尺寸**（`background-size:677px Hpx`）
做背景，再用 `left center` / `right center` 把各自那一半对准自己的半宽视口——
合起来严丝合缝地重建整图。每扇门占画布宽的一半 **338.5**（677/2 故意保留小数：
整数取整 338+339 会让两扇门的 background-position 拼缝错开 0.5px，合起来不是原图）。

**为什么两扇门必须各点一次（`mode:'independent'`）**：SMIL 的 `begin="click"`
是**事件目标语义**——动画只监听自己**父元素**上的点击，点击沿祖先链冒泡。
本项目又禁止写 id（插件 `sanitizeSVG` 会剥 SVG 侧的 id/class/href），所以：

- 没有 id 就没有「点 A 触发 B」的引用手段；
- 兄弟 `<g>` 上的动画互相看不见对方的点击——点左门只触发左门动画，点右门只触发
  右门动画；
- 一个点击事件不会同时落在两个兄弟 `<g>` 的祖先链上。把两扇门包进一个 `<g>` 再
  挂动画也不行——动画作用于**整组**，两扇门会朝同一方向一起滑走，不是「各开各的」。

所以本组件实现为**每扇门独立可点**：点左门开左门，点右门开右门。
**不要**用 id + `begin="left.click"` 伪造单点双开：id 在插件链路必被剥，到了
编辑器里动画整条静默失效（不报错、就是不动）。

**热区归属**：透明热区 rect 放在**被动画的那个 `<g>` 内**——点 rect 就命中 `<g>`
上的动画，且门板滑走时热区跟着门一起移出画布（不会留下一个看不见的可点区域）。
`restart="never"` 再补一道：动画跑完不再接受重触发。

**约束**：
- `src` 必填且为非空字符串；`height` 必填有限正数；`leftSrc` / `rightSrc`
  缺省 = `src`，给了必须是非空字符串
- `dur` 必须有限正秒数（0 会让 SMIL 直接忽略整条动画）；`easing` 为非空字符串
  （贝塞尔四值，`calcMode="spline"`）或 `false`（`calcMode="linear"`，不带
  `keySplines`）；`trigger` 三态由 `P.beginOf` 放行；`mode` 只接受 `'independent'`，
  其它值抛错
- 底图与两扇门共用同一个 `height`，viewBox 高 = `height`；画布宽恒为 677
- 与 `reveal` / `card-flip` 的分工：`reveal` 是「容器长高」、`card-flip` 是
  「正面淡出」，本组件是「两扇门各向左右滑出」，适合「打开/揭晓」类叙事

---

## 25. `layout-box` — 等分布局盒

2–6 张图卡按等分列宽排一行，每格是一张图 + 可选标题/说明/外链；默认静态排布，
`scroll:true` 时变成容器内横向滑动。出处：清单第 38 项「等分容器滑动」、
第 773/912 项「非全屏容器滑动 / 吸附滑动」。与 `drag-carousel` 的分工：
`drag-carousel` 是「一屏一帧」的整屏图册；`layout-box` 是「一个容器里并排 N 个
等分格子」。

```js
{ type: 'layout-box',
  items: [{ src, alt, bg, href, target, title, text }],  // 2–6 项
  columns: 2,               // 2–4；静态布局必须 = items.length（不传 = min(items.length, 4)）
  gap: 2,                   // 格间距（容器宽百分比，0–20）
  height: 220,              // 图片高度（px，必填有限正数）
  scroll: false,            // true = 容器内横向滚动 + 吸附
  snap: true,               // scroll 时是否吸附到整格（不传时跟着 scroll 走）
  showScrollbar: false,     // scroll 时是否显示横向滚动条
  caption: true }           // 是否渲染每格的 title/text
```

**产物形态**：外层 `<section style="display:block;width:100%;white-space:nowrap;…">`
（`scroll:true` 时加 `overflow-x:scroll` + `scroll-snap-type:x mandatory`）→
每格 `display:inline-block;vertical-align:top;white-space:normal;width:{cellPct}%`
（最后一格不带 margin-right）→ 格内 `<span leaf=""><img></span>` + 标题/说明段落
（`P.leafLine`）。文末 `<mp-style-type>`。

**等分公式**：`cellPct = (100 - gap × (columns - 1)) / columns`——单屏 columns 格
加 (columns-1) 个 gap 恰好 100%。**不用 flex-basis / calc / float / position**
（微信对这几项的支持有缺口，见 §0 drag-carousel 的真机教训）；外层
`white-space:nowrap` 让 inline-block 格子排成一行，格子自己 `white-space:normal`
让标题/说明正常换行。图片走 `P.leafImg`（`<span leaf="">` 包裹是 ProseMirror 的
硬要求；不包会被踢出容器、排布塌成竖排），`object-fit:cover` 让不同比例的图都
铺满格子；标题/说明走 `P.leafLine`（HTML 段落 + leaf span），颜色取 token
（`paper.ink` / `paper.muted`）。

**静态 vs 横滑（列数契约）**：
- **静态（默认，`scroll:false`）**：格子必须恰好排满一行且不滚动，所以
  `columns` **必须等于 `items.length`**（不传 = `min(items.length, 4)`）。
  `columns` 上限 4，因此静态布局最多 4 项；**5–6 项必须开 `scroll:true`**
  （排成可横滑的单行）或拆成多个 `layout-box`，否则组件抛错。
  静态模式下 `columns !== items.length` 也抛错——列数少于项数会横向溢出，
  多于项数会留下空列。
- **横滑（`scroll:true`）**：列数 2–4、项数 2–6，`columns` 可以小于
  `items.length`（不传时 = `min(items.length, 2)`）——一行总宽超过 100%，
  超出的部分正是横向滚动的来源。scroll 模式的产物形态保持不变（与加入静态
  列数契约之前逐字节相同）。

demo 的 `layout-box` 块用 `items:4, columns:2, gap:3, height:220, scroll:true`：
4 项 > 2 列，静态模式会横向溢出，所以必须开 `scroll:true`（也正好演示
「容器内滑动 + 吸附」）。

**外链**：`item.href` 存在时，整格包在 HTML `<a href target>` 里
（`display:inline-block` 的锚点，几何与普通格子完全一致）；`target` 缺省
`_blank`，空串 / `null` 不写 `target` 属性。**锚点在 HTML 正文里、不在 SVG
图层上**——本组件是纯 HTML，没有 SVG 图层，所以不受插件 `sanitizeSVG` 的 href
剥除影响（与 auto-carousel 的 foreignObject 内锚点同一条「href 只活在 HTML 侧」
的裁定）。微信正文里的外部链接可能被平台改写或只放行白名单域名，`href` 是
尽力而为；发布前务必真机点一次。

**约束**：
- `items` 2–6 项（少于 2 / 多于 6 抛错）；每项 `src` 必填非空字符串；
  `href` 给了必须非空字符串，`target` 给了必须是字符串
- `height` 必填有限正数（图片高度 px）；`gap` 0–20（容器宽百分比）；
  `columns` 2–4 的整数；`scroll` / `snap` / `showScrollbar` / `caption` 为布尔
- 超过 6 项不是等分布局，改用 `drag-carousel`（组件错误信息同款指引）

---

## 选型建议

| 想要的效果 | 用 |
| --- | --- |
| **手指左右拖动** | **`drag-carousel`**（原生横向滚动；正文层唯一能真拖的） |
| 多图自动翻页 | `swipe-gallery` |
| 多图无缝循环 | `auto-carousel` |
| 序列帧走带自播（10/12fps，滚到就自动演） | `auto-carousel`（`seamless:false`，见 §2.1） |
| 用户点着切换 | `tap-slider` |
| 点着切换**文字/混排** | `tap-switch` |
| 长文折叠 / 答案隐藏 | `reveal` |
| 答题 / 翻牌 | `card-flip` |
| 一层层往外揭 | `layer-reveal` |
| 一条条擦开 | `wipe-reveal` |
| GIF 替代（序列帧动画） | `frame-anim` |
| 点击弹窗海报 | `popup-card` |
| 自动视差 / 倾斜视差 | `parallax-scroll` |
| 图片弹幕 | `danmaku` |
| 入场动效（旋转/滑出/淡入/放大） | `motion-in` |
| 单层自动编排（缩放/旋转/位移/抖动/盖章/限时/切层） | `auto-motion` |
| 展开套展开 | `nested-reveal` |
| 自动演绎的图解卡片（不点击） | `svg-card` |
| 通栏长图 / 全宽图块（图即正文） | `image-card` |
| 尾部社媒行：图画好图标，盖一层隐形外链 | `ghost-links` |
| 图上热区切态（点哪切哪，N 态互斥） | `zone-flip` |
| 左右两半各自切换（指示灯区/参数对比） | `zone-flip`（前进切换；回退受平台限制，见 §18） |
| **点击展开长图**（折叠态露封面图，超慢 width 扩张展开全图） | **`clip-reveal`**（内容是图；内容为 HTML 时用 `reveal`，见 §19） |
| **全屏浮层点击退场**（盖住第一屏的动画卡，点击后 zoom+slide+fade 退场） | **`dismiss-overlay`**（growPct↔marginTop 耦合自算，见 §20） |
| 图片未加载完成时锁滚动位置、防内容跳动（**编辑器工具手法，读者不可见**，别当动效） | **`spacer-collapse`**（a1 效果 6；唯一「价值是不跳」的组件，见 §21） |
| **标题/底图钉住 + 透明滑帧手滑**（共享画布轮播，单张图做不到的结构） | **`snap-gallery`**（a4 carousel 模式；同组帧必须同 ratio，见 §22） |
| 手指拖动切换（嵌在 SVG 内） | `tap-slider`（SVG 内没有滚动容器，只能点切帧） |

拖拽为什么能做的背景见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §四点五；
Agent 侧同一张表（多一列「为什么」）见 [`component-catalog.md`](../skill/mp-wechat-layout/references/component-catalog.md)。

---

## 后续组件（规划中，未实现）

**保留规划中**：`tab-switcher`（无限选择器）、`double-tap-like`（双击点赞/电子木鱼）。

已从本节移出（早期规划名 → 现行组件名，全部实现并通过校验）：

| 早期规划名 | 现行组件 |
| --- | --- |
| `frame-animation` | `frame-anim`（§9） |
| `parallax` | `parallax-scroll`（§11） |
| `modal-poster` | `popup-card`（§10） |

**后续待办（按优先级）**：

1. **`stageRevealPhase` 回流 `frame-anim` / `indicatorDots`（去重）** ——
   同一个「共享时钟 + discrete 错相」的模式现在有三份实现（`frame-anim` 自己算
   `keyTimes`、`indicatorDots` 自己算、`svg-card` 走 `stageRevealPhase`）。
   三者是同一约束，应收敛成一个真相源，否则改了时钟规则要改三处。
2. **图标 / 形状词汇表** —— `defs` + `<use>` 被禁，图标复用只能把路径复制 N 份
   （见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §一）。可以把常用图标
   （箭头 / 星 / 勾 / 引号）收成一个可复制的片段表，减少手写路径的出错面。
3. **`<image href>` 真机探测** —— 插件 `SVG_BANNED_ATTRS`（`plugin/content/content.js:696`）
   会剥掉 `href`，但已发布文章的参考案例 30/30 张在用 SVG `<image href>`，
   两边证据冲突尚未收口。探测清楚之前图片继续走 foreignObject + section 背景图，
   详见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §3.8。

实现前先在 [`shared/wechat-limits.json`](../shared/wechat-limits.json) 确认所需属性在白名单内，
并在 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) 记录新增的边界（如序列帧的 24fps 帧率要求、
视差的 iOS 13 降级）。

---

## 组件清单与别名

本文档的章节号（`## 0.` … `## 25.`）是 **canonical type** 的编号，也是
`skill/mp-wechat-layout/lib/render.js` 里 `REGISTRY` 的登记顺序——两者必须一一对应
（`tests/t_skill_check.js` 守着这条双向对齐）。

但**调用方不必背 canonical type**。用户给的编辑器组件清单（748 项、22 个类别）里的
**中文名**和**编号**可以直接当 `type` 写：

```json
{ "type": "无缝图（深色模式高亮）" }   // 清单中文名 → image-card（§16）
{ "type": 1 }                          // 清单编号   → image-card（§16）
{ "type": "drag-carousel" }            // canonical  → drag-carousel（§0）
```

解析发生在 `skill/mp-wechat-layout/lib/aliases.js`：`resolveType(input)` 返回
`{ type, preset, item, matchedBy }`，把写法归一化成 canonical type，并带上该清单项的
`preset`（默认 props——spec 里显式写的同名 prop 覆盖它）。canonical 输入走同一条路，
但 `preset` 恒为 null，产物与引入别名层之前**逐字节一致**。

清单项的状态分四种：`implemented`（就是某个组件本身）/ `mapped`（现有组件 + 明确
props 能等价做出来）/ `planned`（需要新机制或新组件）/ `unsupported`（依赖 JS、
随机数、真 3D、音视频自动播放等微信正文不支持的能力）。后两种在解析层**直接抛错**，
并给出族、优先级与三个最接近的可用组件——不产出「长得不像」的降级产物。

- 清单全貌（类别分布 / 族分布 / 下一批待实现）→
  [`../skill/mp-wechat-layout/references/component-roadmap.md`](../skill/mp-wechat-layout/references/component-roadmap.md)
- 机器可读版 → `../skill/mp-wechat-layout/references/component-roadmap.json`
- 命令行 → `node skill/mp-wechat-layout/cli.js roadmap [--json]`

---

## 相关文档

- 微信硬约束与每条禁令的成因 → [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md)
- 发布前检查器（组件参数不合格会被判阻断项） → [`PUBLISH_CHECK.md`](PUBLISH_CHECK.md)
- Agent 自由度（theme / preset / overrides / style / raw） → [`../skill/mp-wechat-layout/references/agent-freedom.md`](../skill/mp-wechat-layout/references/agent-freedom.md)
- Agent 速查（白名单 / 组件 / 样式） → `../skill/mp-wechat-layout/references/`
