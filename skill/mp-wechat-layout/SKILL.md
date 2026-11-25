---
name: mp-wechat-layout
description: 生成微信公众号「秀米级」SVG 交互排版，产出一个可直接导入公众号编辑器的单文件文章页。当用户要求制作公众号图文排版、SVG 交互动画（左右滑动图册、轮播、点击展开、翻牌、序列帧）、或需要把排版内容送进微信公众号编辑器时使用。
---

# mp-wechat-layout — 公众号秀米级 SVG 排版生成

把结构化规格渲染成**自包含单文件 HTML 文章页**，并可一键投进浏览器插件
（native messaging + spool），由插件填进微信公众号编辑器。

## 何时用本 skill

- 用户要做公众号图文排版，尤其是带交互的（滑动、轮播、点击展开、翻牌）
- 用户提到「秀米那种效果」「SVG 交互排版」「公众号黑科技排版」
- 用户要求把排版内容送进微信公众号编辑器

## 三段架构

```
本 skill（生成）  →  spool 稿件（交接）  →  浏览器插件（注入）
skill/lib 渲染      ~/.pubkit/spool/        PubKit 扩展
                    <id>-<platform>.json    native-host 转发 → 新开编辑器页
                    assets/<id>/<n>.<ext>   侧边栏「稿件预览」卡
                    （dataURL 解码落盘）    默认自动填入正文
```

用户最终看到的是：**build 出预览页 → push 投进 spool → 插件侧边栏出现「稿件预览」
卡 → 正文默认自动填入**（payload 显式 `autoInject:false` 时才点「一键填入」）
**→ 内容进编辑器 → 用户自己点发布**。

投递走 **native messaging + spool v2** 协议（事实源：`docs/PUBKIT_PROTOCOL.md`）。
旧的 payload script 交接（`#mp-injector-payload` + 本地 http 服务）已于 2026-11
移除。文章页仍是本地预览（正文直嵌、自包含、零外链），但浏览器里打开产物页时，
扩展的 `plugin/page/bridge.js` 会在右下角**自动挂**「导入到公众号编辑器」——
点击直接走插件 SW 既有的 `mpImport` 路由，不需要 Agent / native messaging 宿主。
这条入口与 native messaging 并列，不恢复旧 payload 协议；普通网页不会出现按钮。

## 快速开始

```bash
# 1. 写规格 JSON
cat > spec.json <<'EOF'
{
  "title": "文章标题",
  "platform": "wechat",
  "blocks": [
    { "type": "drag-carousel",
      "images": [ {"src":"https://mmbiz.qpic.cn/a/640"}, {"src":"https://mmbiz.qpic.cn/b/640"} ],
      "height": 500, "snap": true }
  ]
}
EOF

# 2. 渲染：只落盘，不起服务（本地双击即可预览）
node skill/mp-wechat-layout/cli.js build spec.json -o out/article.html

# 3. 投递：写成 v2 spool 稿件，插件侧会看到「稿件预览」卡
node skill/mp-wechat-layout/cli.js push out/article.html
```

产物页里正文被 `<!--pv-body-->` 标记圈住——`push` 与 `check` 都按它切正文，
所以「检查过的稿子」和「投出去的稿子」永远是同一篇。产物页 `<head>` 里还带一个
`<meta name="pubkit-platform">`，声明这篇稿的目标平台（`push` / `publish` /
预览页浮动按钮都以它为缺省平台来源，读标记而不是猜）。

CLI 还有 `check <spec.json>`（发布前检查）、`validate <spec.json>`（只查渲染层合规）、
`components`（列可用组件）、`capabilities [type]`（Agent 用的机器可读契约）、
`roadmap`（列组件清单 roadmap）、`browsers`（列本机浏览器/宿主/扩展）六个子命令。

## 投递后会发生什么（插件侧自动调起）

`push` 写完 spool 之后：

- 宿主（`agent/native-host.mjs`，Chrome 按需拉起）扫到 `*.json` 就转发给扩展
- 扩展按 `fill-rules.js` 算填充计划（标题/封面/标签/图片）→ 图片归一 → **新开**
  一个公众号编辑器页，产物按页分槽写 storage
- 编辑器页的侧边栏渲染「稿件预览」卡（封面缩略 / 标题 / 标签 / 图片计数 / notes）
- 正文**默认自动注入**（payload 显式 `autoInject:false` 时才等用户点「一键填入」）；
  **插件只填不发布**，发布由用户在编辑器里点

`push` 的可选项：

- `--platform wechat|xhs`：目标平台。**不传时读产物页声明的平台**（见下），
  产物页也没有声明才落到 `wechat`。**产物页自己也会声明平台**：
  规格里的 `"platform"` 字段（`wechat` / `xhs` / `x`，不写或写空 = `wechat`，写别的直接报错）
  会被渲染层写进产物页 `<head>` 的 `<meta name="pubkit-platform">`，`push` / `publish` /
  预览页浮动按钮都以它为**缺省**平台来源——命令行旗标仍然压过它。
- `--browser <id>`：定向到某个浏览器（`chrome` / `arc` / `edge` / `brave` /
  `chromium` / `zigzag` / `ego`），写进 payload 的 `targetBrowser`；不传 = 任意浏览器
- `--spool-dir <目录>`：spool 目录。`--spool-dir` 优先，其次 `PUBKIT_SPOOL_DIR`，
  默认 `~/.pubkit/spool`。**验收 / 试跑时务必显式指定**——默认那个目录是宿主真正
  在扫的，一次手滑的 `push` 就会把稿件送进用户的编辑器。

**平台边界（别越界）**：本 skill 自己的 `push` 只收 `wechat` / `xhs`
（`lib/push.js` 的 `SUPPORTED_PLATFORMS`，旧入口不扩成三平台）。要发 **X**，
走 `skill/pubkit/cli.js publish`（`lib/publish.js` 复用这里的资产流水线，
平台白名单是三平台）。插件侧三个平台都已接入（小红书 / X 走 `importDraftFile`，
平台表里有发布页 URL 与上限），所以「插件侧会明确拒绝小红书」已经是老黄历——
真正受限的只有本 skill 的 push。

**投递前先看一眼目标机器有没有宿主**：

```bash
node skill/mp-wechat-layout/cli.js browsers          # 人类可读
node skill/mp-wechat-layout/cli.js browsers --json   # 机器可读
```

没注册宿主时用 `bash agent/register.sh --extension-id <扩展 ID>`，装完重启浏览器。

**手工场景的备用入口**：如果用户手上已经有一份稿件文件（`.html` 或 `push` 产出的
`.json`），可以让他在扩展 popup 的「稿件文件」区把它拖进去——走的是**同一条**
路由（`importDraftFile` → `handleDraft`），效果与 native 投递一致。

## Design Tokens

**所有组件的默认审美值都来自 [`lib/tokens.js`](lib/tokens.js)——那是唯一事实源。**
组件里不写死色值/字号/间距；要改默认，改 token；要改单个产物，在 props 里显式传值覆盖。

| 分层 | 内容 |
| --- | --- |
| 色板（双上下文） | `color.night.*`（深底封面 / 弹幕 / 翻牌正面）、`color.paper.*`（浅底正文 / 弹窗 / 翻牌答案）、`color.line` / `color.lineNight`（分隔线）、`color.media`（图上圆点）、`color.placeholder`（图未加载占位底） |
| 字号（5 阶） | `type.hint` 13 / `type.para` 16 / `type.item` 20 / `type.lead` 24 / `type.title` 30（各带 `leading`） |
| 间距（8 阶） | `space.xs` 4 / `sm` 8 / `md` 12 / `lg` 16 / `xl` 20 / `2xl` 24 / `3xl` 32 / `4xl` 48 |
| 圆角（4 阶） | `radius.none` 0 / `card` 10 / `frame` 20 / `pill` `999px` |
| 动效·时长 | `motion.dur.switch` 0.4 / `expand` 3 / `open` 1.2 / `grow` 3 / `float` 1 |
| 动效·节奏 | `motion.pace.carousel` 1.2 / `danmaku` 6 / `parallax` 8 / `cardReveal` 0.9 / `zoneFade` 0.3 / `banish` 0.01 |
| 动效·曲线 | `motion.curve.inOut` `0.42 0 0.58 1` / `out` `0.22 1 0.36 1` / `expo` `0.16 1 0.3 1` / `collapse` `1 0 1 0`（spacer-collapse 高度塌陷）；错峰 `motion.stagger.item` 0.25 |
| 文章精度 | `article.canvas` 677（画布宽）、`article.seam` `-0.33vw` / `seamPx` `-1px`（拼缝）、`article.walk.fps10` 0.1 / `fps12` 0.083（走带帧率）、`article.float.amp` 12.5（轻摇振幅）、`article.dot.r` 6 / `gap` 30（指示器圆点） |
| 预览外壳 | `shell.*`（浏览器预览页的配色/字号/圆角，**不进文章**） |

消费规则：props 覆盖一律写成 `props.x === undefined ? T.* : props.x`（`0` / `false` 是合法值，
别用 `||`）；**新增组件禁止硬编码审美值**；新增 token 必须有消费方。
多段 `keySplines` 统一走 `P.splines(curve, n)`（段数必须 = values 段数 − 1，少一条整条动画被浏览器丢弃）。

## Agent 自由度（主题 / preset / style / raw）

调本 skill 时有三层可调空间，**不传任何一层时产物逐字节不变**：

| 层 | 载体 | 适合 |
| --- | --- | --- |
| ① 文档级 theme | `doc.theme`（或 `T.withTheme(theme, fn)`） | 深色版式、品牌色、紧凑间距、动效节奏 |
| ② 块级 preset / overrides | `block.preset` / `block.overrides` | 这一块用另一种推荐写法 / 只改这一项 |
| ③ 块级 style / raw | `block.style` / `block.rawHtml` / `block.rawSvg` | 微调包裹层间距边框 / 清单覆盖不了的自定义内容 |

```json
{
  "title": "夜读",
  "theme": { "color": { "night": { "bg": "#0b1013" } } },
  "blocks": [
    { "type": "image-card", "src": "…", "height": 300, "style": "border-radius:6px" }
  ]
}
```

- theme 只能改 `color` / `type` / `space` / `radius` / `motion` 五个根；
  `article`（画布与平台几何）与 `shell`（预览外壳）是硬约束，改了直接报错。
- props 覆盖顺序（低 → 高）：组件默认 < 别名 preset < `block.preset` < 顶层 props < `block.overrides`。
- `preset` 可以是对象，也可以是**清单编号/中文名**（复用 748 项清单已有的 preset，不另建注册表）；
  跨组件套 preset 报 `PRESET_TYPE_MISMATCH`。
- `style` 落在包裹层 `<section data-block="N">` 上，属性值会被转义；
  过长或含 `javascript:` / `expression(` / `@import` / 标签的样式报 `STYLE_INVALID`。
  **style 是尽力而为**：微信会改写一部分属性，只适合微调，别拿它当布局引擎。
- `rawHtml` / `rawSvg` 是逃生舱（绕过组件注册表），但**不是免检舱**：
  内容里的微信禁用构造照旧会被 `validate` 报出来。

完整契约、错误码与例子见 [`references/agent-freedom.md`](references/agent-freedom.md)。

## 能力清单（capabilities）—— 机器可读契约

`components` 给的是**组件名**，`capabilities` 给的是**契约**：每个组件能传哪些参数、
参数是什么类型 / 必填否 / 默认值 / 取值范围，外加可主题化的 token 全表与块级保留键。

```bash
node cli.js capabilities                  # 26 个组件的总览表（人类可读）
node cli.js capabilities image-card       # 单个组件的完整 props 表 + 可抄的 example
node cli.js capabilities 1                # 编号 / 中文名同样能解析
node cli.js capabilities --json           # 完整 schema（机器可读）
node cli.js capabilities image-card --json  # 单个组件对象
```

`type` 接受三种写法：英文 canonical（`image-card`）、清单中文名（`无缝图（深色模式高亮）`）、
清单编号（`1`）。未知 type 退出码 1，错误信息带别名层的建议。

JSON 结构（`lib/capabilities.js` 的 `capabilities()`）：

```jsonc
{
  "version": 1,
  "generatedBy": "mp-wechat-layout",
  "theme": {
    "themeableRoots": ["color", "type", "space", "radius", "motion"],
    "fixedRoots": ["article", "shell"],
    "tokens": { "color": { … }, "type": { … }, "space": { … }, "radius": { … }, "motion": { … } },
    "notes": "…"
  },
  "block": {
    "fields": ["type", "preset", "overrides", "style", "rawHtml", "rawSvg"],
    "precedence": ["component-default", "alias-preset", "preset", "props", "overrides"],
    "raw": { "fields": ["rawHtml", "rawSvg"], "conflictWith": ["type", "preset", "overrides"] },
    "style": { "maxLength": 2000, "escaped": true },
    "errors": ["THEME_INVALID", "…"]
  },
  "components": [
    {
      "type": "image-card",
      "displayName": "通栏图卡",
      "summary": "…",
      "freedom": "medium",
      "aliases": { "names": ["…"], "ids": [1], "en": ["image", "banner"] },
      "props": [
        { "name": "src", "type": "string", "required": true, "default": null,
          "enum": null, "description": "图片地址（https / dataURL / mmbiz 都行）；缺省组件抛错" }
      ],
      "example": { "type": "image-card", "src": "https://mmbiz.qpic.cn/a.png", "height": 300 }
    }
  ]
}
```

怎么用：

- `props[].required` —— **组件在缺省时会抛错**才是 true（按源码判，不是「通常要给」）。
- `props[].default` —— 默认值来自 token 的写成 `"token:color.paper.bg"` 这种引用串；
  动态算出来的写 `null`。
- `props[].enum` —— 有固定取值时给数组（如 `carrier` 的 `["fo","svg"]`），否则 `null`。
- `props[].description` —— 一句中文：是什么 / 单位 / 什么时候用。
- `theme.tokens` —— 可改的 token 全表（基准值）；传进 `theme` 时按路径深合并。
- `example` —— 每个组件的**最小可渲染** spec，可直接抄。

这一层**不是第二份渲染实现**：组件集合来自 `lib/render.js`、中文名与别名来自
`lib/aliases.js`、token 来自 `lib/tokens.js`、保留键直接 import `render.js` 的
`RESERVED_KEYS`——只有「组件的 props 契约」是它独有的。

## 可用组件

| type | 效果 | 关键 props |
| --- | --- | --- |
| **`drag-carousel`** | **手指左右拖拽**（原生滚动 + 吸附，零 JS） | `images`, `height`, `snap`, `showScrollbar`, `snapStop`(默认 false), `seamFix`(默认 null) |
| `swipe-gallery` | 自动播放图册（SMIL，SVG 内用） | `images`, `height`, `perFrame`, `showDots`, `dotColor` |
| `auto-carousel` | 自动轮播，无缝循环；`seamless:false` 时作**走带**（10/12fps 序列帧自播） | `images`, `height`, `perFrame`, `seamless`, `showDots`, `dotColor` |
| **`snap-gallery`** | **共享画布轮播**（a4 carousel 模式：第一帧不透明图进 `height:0` 壳当画布，其余透明帧进 scroll-snap 横滚条与画布同 y 同高叠上去——标题钉住 + 卡片可滑） | `frames:[{src}]`(≥2，第一帧=画布), `ratio`(必填，同组同 ratio), `snap`(默认 true), `showScrollbar`(默认 false) |
| `tap-slider` | 指示器点击滑帧（图片专用） | `images`, `height`, `transition` |
| `tap-switch` | 点击切换**任意内容**（文字/图片/HTML） | `items:[{lines\|src\|html}]`, `height`, `transition` |
| `reveal` | 点击展开/收起 | `coverLines`, `bodyLines`, `height`, `dur`, `easing`, `bounce` |
| `card-flip` | 渐隐揭晓（答题/翻牌） | `cards:[{frontLines,backLines}]` 或 `frontLines`+`backLines`, `height` |
| `layer-reveal` | 逐层点击揭晓（N 层叠放，点一次揭一层） | `layers:[{lines\|src\|html}]`, `height`, `dur` |
| `wipe-reveal` | 逐条擦除揭晓（N 条不透明带，点一次擦一条） | `bands`, `height`, `content`, `cover`, `dur` |
| `frame-anim` | 序列帧动画（GIF 替代） | `frames:[{lines\|src\|html}]`, `height`, `perFrame`, `loop`, `begin` |
| `popup-card` | 弹出海报 / 点击返回 | `coverLines`, `popupLines`, `height`, `dur` |
| `nested-reveal` | 展开套展开（外层里再套一层展开） | `coverLines`, `inner:{type:"reveal",…}`, `height` |
| `parallax-scroll` | 自动视差 / 倾斜视差（多层不同速度平移） | `layers:[{src,speed}]`, `height`, `dur`, `tilt` |
| `motion-in` | 入场动效（旋转 / 滑出 / 淡入 / 放大） | `items`, `effect`, `stagger`, `trigger`(默认 loop), `cycle` |
| `auto-motion` | 单层自动编排动效（缩放 / 旋转 / 位移 / 抖动 / 盖章 / 限时 / 切层；`switch` 点击后自动回位） | `items`, `effect`, `trigger`, `mode`, `dur`, `delay`, `hold`, `cycle`, `loop`, `stagger`, `direction`, `distance`, `angle`, `from`, `to` |
| `danmaku` | 图片弹幕（文字气泡从右往左飘过） | `items:[{text}]`, `tracks`, `dur`, `src` |
| `svg-card` | **纯 SVG 图解卡片**（逐条点亮，定时循环，**零点击**） | `items:[{text}]`, `title`, `height`, `bg`, `image`, `scrim`, `dur`, `dim`, `loop` |
| **image-card** | **纯图卡**（通栏长图流/全宽图块） | `src`, `alt`(默认 插图), `ratio\|height`, `carrier`(默认 fo), `seam`, `bg` |
| `ghost-links` | **尾部隐形外链阵列**（底图画好图标，上面盖透明外链热区） | `src`, `height`, `links:[{href,x,y,width,height}]`, `columns`(默认 auto) |
| `zone-flip` | **图上热区切态**（点图上不同区域，切到对应状态图，N 态互斥） | `states:[{src}]`, `zones:[{x,y,width,height,target}]`, `height`, `fade`(默认 0.3s), `trigger`(默认 click), `once`(默认 false), `float` |
| **`clip-reveal`** | **点击展开长图**（折叠态露封面图，点击后超慢 `width` 扩张把全图展开） | `coverSrc`, `coverH`, `fullSrc`, `fullH`, `dur`, `trigger`, `once` |
| **`dismiss-overlay`** | **全屏浮层点击退场**（大负 `margin-top` 盖住第一屏，点击后 zoom+slide+fade 退场） | `src`, `viewH`, `growPct`, `growDur`, `fadeDur`, `slideX`, `slideDelay`, `trigger` |
| **`spacer-collapse`** | **占位塌陷**（**编辑器排版工具手法，非读者效果**：百万像素级 svg 先把版面撑开，加载后 0.3s 用 0.01s 把高度打到 0 并冻结，锁滚动位置、防内容跳动） | `height`, `delay`, `dur` |

`svg-card`、`image-card` 与 `auto-motion`（`trigger:'auto'`）是仅有的非交互组件（自动演绎 / 静态呈现 / 定时触发，`begin="0s"`）——其余组件都靠点击触发。
`ghost-links` 是第三种非交互形态：没有 SMIL、没有 `begin`，热区常驻可点（`opacity:0` 不阻止点击，
`pointer-events` 仍是 auto）；读者看到的是完整底图、点到的是隐形外链。
`spacer-collapse` 是第四种非交互形态，且更进一步——**它不是读者效果，是编辑器排版工具的手法**
（a1 效果 6）：一个百万像素级的 svg 在图片未加载完成时先把版面撑开、锁住滚动位置，加载后
0.3s 用 0.01s 把占位高度打到 0 并冻结，防内容跳动。**读者看不到任何动画**（10ms 比一帧还短），
所以别对它抱「看起来在动」的期待，也别为它加花哨动画——它的全部价值就是「不跳」。
巨型 spacer（a6 的 33340 高）不在本组件范围。

所有点击型组件（`reveal` / `card-flip` / `layer-reveal` / `wipe-reveal` / `tap-switch` / `tap-slider` / `zone-flip` / `clip-reveal` / `dismiss-overlay`）
都支持 `trigger: 'click' | 'dblclick' | 'touchstart'`（默认 `click`）。`dblclick` 就是「拍一拍」：
单击不给反馈，双击才触发——顺带利用微信原生「双击屏幕即点赞」把互动数据刷上去
（E2 编辑器有专门的「拍一拍转换器」批量做这件事）。

**走带（序列帧自播，滚到就自动演）用 `auto-carousel` 的 `seamless:false`**：`perFrame` 是
**每帧秒数**——10fps 给 `0.1`、12fps 给 `0.083`（a1 效果 4 的八个实例全是 10fps，a6 效果 ③
是 12fps）。产物恰好 **N 段**（= 帧数；discrete 下少一段末帧永不显示且不报错），
`indefinite` 播完自然归零重播；帧数 > 8 时圆点默认不画（显式 `showDots` 可覆盖）。
与 a1/a6 原文的两处差异（帧轨道步长 677 而非 2000、全幅紧贴轨道而非「卡片底图 + inset
视口」）见 [`references/component-catalog.md`](references/component-catalog.md)。

**三种轮播的分工（按结构选，别按名字猜）**：`drag-carousel` 是正文流 `<img>` 横滚
（inline-block + `white-space:nowrap` 派，帧不透明、无共享画布，每帧各自一张完整的图）；
`auto-carousel` 是 SMIL 自动轮播（`animateTransform` 派，没有交互拖动，滚到就自己播）；
`snap-gallery` 是「标题/画布钉住 + 透明滑帧手滑」的共享画布模式（a4 原文 14 组在用）——
第一帧不透明图进 `height:0` 壳当共享画布（不占文档流高度但照样画出来），其余透明帧进
scroll-snap 横滚条、用 `-0.33vw` 负 margin 与画布同 y 同高叠上去，标题/底图钉住不动、
滑帧只画会变的那一部分。**同组所有帧必须同 `ratio`**（viewBox 高相同才叠得齐，不等抛错）；
第一帧须不透明、其余须透明由调用方保证（滑帧 section 底色默认 `transparent` 正是为了让
透明 PNG 透出画布）。

每个组件的微信约束与参数契约见 [`references/component-catalog.md`](references/component-catalog.md)。

## 按中文名 / 编号调用（清单别名）

组件清单（用户给的编辑器组件表，共 748 项、22 个类别）里的**中文名**和**编号**可以直接
当 `type` 写——渲染层自己归一化成 canonical type，不用先查表：

```json
{ "type": "无缝图（深色模式高亮）" }   // 清单里的中文名 → image-card
{ "type": 1 }                          // 清单编号         → image-card
{ "type": "drag-carousel" }            // canonical type  → drag-carousel
```

三种写法指向同一个组件。清单项带的 `preset` 是**默认 props**，spec 里显式写的同名 prop
覆盖它（`{ "type": 1, "seam": "0" }` 的 seam 就是 0，不是 preset 里的 -0.33vw）。

做不到的项**不悄悄降级**，直接报错并说清是「已登记但未实现」还是「平台不支持」、
属于哪个族、优先级多少、还有哪三个组件最接近：

```
组件 "幸运抽签-点击式（默认五签）"（编号 95）已登记但平台不支持：…
  最近的可用组件：tap-switch（任意内容点击切换）/ tap-slider（图片点击切换）/ zone-flip（图上热区切态）
```

- 清单全貌： [`references/component-roadmap.md`](references/component-roadmap.md)
  （机器可读版 `references/component-roadmap.json`）
- 命令行：`node cli.js roadmap`（按状态/类别/族汇总 + 下一批待实现）、`node cli.js roadmap --json`
- 解析层：`lib/aliases.js`（`resolveType` / `listAliases` / `roadmapSummary`）

## 硬约束（不知道这些就会产出微信不认的东西）

完整边界规范见 [`references/wechat-svg-whitelist.md`](references/wechat-svg-whitelist.md) 与仓库 [`docs/WECHAT_LIMITS.md`](../../docs/WECHAT_LIMITS.md)。样式规则速查见 [`references/styling-rules.md`](references/styling-rules.md)。最关键的六条：

1. **行内内容必须包 `<span leaf="">`**（文字与 `<img>` 都要）。微信正文是 ProseMirror，只承认 leaf span 承载行内内容——不包的话文字退回默认正文样式、`<img>` 被踢出容器各自成块（横向排布塌成竖排）。组件侧用 `primitives.leafLine` / `leafImg`，`validate.js` ⑬ 报错误级 `NO_LEAF_SPAN`。
2. **`id`/`class`/`defs`/`href`/`xlink:*` 一律禁用**。连带后果：渐变、裁剪路径、滤镜、`<use>`、`mpath` 全部不可用；SVG `<image href>` 也不可用。**foreignObject 里的图片用 section 的 `background-image:url(...)`，不用 `<img>`**（2026-10-31 真机反馈：微信图片组件会按变换后的容器宽度重算 `<img>` 大小，foreignObject 里的图被缩两次、真机只剩 64%；背景图不走图片组件）。根 `<svg>` 元素上的 CSS `background-image` **可用**（replaced element 有盒；2026-11 实测：a1 279 处 / a2 33 处 / a5 8/8 / a6 37 处全部渲染，`image-card` 的 `carrier:'svg'` 就在用）——但 **SVG 图形子元素**（`<rect>`/`<circle>`/`<path>`，无盒）上的仍**不渲染**（连 Chrome 都不渲染），所以 `imageRect` 那类仍必须写 `fill`/`background-color` 占位（[`docs/WECHAT_LIMITS.md`](../../docs/WECHAT_LIMITS.md) §3.9①）。foreignObject 里的 HTML section 是正文内容，背景图同样正常（白名单 §一 `href` 行 / §三 `url()` 行：`background-image:url(...)` 不加引号即可）。
2b. **产物含 `foreignObject` / SMIL 动画时，必须经官方 JSAPI 注入**（`mp_editor_insert_html`，且要在页面主世界执行）。回退到 `execCommand('insertHTML')` 会被微信编辑器的 schema **丢掉整棵 SVG 子树**——真机上表现为文字摊平、图片竖排、交互全失效，而本地测试全绿。插件侧由 `plugin/content/content.js` 的 `hasSvgInteraction()` 在回退前抛错兜底（不再有产物级警告：那是运行时状态，作者无法处理）。详见 [`docs/WECHAT_LIMITS.md`](../../docs/WECHAT_LIMITS.md) §3.4。
3. **`<svg>` 元素的 `width` 属性禁百分比**（微信忽略它、按 viewBox 尺寸渲染），顶层 `viewBox` 宽 = svg 的 `width` 属性 = **677**（微信会把 svg 盒钳到正文框宽并缩放内容）。
   **但 HTML 侧（section / img / foreignObject 子元素）必须用百分比**（2026-10-31 真机反馈「图片只能看到一半」）：微信的正文框只有 ~432px（设备相关），而 **HTML 内容不会被钳到框宽**（只有 svg 会）——写死 677px 的帧原样渲染后被设备右缘裁掉。所以 `drag-carousel` 用「容器 100% → 帧 100% → 图 100%」三级链、`reveal` 的 foreignObject 用 `100%`，内容跟着框宽自适应。详见 [`docs/WECHAT_LIMITS.md`](../../docs/WECHAT_LIMITS.md) §3.4d。
   **画布 1:1**（2026-10-30 定，此前是「viewBox 750 + width 677 + height 补偿」的旧规约）：
   - svg 的 `width` 属性 = **677**（微信正文容器宽）。写 750 会被「内容结构检测」判「溢出 / 居中不一致」。
   - `viewBox` 宽**必须等于** `width`（都 677），`height` 直接写坐标系数值。
   - **例外：height 会被动画拉高的 svg（`reveal` / `nested-reveal`）不写 viewBox**、
     不写 `preserveAspectRatio`（2026-10-31 真机反馈「初始太小，展开后变大」：
     微信按默认 meet 算缩放比，折叠态会缩到 0.38。无 viewBox → 用户单位 = px →
     meet/slice/CSS-px 三种渲染模型都 1:1）。静态高度的 svg 照旧写 viewBox。
   - 为什么不能用旧规约：**微信对 `foreignObject` 里的 HTML 不走 viewBox 缩放**
     （按 CSS px 直接渲染）。viewBox 750 + width 677 时，Chrome 里 750px 内容被缩到
     677px，微信里不缩 → 750px 落进 677px 容器，宽出 10.8%。真机两次反馈
     「展开时继续变大」都是这个根因。画布与 width 一致后，缩不缩放都是 1:1。
   - `preserveAspectRatio="xMidYMin slice"`（画布 1:1 时与 `meet` 等价，保留是为兼容历史产物）。
4. **`background:url()` 里的地址不能加引号**（单双都不行）。
5. **`<text>` 内的文字必须包 `<tspan leaf="">`**，否则微信不渲染。
6. **文末必须追加 `<mp-style-type data-value="10000">`**（渲染层已自动处理，不要在 spec 里手写）。

另外两条真机验证出来的组件级规则：

7. **`animateTransform` 用 `values`，不用 `to`**。调研文档与所有真机验证过的组件（`swipe-gallery` / `auto-carousel` / `card-flip`）一律用 `values`；微信的 SVG 引擎对 `to=` 支持不完整——2026-10-29 真机实测 `tap-slider` 用 `to` 时点动不动，换成单值 `values` + `calcMode="discrete"` 后正常。
8. **正文字号按 1:1 画布写（显示时不缩放）**。微信正文默认 15-16px，所以 SVG 内的正文别写 26px 以上；`reveal` 的 `bodySize` 默认 20（2026-10-29 真机反馈「打开之后的字有点太大了」后从 26 调下来的，当时画布 750 还要乘 0.9027，现在直接显示）。

另外：`<animate attributeName="width">` + `repeatCount="indefinite"` 在 2022.3 后循环会失效，用有限次数 + `fill="freeze"`。

## 手指拖拽是**可以**做的（一条已更正的能力判断）

早期版本写过「微信禁 JS，所以没有 touch drag」——**这是错的**。

微信禁的是 `<script>`，不是浏览器原生能力。用
`overflow-x:scroll` + `scroll-snap-type:x mandatory` 纯 CSS 就能实现**真正的原生横向拖拽**，
零 JS、零 SMIL。**默认用 `drag-carousel`。**

两个扩权 prop（2026-11-02 新增，**默认全关 = 既有产物零变化**）：`snapStop:true` 给外层
容器加 `scroll-snap-stop:always`——吸附到位后禁止一次惯性连滑多帧（a1 的 scroll-snap
细节）；`seamFix:'-1px'` 给外层容器加 `margin-top:-1px`——负 margin 拼缝消灭图间白缝
（a2 的 32 处 -1px 手法，语义同 `image-card` 的 `seam`）。

`swipe-gallery` / `tap-slider` / `auto-carousel` 是 SMIL 模拟，只用于
「必须嵌在 SVG 内部、拿不到 HTML 滚动容器」的场景。

## 图片处理

`spec` 里图片 `src` 分三类，插件会自动处理：

| src 形态 | 行为 |
| --- | --- |
| `https://mmbiz.qpic.cn/...` | 微信自有域名，跳过上传直接用 |
| `data:image/png;base64,...` | 自动上传到素材库 |
| 其他 http(s) URL | 自动下载后上传到素材库 |

所以 spec 里可以直接写外链图，插件会兜住。本地路径（`./a.png`）需要用户在面板里手动选文件。

## 发布前检查

`check` 答「这篇能不能发、卡住的是什么」，`validate` 答「这段 HTML 会不会生效」。分工见
[`docs/PUBLISH_CHECK.md`](../../docs/PUBLISH_CHECK.md)。

```bash
node cli.js check spec.json          # 人类可读报告，每条带修复建议
node cli.js check spec.json --json   # 机器可读，给 CI
node cli.js check --html out.html   # 直接查已渲染产物
```

`check --strict` 的退出码：**0** 全过 · **2** 有阻断项 · **3** 只有警告。
交付给用户前跑一次，把阻断项说清楚。

## 合规检查

`render()` 会自动跑 12 项检查，结果写进 payload，也在文章页的页头横幅上标出
error/warning。生成期就暴露问题，不要等注入后才发现。

```bash
node skill/mp-wechat-layout/cli.js validate spec.json --strict   # 有 error 则退出码 2，可接 CI
```

## 交付给用户时

1. 运行 `build`，拿到产物页路径——**本地双击即可预览**（自包含、零外链）
2. 运行 `push` 投进 spool；确认目标机器已注册宿主（`browsers` 子命令）
3. 提醒用户：打开目标浏览器，扩展会新开编辑器页并**自动填入正文**（显式
   `autoInject:false` 的稿件才需要在侧边栏点「一键填入」）
4. 若报告有合规 error，先说明哪些效果可能不生效，再交付

写 spec 时的速查：组件与 props 见 [`references/component-catalog.md`](references/component-catalog.md)，自由度（theme / preset / overrides / style / raw）见 [`references/agent-freedom.md`](references/agent-freedom.md)，白名单见 [`references/wechat-svg-whitelist.md`](references/wechat-svg-whitelist.md)，样式规则见 [`references/styling-rules.md`](references/styling-rules.md)。

真机效果验证需要安卓真机与 adb 工具链（本分支未随附）。注意：**本地工具链跑在 Blink 内核上，微信 X5 的独有行为必须人工在微信里预览确认。**
