# 发布前检查器（`cli.js check`）

> 回答一个问题：**这篇文章现在能发吗？不能的话，卡住的是什么？**
>
> 与 `validate` 的分工：`validate` 答「这段 HTML 在微信里会不会生效」（渲染层）；
> `check` 答「这篇文章作为一篇公众号图文，具不具备发布条件」（发布层）。
> 两者互补——`check` 会把 `validate` 的 error 一并升级为阻断项。

```bash
S=skill/mp-wechat-layout

node $S/cli.js check spec.json               # 人类可读报告
node $S/cli.js check spec.json --json        # 机器可读（CI 用）
node $S/cli.js check --html out/article.html # 直接查已渲染产物
```

---

## 一、退出码分级

`check` 的退出码是**分级**的，便于 CI 按严重程度区分：

| 退出码 | 含义 | 什么时候用 |
| --- | --- | --- |
| **0** | 无阻断项 | 通过 |
| **2** | 有阻断项（blocking） | 不修不能发布 |
| **3** | 只有警告（warning） | 能发，但建议改 |
| **1** | 用法错误 / 文件读不到 / JSON 非法 | 参数或输入问题，不是文章问题 |

**注意**：不加 `--strict` 时**永远返回 0**——报告照样打印，只是不影响退出码。
接 CI 时要分级就得加 `--strict`。

`--json` 时 stdout 只有一份 JSON（人类可读提示走 stderr），可以直接 `| jq`。

---

## 二、检查项

### 阻断项（blocking）——不修就不能发

| code | 判据 | 为什么阻断 |
| --- | --- | --- |
| `TITLE_EMPTY` | 标题为空或只有空白字符 | 公众号编辑器不接受无标题图文 |
| `TITLE_MISSING` | spec 里没有 `title` 字段 | 同上 |
| `TITLE_WHITESPACE` | 标题首尾有空白 | 会被裁掉，但值得提示 |
| `TITLE_MULTILINE` | 标题含换行 | 公众号标题是单行 |
| `SPEC_INVALID` | 规格不是对象 | spec 顶层必须是 `{title, blocks}` |
| `SPEC_NO_BLOCKS` | 缺 `blocks` 或不是数组 | 没有可渲染的内容 |
| `SPEC_EMPTY_BLOCKS` | `blocks` 是空数组 | 同上 |
| `COMPONENT_NO_TYPE` | 组件缺 `type` | render 无法判断渲染什么 |
| `COMPONENT_UNKNOWN` | 组件类型不在注册表里 | 拼错类型名（也包括清单别名写错） |
| `COMPONENT_NOT_IMPLEMENTED` | 组件在清单里已登记但还没实现 | 改用同一族里已实现的组件，或照 roadmap 把它做出来 |
| `COMPONENT_UNSUPPORTED` | 组件依赖微信正文不支持的能力（JS / 随机数 / 真 3D / 音视频自动播放） | 换成同族的可实现组件 |
| `COMPONENT_IMAGES` | 轮播类组件图片 < 2 张 | 少于 2 张没有可切换的内容 |
| `COMPONENT_IMAGE_NO_SRC` | 图片项没有 `src` | 渲染出来是空白块 |
| `COMPONENT_MISSING_PROP` | 组件缺必填字段：`reveal` 缺 `coverLines`/`bodyLines`；`card-flip` 既没有 `cards` 也没有 `frontLines`+`backLines`，或某张牌正面/背面不全 | 封面/展开层建不出来 |
| `IMG_LOCAL_SRC` | 图片 src 是本地相对路径 | **插件无法上传，注入后这张图会消失** |
| `NO_BLOCKS` | 产物里找不到 `<section data-block>` | 不是 render 的产物结构 |
| `BODY_EMPTY` | 待注入正文为空 | 导入后编辑器里什么都没有 |
| `ARTICLE_INVALID` | 传进来的不是可识别的渲染产物 | `checkArticle` 需要 render() 的返回值 |
| `SPEC_RENDER_FAILED` | 渲染抛错 | 按错误信息修 spec |
| `NO_SVG` | 正文里一个 `<svg>` 都没有 | 纯文字排版在公众号里没有交互能力 |
| `BANNED_ELEMENT` 等（来自 validate） | 渲染层 error | 详见 `WECHAT_LIMITS.md` |

### 警告项（warning）——能发，但建议改

| code | 判据 |
| --- | --- |
| `TITLE_TOO_LONG` | 标题超过 `titleMaxLength`（默认 64，**工程约定值**） |
| `BODY_TOO_LONG` | 正文可见文字超过 `bodyMaxLength`（默认 20000，**工程约定值**） |
| `PAGE_NOT_SELF_CONTAINED` | 产物页里有外链 `<script src>` / `<link>`，发布后样式会丢 |
| `MP_STYLE_TYPE_DUPLICATE` | `mp-style-type` 出现多次（应只有文末一份） |
| `VIEWBOX_WIDTH` | 顶层 svg 的 viewBox 宽与 width 属性不一致（来自 validate） |
| `IMG_ALL_NEED_UPLOAD` | 全部图片都要插件上传（正常，但值得知道） |
| `BODY_TEXT_EMPTY` | 正文一个可见字符都没有。**纯图册本身可以发布**（图形就是内容），但提醒：写在 SVG 里的文字微信不会排进正文，读者只能看到图形 |

### 组件必填项：登记表与渲染期的分工

`check.js` 的 `COMPONENT_REQUIREMENTS` 只登记「参数本身就让文章没法发布」的必填项，
其余细节交给组件自身的渲染期校验——同一份规则写两遍只会漂移。现行登记如下：

| 组件 | 登记内容 |
| --- | --- |
| `drag-carousel` / `swipe-gallery` / `auto-carousel` / `tap-slider` | `images` 至少 2 张（且每项有 `src`、不是本地路径） |
| `reveal` | `coverLines` + `bodyLines`（每行一句的字符串数组） |
| `card-flip` | `cards:[{frontLines,backLines}]`，或 `frontLines` + `backLines` |
| 其余 20 个组件 | 空 entry——只表示「这个类型已登记」 |

**为什么其余组件是空 entry**：它们的必填项（`items` / `layers` / `frames` / `bands` /
`coverLines` / `inner` … 为空或不合法）在渲染期由组件自己抛错，已被
`SPEC_RENDER_FAILED` 覆盖；给空 entry 只是为了不把已建成的组件误报成「未知组件类型」。

**props 名以现行 API 为准**：`reveal` 报的是 `coverLines`/`bodyLines`，`card-flip` 报的是
`cards` / `frontLines`+`backLines`。`coverText`/`coverHtml`、`frontText`/`frontHtml` 是
组件层仍兼容的老写法，发布门按现行名提示——照着提示改成行数组即可。

**登记表与注册表双向对齐**：`COMPONENT_REQUIREMENTS` 的 key 必须与 `render.js` 的
`REGISTRY` 完全一致（当前 **26 = 4 minImages + 1 htmlProps + 1 cardFlip + 20 空 entry**，
与上表各行相加一致）。漏登记会让已建成组件被误报「未知组件类型」；多登记会在组件被删掉后
继续放行。`tests/t_skill_check.js` 对两个方向都有断言。

### 全部 code 速查

`ARTICLE_INVALID` `BODY_EMPTY` `BODY_TEXT_EMPTY` `BODY_TOO_LONG` `COMPONENT_IMAGES`
`COMPONENT_IMAGE_NO_SRC` `COMPONENT_MISSING_PROP` `COMPONENT_NO_TYPE` `COMPONENT_NOT_IMPLEMENTED`
`COMPONENT_UNKNOWN` `COMPONENT_UNSUPPORTED`
`IMG_ALL_NEED_UPLOAD` `IMG_LOCAL_SRC` `MP_STYLE_TYPE_DUPLICATE` `NO_BLOCKS` `NO_SVG`
`PAGE_NOT_SELF_CONTAINED` `SPEC_EMPTY_BLOCKS` `SPEC_INVALID` `SPEC_NO_BLOCKS`
`SPEC_RENDER_FAILED` `TITLE_EMPTY` `TITLE_MISSING` `TITLE_MULTILINE` `TITLE_TOO_LONG`
`TITLE_WHITESPACE`

（外加 `validate` 的渲染层 code：`BANNED_ELEMENT` `BANNED_ATTR_IN_SVG` `URL_QUOTED`
`MAX_WIDTH` `NEG_MARGIN_LEFT` `POSITION_NO_FLEX` `PERCENT_WIDTH` `WH_INDEFINITE`
`VIEWBOX_WIDTH` `NO_MP_STYLE_TYPE` `TEXT_NO_TSPAN_LEAF` `STYLE_BUDGET` `MEDIA_QUERY`
`SMIL_ATTR_NOT_ALLOWED` 等，完整列表见 `WECHAT_LIMITS.md`。）

---

## 三、两个「长度阈值」的来源说明

`titleMaxLength = 64`、`bodyMaxLength = 20000` **不是微信的官方限制**。
调研资料（`立项调研资料：`）里没有这两项的出处，所以它们是**工程约定值**，
写在 `shared/wechat-limits.json` 的 `publishLimits` 里，代码注释里也标注了「需人工确认」。

发布前请按自己公众号的实际情况确认这两个数；要改就改 `publishLimits`，
`check.js` 与测试会跟着走。

---

## 四、图片来源判定

判定规则**必须和插件实际行为一致**（`plugin/content/content.js` 的 `classifyImages`）：

| src 形态 | 分类 | 插件会怎么做 |
| --- | --- | --- |
| `https://mmbiz.qpic.cn/...` | `mmbiz` | 微信自有域名，**跳过上传**直接用 |
| `data:image/...;base64,...` | `dataURL` | 上传到素材库 |
| `http(s)://...` | `needsUpload` | 下载后上传到素材库 |
| `//host/...` | `needsUpload` | 协议相对，补成 https 后同上 |
| 其它（`./a.png`、`file:`、`ftp:`） | `local` | **需用户在面板里手动选文件，否则缺图** |

`local` 判为阻断项：这类图一键导入后必然消失。

图片在两种载体里都会被检查：`<img src>` 与 `background-image:url(...)`
（`drag-carousel` 用后者）。两处都按上面那张表判定。

`demo/style-demo.spec.json` 的 50 张占位图全是 picsum 外链，所以它会稳定命中
`IMG_ALL_NEED_UPLOAD`（warning，**不阻断发布**）：导入时插件确实要下载上传这 50 张。
要让它归零就得把占位图换成 `mmbiz.qpic.cn` 地址——那会让 demo 页面上的图全部裂掉，
所以这条按现状接受，不为了凑「0 警告」改数据。

---

## 五、结构问题会遮蔽渲染层问题

`check` 分两层跑：

1. **结构层**——直接读 spec，不渲染。查标题、组件类型、组件必填项、**图片 src**。
2. **渲染层**——`render()` 之后查正文、`mp-style-type`、自包含性、渲染层合规。

结构层有阻断项时**跳过渲染**（结构错误优先，读者先修结构再回来）。
代价是渲染层的问题这轮看不到——所以**图片 src 的检查放在结构层**，
否则会出现「spec 少一张图（结构问题）→ 跳过渲染 → 本地图片这条被遮蔽 →
修完结构再回来才发现缺图」的两轮往返。

---

## 六、接入 CI

```bash
#!/usr/bin/env bash
set -e
S=skill/mp-wechat-layout
node $S/cli.js check "$1" --json > report.json
node $S/cli.js check "$1" --strict
case $? in
  0) echo "通过" ;;
  2) echo "有阻断项，发布被拦下" ; exit 1 ;;
  3) echo "只有警告" ; exit 0 ;;   # 警告不拦发布
  *) echo "检查器自身出错" ; exit 1 ;;
esac
```

---

## 七、相关文档

- 渲染层的 12 项检查与微信硬约束 → [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md)
- 组件参数契约 → [`COMPONENT_SPEC.md`](COMPONENT_SPEC.md)
- 白名单机器可读真相源 → `shared/wechat-limits.json`
