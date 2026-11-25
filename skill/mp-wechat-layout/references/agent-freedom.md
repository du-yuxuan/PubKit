# Agent 自由度 —— 三层可调空间

> 面向调本 skill 的 Agent：**什么能改、改到什么程度、哪些绝对不能碰**。
> 组件与 props 的速查在 [`component-catalog.md`](component-catalog.md)，
> 微信硬约束在 [`wechat-svg-whitelist.md`](wechat-svg-whitelist.md)。

排版这件事有三层自由度，从粗到细：

| 层 | 作用域 | 载体 | 适合 |
| --- | --- | --- | --- |
| ① **文档级 theme** | 整篇 | `doc.theme` / `T.withTheme()` | 深色版式、品牌色、紧凑间距、动效节奏 |
| ② **块级 preset / overrides** | 一个块 | `block.preset` / `block.overrides` | 「这一块用另一种推荐写法」「只改这一项」 |
| ③ **块级 style / raw** | 一个块的包裹层或内容 | `block.style` / `block.rawHtml` / `block.rawSvg` | 微调间距边框、清单覆盖不了的自定义 HTML/SVG |

**不传任何一层时，产物与引入这套机制之前逐字节相同**——这是硬约束，不是承诺：
`tests/t_skill_freedom.js` 与 `tests/t_skill_aliases.js` 一起守着它。

---

## ① 文档级 theme

### 能改什么

| 根 | 键 | 说明 |
| --- | --- | --- |
| `color` | `night.bg` / `night.surface` / `night.ink` / `night.muted`、`paper.bg` / `paper.surface` / `paper.ink` / `paper.muted`、`line` / `lineNight` / `media` / `placeholder` / `bubble` | 两套上下文色板（深底 / 浅底） |
| `type` | `hint` / `para` / `item` / `lead` / `title`，每阶含 `size` 与 `leading` | 5 阶字号 |
| `space` | `xs` `sm` `md` `lg` `xl` `2xl` `3xl` `4xl` | 8 阶间距 |
| `radius` | `none` / `card` / `frame` / `pill` | 圆角 |
| `motion` | `dur.*`（交互时长）、`pace.*`（内容节奏）、`curve.*`（缓动）、`stagger.item` | 动效参数 |

### 不能改什么（硬约束）

| 根 | 为什么不能改 |
| --- | --- |
| `article` | **画布与平台几何**：677 正文宽、拼缝档位、帧率档、轻摇振幅、指示器圆点。改了产物就放不进微信。 |
| `shell` | **预览外壳**：本地浏览器预览页的配色/字号/圆角，它本来就不进文章正文。 |

试着用 `theme: {article: {canvas: 750}}` 会直接报错（`THEME_NOT_ALLOWED`），
不是「改了但不生效」。

### 怎么用

```json
{
  "title": "夜读",
  "theme": { "color": { "night": { "bg": "#0b1013", "ink": "#e8eef0" } } },
  "blocks": [ { "type": "reveal", "coverLines": ["封面"], "bodyLines": ["正文"] } ]
}
```

也可以在代码里用同一套 API（`lib/tokens.js`）：

```js
const T = require('./lib/tokens.js');

T.withTheme({ color: { night: { bg: '#010203' } } }, () => {
  // 此刻 T.color.night.bg === '#010203'
  const html = renderBlock(spec);
});
// 出了 withTheme，T.color.night.bg 回到基准值
```

API：

| 调用 | 语义 |
| --- | --- |
| `T.withTheme(theme, fn)` | 同步执行 `fn`，期间生效，退出即恢复（try/finally）。可嵌套。 |
| `T.resolveTheme(theme)` | 把 theme 深合并到基准表，返回**冻结**的主题对象；空对象返回基准表本身。 |
| `T.currentTheme` | 当前生效的主题（默认 = 基准表）。 |
| `T.BASE` | 深冻结的基准 token 表。 |

三条容易踩的：

1. **嵌套是「替换」不是「叠加」**：内层主题是**基于基准表解析**的完整主题，
   内层没提到的 token 回到基准值。只想改一项又不想丢外层，用**空主题**
   （`withTheme({}, fn)`）——空主题**不改变**当前主题（`undefined` / `null` / `{}` 都一样），
   这是嵌套时保住外层主题的办法。
2. **显式 props 赢过主题**：组件 props 里显式写的 `bg` / `color` 优先于 token，
   主题不会覆盖它。主题改的是「默认值」。
3. **主题只包住正文产物**：本地预览页的外壳（页头/横幅/边框）永远是浅色外壳，
   不会被深色主题染黑——外壳不是文章的一部分。

### 校验（写错了会指名道姓地报错）

| 错误码 | 什么时候 | 消息里有什么 |
| --- | --- | --- |
| `THEME_INVALID` | theme 不是普通对象（数组 / 数字 / 字符串 / `null`） | 「theme 必须是普通对象（得到 …）」 |
| `THEME_NOT_ALLOWED` | 想改 `article` / `shell` | 完整路径 + 可改的根清单 |
| `THEME_UNKNOWN_PATH` | 路径不存在（如 `theme.color.foo`） | 完整路径 + **该层可用键** |
| `THEME_TYPE_MISMATCH` | base 是对象而 theme 给标量（反之亦然）、数字给了字符串、字符串给了数字、数字不是有限数、字符串为空 | 完整路径 + 实际收到的值 |

颜色**不校验格式**：`#hex`、`rgba(...)`、`var(--x)` 都放行——这层只管「值的类型对不对」。

### `color.bubble`（弹幕气泡底）

`color.bubble` = `rgba(0,0,0,0.45)`，是弹幕气泡的半透明底。
它原先是 `components/danmaku.js` 里的一个字面量——绕过 token 体系，
于是「换个主题把弹幕气泡调亮一点」这件事做不到。现在收进 token 根，
**值与原字面量逐字相同**，所以默认产物逐字节不变（`tests/t_skill_freedom.js` 守着）。

```json
{ "theme": { "color": { "bubble": "#010203" } } }
```

---

## ② 块级 preset / overrides

### props 的覆盖顺序（低 → 高）

| 优先级 | 来源 | 例子 |
| --- | --- | --- |
| 1 | **组件自身默认值** | `svg-card` 的底色默认取 `T.color.paper.bg` |
| 2 | **别名 preset**（`resolveType` 带回来的那份） | `{ "type": 1 }` → `seam: "-0.33vw"` |
| 3 | **`block.preset`** | `{ "preset": { "seam": "-1vw" } }` |
| 4 | **顶层显式 props** | `{ "seam": "-2vw" }` |
| 5 | **`block.overrides`** | `{ "overrides": { "seam": "-3vw" } }` |

越具体越靠后、越优先。「别名 preset 是默认、显式 props 覆盖它」这条老规矩没变，
`preset` 与 `overrides` 只是把它扩成了五层。

### `block.preset` 的两种写法

```json
{ "type": "image-card", "preset": { "seam": "-1vw" } }   // 对象：直接当默认 props
{ "type": "image-card", "preset": 1 }                    // 编号：复用清单第 1 项的 preset
{ "type": "image-card", "preset": "无缝图（深色模式高亮）" }  // 中文名：同上
```

编号/中文名**复用 748 项清单里已有的 preset**，不新建第二套注册表。
但解析出的 canonical type 必须与本块的 `type` 相同——跨组件套 preset 是语义错误，
直接报 `PRESET_TYPE_MISMATCH`（不静默套用）。

### `block.overrides`

最后一层覆盖，只能改**组件 props**。不许含保留键
（`type` / `preset` / `overrides` / `style` / `rawHtml` / `rawSvg`），
否则报 `OVERRIDES_INVALID`——保留键是渲染控制面，不该从 props 通道绕进去。

### 保留键

`type` / `preset` / `overrides` / `style` / `rawHtml` / `rawSvg` 是**保留键**：
它们**不进组件 props**。组件只看见自己的参数。

---

## ③ 块级 style / raw

### `block.style` —— 包裹层行内样式

```json
{ "type": "image-card", "src": "…", "height": 300, "style": "border-radius:8px;margin-top:4px" }
```

落在包裹层 `<section data-block="N" style="…">` 上（空字符串 = 不写 style 属性）。
属性值会被 HTML 转义（`&` `<` `>` `"`）。

限制：

- 最长 **2000 字符**
- 拒绝 `javascript:` / `expression(` / `@import` / `behavior:` / `-moz-binding`
- 拒绝 `<script` `<style` `<iframe` `<object` `<embed` `<link` `<meta` 等标签
- 违规抛 `STYLE_INVALID`

**style 是「尽力而为」**：微信正文只认行内 style，但它会改写一部分属性
（`max-width` 被忽略、`margin-left` 负值被抹平、`position` 需要 `display:flex` 祖先、
`float` / `grid` / `div` 直接丢弃）。所以 style 只适合做**微调**（间距、圆角、边框、对齐），
不要拿它实现布局引擎。改完一定跑一次 `cli.js check`。

### `block.rawHtml` / `block.rawSvg` —— 逃生舱

清单覆盖不了的需求（比如一段必须原样保留的 HTML），可以绕过组件注册表：

```json
{ "rawHtml": "<p style=\"text-align:center\">手写段落</p>" }
{ "rawSvg": "<svg viewBox=\"0 0 677 100\" width=\"677\" height=\"100\"><rect width=\"677\" height=\"100\" fill=\"#eee\"/></svg>" }
```

规则：

- `rawHtml` 与 `rawSvg` **互斥**；与 `type` / `preset` / `overrides` 同时出现也报错
  （`RAW_CONFLICT`）——raw 内容不走组件注册表，没有 props 可覆盖。
- `rawHtml` 必须是非空字符串，**原样**进正文（仍会被剥掉块内那份 `mp-style-type`，
  全文末尾照旧只留一份）。
- `rawSvg` 必须是完整的 `<svg …>…</svg>`（微信正文里顶层 svg 才有 viewBox 语义），
  否则报 `RAW_INVALID`。
- `style` 对 raw 块**同样生效**（落在包裹层上）。
- **raw 不是免检舱**：内容里的微信禁用构造照旧由 `validate` 报出来
  （`render()` 的 `compliance.errors` 里会出现 `BANNED_ELEMENT` 等），
  `check` 也会把它升级成阻断项。raw 只是绕过组件，不是绕过检查。
- `payload.meta.components` 对 raw 块记成 `raw-html` / `raw-svg`。

---

## 能力清单（capabilities）

> 这一节回答的是「**有哪些组件、每个组件能传哪些参数、参数是什么约束、
> 主题能改哪些 token、块级保留键有哪些**」——一份机器可读的契约。

### 命令

```bash
node cli.js capabilities                    # 26 个组件的总览表（人类可读）
node cli.js capabilities image-card         # 单个组件的完整 props 表 + 可抄的 example
node cli.js capabilities 1                  # 编号 / 中文名同样能解析
node cli.js capabilities --json             # 完整 schema（机器可读）
node cli.js capabilities image-card --json  # 单个组件对象
```

`type` 接受三种写法：英文 canonical（`image-card`）、清单中文名（`无缝图（深色模式高亮）`）、
清单编号（`1`）。未知 type 退出码 1，错误信息带别名层的建议（不打印 stack）。

库入口：`lib/capabilities.js` 的 `capabilities()` / `capabilitiesFor(input)` /
`themeSchema()` / `blockSchema()`。

### JSON 结构

```jsonc
{
  "version": 1,
  "generatedBy": "mp-wechat-layout",
  "theme": {
    "themeableRoots": ["color", "type", "space", "radius", "motion"],
    "fixedRoots": ["article", "shell"],
    "tokens": {
      "color":  { "night": { … }, "paper": { … }, "line": "…", "media": "…",
                  "placeholder": "…", "bubble": "rgba(0,0,0,0.45)" },
      "type":   { "hint": { "size": 13, "leading": 1.5 }, … },
      "space":  { "xs": 4, "sm": 8, …, "2xl": 24, "3xl": 32, "4xl": 48 },
      "radius": { "none": 0, "card": 10, "frame": 20, "pill": "999px" },
      "motion": { "dur": { … }, "pace": { … }, "curve": { … }, "stagger": { … } }
    },
    "notes": "…"
  },
  "block": {
    "fields": ["type", "preset", "overrides", "style", "rawHtml", "rawSvg"],
    "precedence": ["component-default", "alias-preset", "preset", "props", "overrides"],
    "raw": { "fields": ["rawHtml", "rawSvg"], "conflictWith": ["type", "preset", "overrides"] },
    "style": { "maxLength": 2000, "escaped": true },
    "errors": ["THEME_INVALID", "THEME_NOT_ALLOWED", "THEME_UNKNOWN_PATH",
               "THEME_TYPE_MISMATCH", "PRESET_TYPE_MISMATCH", "PRESET_INVALID",
               "OVERRIDES_INVALID", "STYLE_INVALID", "RAW_CONFLICT", "RAW_INVALID"]
  },
  "components": [
    {
      "type": "image-card",
      "displayName": "通栏图卡",
      "summary": "通栏长图 / 全宽图块（图占满正文框）",
      "freedom": "medium",
      "aliases": { "names": ["无缝图（深色模式高亮）"], "ids": [1], "en": ["image", "banner"] },
      "props": [
        { "name": "src", "type": "string", "required": true, "default": null,
          "enum": null, "description": "图片地址（https / dataURL / mmbiz 都行）；缺省组件抛错" },
        { "name": "ratio", "type": "number", "required": false, "default": null,
          "enum": null, "description": "高/宽比；与 height **二选一**（都给或都不给组件抛错）" }
      ],
      "example": { "type": "image-card", "src": "https://mmbiz.qpic.cn/a.png", "height": 300 }
    }
  ]
}
```

### 怎么用 `props[]` 选参数

| 字段 | 语义 | 怎么用 |
| --- | --- | --- |
| `name` | 组件内唯一的参数名 | 直接当 spec 的顶层 key 写 |
| `type` | `string` / `number` / `boolean` / `object` / `array` / `any` | 决定值的形状；`object` / `array` 的字段结构看 `description` |
| `required` | **组件在缺省时会抛错**才是 true（按源码判，不是「通常要给」） | true → 必须给；false → 可省，但要看 `default` |
| `default` | JSON 可序列化的字面量 | 来自 token 的写成 `"token:color.paper.bg"` 这种引用串；动态算出来的写 `null` |
| `enum` | 有固定取值时给数组，否则 `null` | 只能取数组里的值，否则组件抛错（如 `carrier` 的 `["fo","svg"]`） |
| `description` | 一句中文：是什么 / 单位 / 什么时候用 | 选参数时读它；它是「**为什么用这个参数**」而不是复述参数名 |

`props` 表覆盖组件源码里**全部** `props.<name>` 引用（不只是速查表里的那几个）——
`card-flip` 的 `frontBg`/`backBg`、`reveal` 的 `bounce`、`svg-card` 的 `scrim`/`titleColor`
都在里面。`tests/t_skill_capabilities.js` 逐条比对「源码里用到的」与「表里声明的」，
少一条就红。

### 怎么用 `theme.tokens` 查可改的 token

`theme.tokens` 是**基准值**（= `T.BASE` 的可主题化根，深拷贝）。
传进 `theme` 时按路径深合并——**未提及的键保持基准值**。

```js
const CAP = require('./lib/capabilities.js');
const color = CAP.themeSchema().tokens.color;
// color.night.bg / color.paper.bg / color.bubble / …
// 写进 spec：{ "theme": { "color": { "bubble": "#010203" } } }
```

`themeableRoots` 恰好 5 个（`color` / `type` / `space` / `radius` / `motion`），
`fixedRoots` 恰好 `article` / `shell`（硬约束，改了报 `THEME_NOT_ALLOWED`）。

### 这一层**不是**第二份渲染实现

| 事实 | 来自 |
| --- | --- |
| 组件集合与顺序 | `lib/render.js` 的 `REGISTRY` / `listComponents()` |
| 中文名 / 自由度 | `lib/aliases.js` 的 `COMPONENT_META` |
| 别名（中文名 / 编号 / 英文） | `lib/aliases.js` 的 `aliasesOf()` |
| 主题 token 基准值 | `lib/tokens.js` 的 `T.BASE`（只取可主题化根） |
| 块级保留键 | `lib/render.js` 的 `RESERVED_KEYS`（**直接 import，不复制**） |
| 组件的 props 契约 | **只有这一项是 capabilities 独有的** |

---

## 错误码速查
| 错误码 | 含义 |
| --- | --- |
| `THEME_INVALID` / `THEME_NOT_ALLOWED` / `THEME_UNKNOWN_PATH` / `THEME_TYPE_MISMATCH` | 主题写错了（消息带完整路径） |
| `PRESET_TYPE_MISMATCH` | `preset` 解析到的组件与本块不是同一个 |
| `PRESET_INVALID` | `preset` 既不是对象也不是清单编号/中文名 |
| `OVERRIDES_INVALID` | `overrides` 不是对象，或含保留键 |
| `STYLE_INVALID` | `style` 过长 / 含被禁构造 / 不是字符串 |
| `RAW_CONFLICT` | `rawHtml` 与 `rawSvg` 互斥，或 raw 与 type/preset/overrides 冲突 |
| `RAW_INVALID` | `rawHtml` 为空，或 `rawSvg` 的根不是 `<svg>` |

这些错误**不会被吞掉**：`render` / `renderBlock` 直接抛出可读的中文错误，
`cli.js check` 会把它们报成阻断项。

---

## 三个例子

**深色主题**（整篇深底）：

```json
{
  "title": "夜读",
  "theme": {
    "color": {
      "night": { "bg": "#0b1013", "surface": "#16232b", "ink": "#e9f1f4", "muted": "#8fa3ae" },
      "paper": { "bg": "#12191d", "surface": "#1b262c", "ink": "#e9f1f4", "muted": "#8fa3ae" }
    }
  },
  "blocks": [ { "type": "svg-card", "title": "目录", "items": [ { "text": "第一章" } ] } ]
}
```

**品牌色 + 紧凑间距**：

```json
{
  "title": "新品发布",
  "theme": {
    "color": { "paper": { "ink": "#101820" }, "line": "#ff5a1f" },
    "space": { "xs": 2, "sm": 6, "md": 10, "lg": 14 },
    "radius": { "card": 4 }
  },
  "blocks": [ { "type": "image-card", "src": "…", "height": 320 } ]
}
```

**单块微调 + 自定义 SVG**：

```json
{
  "title": "案例",
  "blocks": [
    { "type": "image-card", "src": "…", "height": 300, "style": "border-radius:6px" },
    { "rawSvg": "<svg viewBox=\"0 0 677 120\" width=\"677\" height=\"120\"><rect width=\"677\" height=\"120\" fill=\"#f6f7f8\"/><text x=\"338\" y=\"66\" text-anchor=\"middle\" font-size=\"20\" fill=\"#333\">自绘说明</text></svg>" }
  ]
}
```

---

## 相关文档

- 组件与 props 速查 → [`component-catalog.md`](component-catalog.md)
- 机器可读契约（capabilities） → `node cli.js capabilities --json`
- 微信硬约束（哪些属性会被微信改写） → [`wechat-svg-whitelist.md`](wechat-svg-whitelist.md)
- 样式规则速查 → [`styling-rules.md`](styling-rules.md)
- token 全表 → `../lib/tokens.js`
- 清单别名与 preset → [`component-roadmap.md`](component-roadmap.md)
