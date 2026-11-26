# PubKit 协议：Agent → 浏览器插件（native messaging + spool）

> 本文是 **Agent 侧（skill）与插件侧（Chrome 扩展）之间唯一协议通道**的事实源：
> spool 文件长什么样、宿主转发什么帧、怎么安装注册、`file://` 授权怎么开、
> 出错了用户该做什么。改任何一端之前先读本文，改完同步更新本文。
>
> 旧交接（`cli.js serve` 本地 http 服务 + 文章页自带「导入微信公众号」按钮 +
> `#mp-injector-payload`）已于 2026-11 移除；native messaging + spool 仍是 Agent
> 的主通道，**把稿件文件拖进 popup** 是它的兜底（同一条 SW 路由，见第八节）。
>
> 另有一个**不经过 Agent** 的入口：兼容预览页（例如 mpdesign 等排版工具生成的自包含
> HTML）在浏览器里打开时，扩展的 `plugin/page/bridge.js` 会自动挂一个浮动按钮 +
> **平台选择器**（微信 / 小红书 / X，默认微信），点击后按所选平台走 SW 既有的
> `mpImport`（公众号）或 `importDraftFile`（小红书 / X）路由（见第八·1 节）。
> 它不复用、也不恢复旧的 payload script 协议。
>
> PubKit 只做投递，不生成排版。Agent 侧公开入口是 `skill/pubkit/cli.js` 的
> `publish` / `status` / `doctor`；排版由外部可选上游（例如 mpdesign）负责。

## 一、架构

```
Agent 侧                              本机磁盘                       浏览器侧
────────────────────────────────    ─────────────────────────    ──────────────────────────
外部排版产物（例如 mpdesign）          ~/.pubkit/spool/             agent/native-host.mjs（Chrome 按需拉起）
  自包含 HTML 文章页                   <id>-<platform>.json          4 字节小端长度前缀 + UTF-8 JSON 帧
        │                                  assets/<id>/<n>.<ext>            │  {type:'draft', payload}
        ▼                                       │  fs.watch + 500ms 轮转      ▼
skill/pubkit（投递）                            │                    plugin/background/service-worker.js
  cli.js publish 产物.html --platform           │                    connectNative('com.pubkit.agent')
      │  产出 v2 稿件（图片只给路径/URL，传输层零 Base64）
      ▼
                                  平台判定（platform-adapters.js）
                                    规则计划 → 图片归一 → 按平台开页
                                    （storage 分槽 + targetTabId + badge）
                                        │  chrome.storage 槽
                                        ▼
                              发布页 content script
                                content/content.js（公众号）
                                content/content-xhs.js（小红书）
                                content/content-x.js（X）
                                侧边栏「稿件预览」卡 → 自动填入正文
                                        │
                                        ▼
                              用户自己在发布页点「发布」（插件只填不发布）
```

| 组件 | 文件 | 职责 |
| --- | --- | --- |
| Agent 侧公开入口 | `skill/pubkit/cli.js publish`（实现 `lib/publish.js`，复用 `lib/shared/push.js` 的资产流水线） | 把任意来源的自包含 HTML 按 wechat / xhs / x 组装 v2 稿件并按原子写约定落盘；`status` / `doctor` 是只读观测 |
| 共享投递实现 | `skill/pubkit/lib/shared/push.js` | v2 payload 组装、`<!--pv-body-->` 正文切分、dataURL 解码落盘；`publish` 与本仓库测试共用这一份 |
| spool 目录 | `~/.pubkit/spool/`（`PUBKIT_SPOOL_DIR` 可覆盖） | Agent 与宿主之间的交接介质，纯文件、无守护进程 |
| native messaging 宿主 | `agent/native-host.mjs`（Node） | 扫 spool、按 `payload.id` 转发 draft、收到 ack 删文件、响应 ping；扩展连上时把扩展 ID 写到 `~/.pubkit/extension-id`（见第四节）。**由 Chrome 在 `connectNative` 时按需拉起，端口断开即退出**——寿命绑定浏览器会话，不是常驻 daemon |
| 扩展 service worker | `plugin/background/service-worker.js` | 常持宿主端口（退避重连 + alarms 保活）、draft 路由（平台判定 → 规则计划/正文组装 → 图片归一 → 分槽开页/badge） |
| 平台适配层 | `plugin/background/platform-adapters.js` | **唯一平台契约**：平台表（URL/上限/正文模式/话题形态）+ 归一/组装/路由/产物槽四个纯函数。SW `importScripts` 加载，与 fill-rules 同作用域 |
| 发布页 content script | `plugin/content/content.js`（公众号）、`content/content-xhs.js`（小红书）、`content/content-x.js`（X），公共外壳 `content/platform-shell.js` | 渲染「稿件预览」卡并默认自动注入正文；payload 显式 `autoInject:false` 时才等用户点「一键填入」。**只填不发**：发布按钮一次都不点 |
| 注册脚本 | `agent/register.sh` | 给本机检测到的 Chromium 系浏览器写 `NativeMessagingHosts` manifest |

端口归 **service worker**，不归 content script：content script 没有
`nativeMessaging` 权限，也不该每个页面各连一个宿主。

**产物页自带平台标记**：兼容排版产物应在 `<head>` 里写
`<meta name="pubkit-platform" content="wechat|xhs|x">`（取自规格的 `platform`
字段，缺省 `wechat`）。**publish / bridge（预览页浮动按钮）都以它为缺省
平台来源**——优先级一律是「命令行旗标 > spec.platform > 这个 meta > wechat」。
理由很直接：产物页自己不声明平台时，一篇小红书稿长得跟公众号页一模一样，
下游只能猜，猜错的代价是整篇稿投错地方。

## 二、payload v2（spool 文件内容）

字段与实现逐字一致（`skill/pubkit/lib/shared/push.js` 的 `buildPushPayload` 产出，
`plugin/background/fill-rules.js` 的 `resolveFillPlan` 消费）。字段序即文档序：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `version` | number | 固定 `2`。宿主不校验它，但 popup 拖入时**只放行 `version === 2`** 的 JSON（其余按裸 HTML 包装） |
| `platform` | `'wechat'` \| `'xhs'` \| `'x'` | 目标平台。三值都已接入路由：`wechat` 走公众号编辑器（要 token），`xhs` / `x` 走各自的发布页（不要 token）。取值归一（`mp`→wechat、`xiaohongshu`/`rednote`/`小红书`→xhs、`twitter`/`tweet`/`x.com`→x）与平台表都在 `plugin/background/platform-adapters.js`；**未知平台**才明确拒绝（`unsupported_platform`，见第九节）。投递时的**缺省来源**是产物页 `<head>` 里的 `<meta name="pubkit-platform">`（第一节） |
| `targetBrowser` | string（可选） | 目标浏览器 slug：`chrome` / `arc` / `edge` / `brave` / `chromium` / `zigzag` / `ego`。只在 `push --browser <id>` 时出现；**未设置 = 任意浏览器**（向后兼容）。宿主与自己的 `PUBKIT_BROWSER` 比较，不等则跳过且不 ack |
| `id` | string | **非空字符串**。宿主按它登记「已转发未 ack」，ack 时据此找到文件删除。`push` 生成为本地时间 `YYYYMMDD-HHMMSS-<4 位 hex>` |
| `title` | string | 文章标题。`push` 不接受无标题稿件（取不到 `<h1>/<h2>` 直接报错退出码 2）；填入时规则引擎仍会按回退链重算并按平台截断 |
| `html` | string | 正文 HTML（可为空串——空则插件侧以 `empty` 拒绝）。`push` 取 `<!--pv-body-->` 标记内的正文 |
| `cover` | `{path}` \| `{url}` \| `null` | 封面。`push` 恒写 `null`，交给插件规则引擎推导 |
| `images` | `({path} \| {url})[]` | 图片清单。`{path}` = 本地绝对路径（插件经 `file://` 直取），`{url}` = http(s)（编辑器侧下载上传） |
| `tags` | string[] | 话题标签。`push` 恒写 `[]`，交给规则引擎从正文 `#token` 推导 |
| `controls` | `{ [控件id]: {kind, value} }`（**可选**） | 辅助控件信封（设计见 [`CONTROLS_ENVELOPE.md`](CONTROLS_ENVELOPE.md)）。顶层一个映射，**不加逐控件顶层字段**：「字段序即文档序」要求协议面稳定，而控件编目的增长速度是「陆续到陆续接」，逐控件字段会让「加一个控件」=「改一次字段序」。条目**只有 `kind` + `value`**：`kind` ∈ `toggle`/`select`/`datetime`/`text`/`number`/`menu`（Phase 2a 只允许 `toggle`/`select`/`datetime` 进 payload），`value` 的类型随 `kind`（`toggle`→布尔、`select`→**选项文案**而不是 `option.value`、`datetime`→带偏移的 ISO-8601）。**控件 id 是映射的键**，不在条目里。`safety` 与 `confirm` 不在协议里（见下方约定）。**不传时整个键不出现**；读者不理解它时忽略它 |
| `createdAt` | string | ISO-8601（`new Date().toISOString()`） |

```json
{
  "version": 2,
  "platform": "wechat",
  "targetBrowser": "zigzag",
  "id": "20261102-195224-1caf",
  "title": "文章标题",
  "html": "<section data-block=\"1\">…</section>",
  "cover": null,
  "images": [{ "path": "/abs/spool/assets/20261102-195224-1caf/1.png" }, { "url": "https://mmbiz.qpic.cn/a/640" }],
  "tags": [],
  "controls": {
    "schedule": { "kind": "datetime", "value": "2026-11-20T20:00:00+08:00" },
    "comment_scope": { "kind": "select", "value": "仅粉丝可评论" }
  },
  "createdAt": "2026-11-02T11:52:24.862Z"
}
```

约定：

- **三个平台都是「只填不发」**：插件把标题/正文/图片/话题送进发布页就停，发布永远由用户自己点。小红书与 X 对自动化敏感，任何「代点发布」都不做。
- **xhs / x 的登录态由内容脚本检测**：SW 不要求 token、也不猜登录态——打开发布页后页面自己会跳登录，由（G4 的）`content-xhs.js` / `content-x.js` 在挂载时判断并提示。微信是唯一的例外：编辑器 URL 必须带 token，拿不到就不开页（`no_token`）。
- **平台契约只有一份**：`plugin/background/platform-adapters.js`（平台表 + `normalizePlatform` / `composeText` / `routeForPlatform` / `slotForDraft`，纯函数，SW `importScripts` 加载）。上限（标题 64/20/0、正文 1000/280、图片 18/4）是平台规则，改任何一个都要有出处并同步本文。
- **超限不静默截断**：`composeText` 超限时原样返回全文 + `overLimit:true` + 字符计数，由预览卡提示用户手改。截断了用户以为全文发出去了、平台只收到前 N 字——这种「看起来成功」的失败最难发现。

- **传输层零 Base64**。`<img src>` 与 `background-image:url()` 里的 dataURL 一律
  由 `push` 解码落盘到 `<spool>/assets/<id>/<n>.<ext>`，html 中该处改写为绝对路径，
  `images` 只记 `{path}` / `{url}`。两种图片来源都要扫——组件的图有的走 `<img>`、
  有的走背景图，只扫一种会漏整批图。
- `{url}` 仅 http(s)；其余（绝对/相对路径）记 `{path}`。相对路径定位不到由插件侧
  记 `notes` 警告，不静默丢弃。
- `tags: []` / `cover: null` 是**故意的**：话题标签与封面的推导规则在插件侧
  （`fill-rules.js`），Agent 侧预填会让两套规则漂移。
- `targetBrowser` 是**可选**字段；不传时 JSON 里不出现这个键，旧的 v2 稿件与
  旧的宿主/插件完全兼容。
- **`controls` 是可选字段，键位在 `tags` 与 `createdAt` 之间。** 不传时 JSON 里不
  出现这个键（旧稿件逐字节兼容）；带了控件时期望序变成
  `version,platform,id,title,html,cover,images,tags,controls,createdAt`——
  `createdAt` 一直扮演收尾字段，可选扩展挂在它之前，收尾地位才保得住。
- **`controls` 的条目里没有 `safety`，也没有 `confirm`。** 安全级
  （`CONFIG`/`RISKY`/`UNKNOWN`）是插件侧 `PLATFORM_TABLE` 的属性、是**权威**的，
  payload 里再放一份只会制造「谁说话算数」的问题；`confirm` 是 RISKY 二次确认的
  **承重闸**，它必须是一道人能摸到的闸（预览卡上的显式勾选）——任何能把它写进
  payload 的通道都会让 UI 上那个确认框退化成装饰。协议层的门只能拦「无意」与
  「自动化」，拦不住「蓄意 + 人配合」，后者本来也不该由插件拦。
- **旧插件读到带 `controls` 的新稿件会静默忽略，这是本协议唯一无法关闭的兼容缺口。**
  旧插件的 `handleDraft` 只读 `platform`/`html`/`title`/`images`/`tags`，从来不碰
  `controls`，所以稿件照常路由、照常开页、照常填正文——只有控件配置不见了。**没有
  任何协议机制能让一个不认识 `controls` 的读者对它发声**（`targetBrowser` 2026-11-10
  引入时面对的是同一个问题，当时的裁决也是「旧宿主直接跳过、不 ack」，靠的是文档
  而不是机制）。兜它的只有两件不是机制的东西：`cli.js publish` 在 `controls` 非空时
  打一行「控件配置需要较新的 PubKit 扩展，旧版扩展会忽略它们」；以及用户本来就必须
  升级扩展才能用上控件——升级那一刻缺口就关了。**不选「旧插件遇到 `controls` 就整篇
  拒绝」**：那会让一篇标题正文图片都好好的稿件发不出去，只因为上面挂了一个它不认识
  的配置。拒绝比忽略更诚实，但代价不对等。
- **控件支持的权威在插件侧**：某个平台有哪些控件、危不危险、接没接，全在
  `plugin/background/platform-adapters.js` 的 `PLATFORM_TABLE.<id>.controls`
  （`id → {kind, safety, impl, warn?, evidence}`）；`skill/pubkit/lib/platforms.js`
  带一份**逐字一致**的只读镜像供 CLI 预检，跨文件由 `tests/t_pubkit_skill.js` 锁死。
  `impl:false` = 已编目、未接入——Phase 2a 结束时 `impl:true` 的控件数是 **0**。

### 2.6 CLI 侧：`--set` / `--confirm-risky` / `controls`

控件信封的**写入入口**是 `skill/pubkit/cli.js`，三条通道：

```bash
# 发现：这个平台能配什么（id / kind / safety / impl / warn / evidence）
node cli.js controls --platform xhs [--json]

# 设值（--set 可重复；同键两次后者赢；按第一个 = 切）
node cli.js publish out/article.html --platform xhs \
    --set comment_scope=仅粉丝可评论 \
    --set schedule=2026-11-20T20:00:00+08:00 --confirm-risky schedule

# spec 里也可以给，--set 覆盖同 id 的 value（合并，不是整体替换）
{ "platform": "xhs", "file": "out/article.html",
  "controls": { "schedule": { "kind": "datetime", "value": "2026-11-20T20:00:00+08:00" } } }
```

**为什么是通用 `--set` 而不是逐控件 flag**：控件编目的增长速度是「陆续到陆续接」，
每加一个逐控件 flag 要动 `VALUE_FLAGS` / `parseArgs` / `usage()` / `nextStepHint` /
`SKILL.md` / `agent-freedom.md` 六处；`--set` 是一条代码路径用到底。而且逐控件 flag
表达不了「这个平台不认这个控件」——`--schedule` 在 wechat 上要么静默无效，要么写一个
特例分支，而 `--set` 走统一的「平台不支持」路径。

CLI 做**预检**（设计 §6.3：硬错误在 CLI、软失败在内容脚本），四种硬错误都是退出码 1：

| 错误 | 消息要点 |
| --- | --- |
| 控件 id 不在该平台表里 | `控件 <id> 不在<平台>的支持清单里（当前支持：…）`，与插件侧 `unsupported` 态的 notes **逐字同头** |
| `<id>.confirm` 当键用 | 确认不是控件的值，是另一个动作，用 `--confirm-risky <id>` |
| `kind` 与值形状不符 | `toggle` 只认 `true`/`false`；`select` 要选项文案；`datetime` 要带偏移的 ISO-8601；`kind:'—'`/`menu` 不进 payload |
| RISKY 控件没确认 | 逐字列出控件 id、后果（表的 `warn`）和该加什么 flag |

**RISKY 三道门里 CLI 这道只是提前响**（设计 §4.2）：`--confirm-risky` **不写进
payload**，它全部的工作是「让 Agent 在发出这篇稿件之前，把后果读一遍」。承重墙是
预览卡上那块显式勾选——只要 payload 能表达「已确认」，Agent 就能替用户确认，
UI 上的确认框就退化成装饰。所以 `--confirm-risky` 过了也不代表确认完成，
publish 成功时仍会在 notes 里提醒一次。

**未知旗标一律拒绝（退出码 1）**，不再静默丢进位置参数。今天是 `--xxx` 不在
`VALUE_FLAGS` 且不含 `=` 就直接 `args._.push(a)`，于是
`publish out.html --schedual 20:00` 会照常投出去、用户以为定时设上了；
`publish --schedual 20:00 out.html` 报「读不到正文文件」。分辨规则只看 `--` 前缀：
位置参数（`out/article.html`，甚至 `a=b.html`）照旧进 `args._`。认识但对当前子命令
没有意义的旗标（`controls --spool-dir`）同样拒绝。

`status` 顺带回答「这篇稿**带上**没带控件」（读 spool JSON 的 `controls` 键）；
「**填上**没填上」要等回执带 `controls` 字段（设计 §6.4，宿主侧）。

## 三、spool 目录、文件命名与原子写约定

- **目录**：`PUBKIT_SPOOL_DIR` 优先，默认 `~/.pubkit/spool`。`push.js` 的
  `defaultSpoolDir()` 与 `native-host.mjs` 的 `SPOOL` 同序同值——两边必须一致，
  否则 Agent 写的稿件宿主看不见。
- **文件命名**：`<id>-<platform>.json`（如 `20261102-195224-1caf-wechat.json`）。
  宿主只扫 `*.json`，按文件内的 `payload.id`（不是文件名）登记与删除。
- **资产目录**：`<spool>/assets/<id>/<n>.<ext>`（`n` 从 1 起，`ext` 从 mime 取）。

### 原子写约定（写 spool 的一方必须遵守）

宿主每 500ms 轮转扫一遍 spool，并在目录上挂 `fs.watch`——**任何时刻读到某个
`.json` 都可能立刻 parse 并转发**。所以写入方必须：

1. 先写**同目录**的临时文件（如 `<id>-<platform>.json.tmp`）；
2. 再 `rename()` 成最终名 `<id>-<platform>.json`。

`rename` 在同一文件系统内是单一原子动作：宿主要么看不到这个文件，要么看到完整的
新文件，永远不会读到写了一半的 JSON。

> **现状（2026-11-13）**：`skill/pubkit/cli.js publish`（经 `lib/shared/push.js`）
> 已按上面的约定落盘——`writeFiles()` 先写资产（`assets/<id>/<n>.<ext>`），再把
> spool JSON 写进**同目录**的 `<id>-<platform>.json.tmp` 并 `rename()` 成最终名。
> 宿主对半包文件仍有容忍（`JSON.parse` 失败即忽略，下一轮轮转再试，不崩也不删），
> 但**任何新的写入方（第三方 Agent / 脚本）都必须按上面的约定做 rename**。

### 多浏览器定向（targetBrowser，2026-11-10）

浏览器 id 用稳定 slug：`chrome` / `arc` / `edge` / `brave` / `chromium` / `zigzag` / `ego`。

```bash
node skill/pubkit/cli.js doctor
node skill/pubkit/cli.js publish out/article.html --browser zigzag
```

- `doctor` 列出本机已装浏览器、宿主 manifest、PubKit 扩展（Zigzag 读
  `~/Library/Application Support/Zigzag/Extensions/*/state.json` 的 `unpackedPath`；
  Chromium 系读 Preferences / Extensions，尽力检测）。
- `publish --browser <id>` 在 spool JSON 里写 `targetBrowser`。不传 = 任意浏览器
  （旧行为，向后兼容）。
- `register.sh` 给每个检测到的浏览器生成独立启动脚本
  `本机宿主目录/pubkit-host-<id>.sh`，脚本里烤 `PUBKIT_BROWSER=<id>`；manifest 的
  `path` 指向对应脚本。`--extension-id` 可重复传，默认合并现有 manifest 的
  `allowed_origins`，避免重写后 Arc/Zigzag 掉线。
- 宿主收到稿件时：`targetBrowser` 有值且 ≠ 自己 → **跳过且不 ack**，spool 文件
  留给正确宿主；相等或未设置 → 照常转发。同一文件只打一次跳过日志。
- **共享 manifest 的兼容**：Zigzag 没有自己的 `NativeMessagingHosts` 目录，只读
  Chrome / Brave / Chromium / Edge 的共享目录；Arc 也读 Chrome 的。两份 manifest
  无法区分「这次是哪个浏览器拉起的宿主」。因此 `native-host.mjs` 还会按父进程链
  识别浏览器；父进程是 Zigzag/Arc 时，覆盖脚本里烘焙的 `PUBKIT_BROWSER`。
  独立 manifest 的浏览器不受影响。
- popup 拖拽是**手动兜底**：把 `targetBrowser: zigzag` 的 JSON 拖进 Arc 的 popup
  仍会送入 Arc，这是用户显式操作，不经过宿主过滤。

> 真实事故（2026-11-10 09:19:53）：Arc 与 Zigzag 都注册了宿主，一份 13 张远程图
> 的稿件没有 `targetBrowser`；两个宿主同时扫到同一个 spool 文件，Arc 先消费并
> 打开了编辑器页。目标浏览器定向 + 每浏览器脚本 + 父进程识别就是为这类「抢稿」加的。

## 四、宿主消息表（四帧）

帧格式是 Chrome native messaging 标准：**4 字节小端长度前缀（小端 uint32）+ UTF-8 JSON**。
宿主的 stdout 只走帧，日志一律 stderr。

| 方向 | 帧 | 语义 |
| --- | --- | --- |
| 宿主 → 扩展 | `{type:'draft', payload}` | 转发一份 spool 稿件，`payload` 为第二节的 v2 全文 |
| 宿主 → 扩展 | `{type:'pong', version}` | 响应 `ping`；`version` 是宿主的 `VERSION` 常量（当前 `0.3.1`） |
| 扩展 → 宿主 | `{type:'ack', id}` | SW **完成路由即 ack**（送达标签页或入 storage 队列）；宿主据此删除对应 spool 文件 |
| 扩展 → 宿主 | `{type:'result', id, ok, detail}` | **正文注入结果**（2026-11-08 新增）：内容脚本注入完回报，宿主写进 `~/.pubkit/receipts/<id>.json` |
| 扩展 → 宿主 | `{type:'ping', extensionId?, build?}` | 连接状态探测 + 扩展身份：SW 每次 `connectNative` 成功后发一帧，`extensionId` = `chrome.runtime.id`，`build` = `SW_BUILD`。宿主据此写 ID 发现文件（见下）；没有 `extensionId` 的老扩展只触发 pong |

> **扩展 ID 发现（2026-11-15）**：宿主把 `extensionId` 覆盖写到
> `~/.pubkit/extension-id`（明文，最近一次）、`~/.pubkit/extension-ids/<browser>.json`
> （按浏览器 slug 分文件）与 `~/.pubkit/extension-ids/last-extension-id.json`。
> 三个文件都是覆盖写，不缓存旧 ID——扩展重载 / 换 profile 后下一次连接即刷新。
> 老扩展不发 `extensionId` 时宿主不写，照常回 pong。宿主还会解析 Chrome 传给它的
> 启动参数 `chrome-extension://<id>/`（macOS/Linux 的 wrapper 现在转发 `"$@"`，
> Windows 的 `.cmd` 用 `%*`），所以老扩展也能被发现。写失败只记 stderr，不影响
> 稿件转发；`PUBKIT_EXTENSION_ID_FILE` 可覆盖明文文件路径（测试隔离用）。

> **targetBrowser 过滤（2026-11-10）**：宿主启动时读 `PUBKIT_BROWSER`（或
> `--browser=<id>`），父进程是已知浏览器时以父进程为准；`draft.payload.targetBrowser`
> 有值且不等于自己 → 不转发、不登记 pending、不 ack，spool 文件留给正确宿主。
>
> **现状注记（2026-11-15）**：SW 在每次 `connectNative` 成功后**主动发一帧**
> `{type:'ping', extensionId, build}`（扩展身份），宿主回 `pong`；宿主仍从不主动
> 发 ping。popup 的「宿主连接状态」不走 ping/pong，而是走端口生命周期 +
> `{type:'hostStatus'}` 消息（SW 回 `{connected, build}`）。

补充约定（都与实现一致，改前先看）：

- **启动扫描**：宿主起来先把 spool 里所有未消费的 `*.json` 全部转发——浏览器没开时
  Agent 先投放的稿件不会丢。
- **ack 语义 = 至少一次**：路由失败（`no_token` 等）**不回 ack**，spool 文件留在盘上，
  宿主重启（= 浏览器重启）后补发。
- ⚠️ **ack ≠ 正文已注入**（2026-11-08 定位）：扩展在**开页 + 写产物槽成功**时就回 ack，
  跟「正文有没有真的进编辑器」无关。「spool 文件被删了」只能说明「已受理并开页」，
  不能当「文章已经进去了」的判据。正文那一段的结果由扩展另发
  `{type:'result', id, ok, detail}`，宿主写成回执 `~/.pubkit/receipts/<id>.json`
  （另存 `~/.pubkit/receipts/last-receipt.json`），`state` 取值 `acked` / `injected` / `inject_failed`。
  **判断 push 成没成看这份回执，不要看 spool 文件在不在。**
- ack 未知 id 忽略，不删错文件；坏 JSON 文件忽略不崩。
- 端口断开（退出浏览器）→ 宿主安全退出，写侧未落盘的帧等写完再退。

## 五、扩展侧路由（draft 到了之后发生什么）

`service-worker.js` 的 `onHostMessage` 收到 draft → `handleDraft(payload)`：

1. **平台判定**：`routeForPlatform(payload.platform)`（`platform-adapters.js`，唯一平台契约）。
   未知平台 → 明确拒绝（`unsupported_platform`），不开页、不建槽，但写失败台账 +
   badge `!`（用户可见，不静默）。`wechat` 的 `no_token` **不在这一步终判**——token 只能
   从已开的 mp 标签页现取，那一步仍在 `handleImport` 里（微信链路逐字保持）。
2. `html` 为空 → `empty` 拒绝。
3. **去重**：稿件 id 查台账 `mp_injector_seen`——已 `injected`（或 `routed` 且那页还活着）
   的稿件直接回 `duplicate`，**不再开新页**。没有这一步，同一篇稿被重投就会一次开一页，
   用户看到的就是「打开很多公众号页面，但内容没进去」。
4. **微信链路**（`platform === 'wechat'`）：`resolveFillPlan(payload)`（`fill-rules.js`，
   纯函数）算出填充计划 → `normalizeDraftImages(plan)` 做图片归一 → 复用
   `handleImport(..., {autoInject:true, draft:true, plan, draftId})`：**总是新开一个编辑器
   标签页**（URL 带从已开 mp 页面提取的 token；拿不到 token 就不开页），产物按
   `targetTabId` 分槽写 storage。
   写槽**之前**先清过期/已死的槽（防 `chrome.storage.local` 10MB 配额被草稿槽撑爆）；
   写槽失败时把刚开的页**关掉**，不留空白公众号页。
5. **小红书 / X 链路**（`xhs` / `x`）：`composeText()` 按平台表组装标题与正文
   （xhs：标题 20 字 + 纯文本正文 1000 字；x：无标题字段、纯文本 280 字，显式标题折进
   正文首行）→ 开适配层给的发布页（`creator.xiaohongshu.com/publish/publish?target=image` /
   `x.com/compose/post`，不要 token）→ 同一个分槽队列写 storage，槽里带 `platform`
   字段（内容脚本靠它识别）。超限时**不截断**，转成 notes 让预览卡提示用户手改。
6. 新页的内容脚本渲染「稿件预览」卡（封面缩略 / 标题 / 标签 / 图片计数 /
   notes）并**自动注入正文**（`autoInject:true`；载荷写 `autoInject:false` 时退回
   「用户点一键填入」）。注入完回报 `{type:'result'}`：成功 → 台账记 `injected`、
   回执 `state=injected`、槽被消费、badge 清零；失败 → 台账记 `failed`、
   失败台账 + badge `!`、槽保留可重试。

保活与重连（MV3 的 SW 会被空闲回收）：启动时连 → `onDisconnect` 退避重连
（1s→2s→4s→…→30s 封顶，不叠多个定时器）→ `chrome.alarms` 半分钟周期保活；
宿主未注册时 SW 顶层启动不崩，扩展其余功能（popup 快速注入等）与宿主在不在无关。

## 六、安装（三步）

1. **加载已解压扩展**：`chrome://extensions/` → 右上角开**开发者模式** →
   **加载已解压的扩展程序** → 选本仓库的 `plugin/` 目录。
2. **拿扩展 ID**：popup 的「复制接入代码」会带 ID；或 `chrome://extensions` 卡片上的
   `ID: xxxxxxxx…`（32 位小写字母）。注册宿主后，宿主也会把 ID 写到
   `~/.pubkit/extension-id`（见第四节「扩展 ID 发现」）。
3. **注册宿主**：

   ```bash
   bash agent/register.sh --extension-id <Arc ID> --extension-id <Zigzag ID>
   ```

   `register.sh` 检测 Chrome / Arc / Edge / Brave / Chromium / Zigzag，给每个命中
   的浏览器生成 `本机宿主目录/pubkit-host-<id>.sh`（烤着 `node` 绝对路径与
   `PUBKIT_BROWSER=<id>`），并写该浏览器的 `com.pubkit.agent.json`，`path` 指向
   对应脚本。默认合并现有 manifest 的 `allowed_origins`，不会把旧扩展踢掉。
   想先看会写什么，加 `--dry-run`。

**换机器 / 换 Node 版本 / 挪动仓库后要重跑一次**——manifest 的 `path` 指向
`本机宿主目录/<id>.sh`，重跑即刷新。注册后**重启浏览器**生效。

更多细节（卸载、各浏览器目录位置）见 [`agent/README.md`](../agent/README.md)。

### 六·1、Windows 的注册差异（注册表 + .cmd shim）

**协议帧一个字节都没变**——变的只是「浏览器怎么找到宿主、怎么把它拉起来」。

| | macOS / Linux | Windows |
| --- | --- | --- |
| manifest 放哪 | 用户数据目录的 `NativeMessagingHosts/com.pubkit.agent.json` | **注册表**：`HKCU\Software\<厂商>\<产品>\NativeMessagingHosts\com.pubkit.agent`（默认值 = manifest 的绝对路径） |
| 宿主形态 | `本机宿主目录/pubkit-host-<slug>.sh`（可执行脚本） | `本机宿主目录/pubkit-host-<slug>.cmd`（`@echo off` + `node` 原生绝对路径 + `PUBKIT_BROWSER=<slug>`，CRLF） |
| 探测依据 | `~/Library/Application Support/<浏览器>` | `%LOCALAPPDATA%\<浏览器>\User Data` |

实测（2026-11-13，Chrome for Testing 153 + 稳定版 Chrome 157）：

- Chrome for Testing **优先读** `HKCU\Software\Chromium\NativeMessagingHosts`，
  该键不存在时**回落** `HKCU\Software\Google\Chrome\NativeMessagingHosts`；
- 稳定版 Chrome 读 `HKCU\Software\Google\Chrome\NativeMessagingHosts`；
- `Google\Chrome for Testing` 那个根**没有浏览器读**；
- Edge → `HKCU\Software\Microsoft\Edge\NativeMessagingHosts`；
  Brave → `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts`。

因为 Chrome for Testing 就是 Chrome（只是装了独立扩展），`targetBrowser`
只认 chrome/edge/brave/chromium/arc/zigzag/ego，所以两者**共用 slug `chrome`**：
同一份 manifest、同一份 `.cmd`，写进几个根都不会互相打架。
（`ego` 是例外：它有自己的注册表根 `HKCU\Software\Citro Labs\ego lite`，
独立 slug `ego`，不跟 Chrome 共用。）

Windows 上宿主**不做父进程识别**（没有 `ps`）：浏览器是谁由 `.cmd` 里烤的
`PUBKIT_BROWSER=<slug>` 决定。

## 七、file:// 授权与未授权时的降级

稿件里的本地图片（封面、正文图）是**绝对路径**，由扩展直接 `fetch('file:///…')`。
浏览器默认禁止扩展读 `file://` 网址，所以要授权一次：

1. `chrome://extensions/` → 找到本扩展 → 打开**允许访问 file 网址**。

未授权时的降级行为（不静默、不丢正文）：

- 本地图 `file://` 直取失败 → 该 `<img>` 从正文移除，预览卡 `notes` 记：
  「图片获取失败: file:///…（检查 chrome://extensions 的「允许访问 file 网址」或改用拖拽）」；
- 封面缩略加载失败 → 预览卡里那张缩略图自动隐藏（不因此让整张卡崩掉）；
- 远程图（`{url}`）不受影响，照旧走「下载 → 上传素材库」。

同一个开关也决定 **`file://` 预览页上的自动按钮**能否出现：`page/bridge.js` 是
content script，浏览器默认不把它注入 `file://` 页面；未授权时预览页右下角没有
「导入到公众号编辑器」。用 `http://127.0.0.1:…` 本地静态服务打开预览页不受此限制。

## 八、拖拽兜底（popup）

宿主没注册、非 Chromium 浏览器、或就想手动送一篇时：点扩展图标 → popup 的
**「稿件文件」**区，把 `.json` / `.html` 拖进去，或点「或点击选择文件」。

- 拖入的 **v2 JSON**（`version === 2`）原样转发，一个字段不改（稿件自带哪个平台
  就投哪个平台）；
- 拖入的**裸 HTML / 坏 JSON / 非 v2 JSON** 包装成
  `{version:2, platform:<当前选中的平台>, html:<文本>, title:''}` 再送（规则引擎只认
  v2）。**平台取 popup 最上面选中的那个**——裸 HTML 没有平台信息，用户在那个选择器上
  点的就是意图；默认微信（旧行为，向后兼容）；
- 走的是**同一条 SW 路由**（`importDraftFile` → `handleDraft`），与 native draft
  完全一致：按平台打开发布页 → 预览卡 → 自动填入正文（显式 `autoInject:false`
  时才停在预览、等用户点「一键填入」）；
- 拖到拖放区之外会被拦掉（否则浏览器把文件导航进 popup，整个面板变成文件查看器）。

## 八·1、网页自动按钮入口（无需 Agent）

Agent 没装 / 宿主没注册 / 就想直接双击产物页预览时，兼容预览页自己也能把正文
送进目标平台的发布页。入口是扩展的 content script `plugin/page/bridge.js`（manifest
里匹配 `https://*/*`、`http://*/*`、`file:///*`，`run_at: document_idle`，
`all_frames: false`）。

### 检测（保守）

**只认兼容排版产物必须满足的稳定骨架**（例如 mpdesign 的 `renderPage` 输出）：

```
<main class="pv-preview" id="pv-preview">
  <div class="pv-zoom" id="pv-zoom">
    <div class="pv-zoom-inner" id="pv-zoom-inner">
      <!--pv-body--> …正文… <!--/pv-body-->
```

`#pv-preview` 与 `#pv-zoom-inner` **同时存在**才挂 UI。不按 URL 判断，也不看
页面标题；普通网页、后台主页、草稿箱、素材库、**mp.weixin.qq.com 的编辑器页**
都没有这对组合，因此一个像素的 UI 都不会注入。检测只发生在 `document_idle`
（必要时补一次 `DOMContentLoaded`），不做持续 DOM 观察。

### 提取

- **正文**：取 `#pv-zoom-inner` 的 `innerHTML`，剥掉两侧的
  `<!--pv-body-->` / `<!--/pv-body-->` 标记（与 `lib/push.js` 的
  `PV_BODY_START` / `PV_BODY_END` 逐字一致），再 `trim()`。
  剥完为空 → 显示错误、**不发送**。
- **标题**：`.pv-header h1` 的 `textContent`（trim）；没有就取 `document.title`
  去掉**声明平台**对应的那一个后缀（三个平台各一个：`" · 公众号排版预览"` /
  `" · 小红书排版预览"` / `" · X 排版预览"`，与渲染层 `PLATFORM_TITLE_SUFFIX`
  逐字一致；没有 meta 声明的旧产物页就是公众号那一个）。

### 平台从哪来

平台选择器的**初始选中**来自产物页自己的声明：`<head>` 里那个
`<meta name="pubkit-platform">`（见第一节）。读到的值过平台表校验，合法才采用，
不合法保持微信——**这里故意与别处的「报错不降级」不一样**：预览页上抛错等于
整页不可用（一个按钮都挂不上），而徽章与标题后缀仍然是人在看，最坏结果是用户
自己改选平台，代价小一个量级。承重的那道校验在 push / publish 的
`normalizePlatform` / `resolvePlatform` 里，那里报错才是「不投错稿」。
**预选不是强切**：用户随时能点别的平台，发布永远是用户自己点。
`document.title` 回退时剥的也是**声明平台**对应的那一个后缀（三个平台各一个：
`" · 公众号排版预览"` / `" · 小红书排版预览"` / `" · X 排版预览"`，与渲染层
`PLATFORM_TITLE_SUFFIX` 逐字一致），剥错后缀等于把预览文案填进标题框。

### 消息契约

**平台选择器**：主按钮之外还有一排三个真按钮（微信 / 小红书 / X，`aria-pressed`
表选中态，初始选中产物页 `<meta name="pubkit-platform">` 声明的那个，没有声明才
落到微信）。主按钮文案与 `aria-label` 随平台变（「导入到公众号编辑器」/
「导入到小红书发布页」/「导入到 X 发布页」），点主按钮时按**当前选中**的平台发消息。
主按钮在 DOM 里排第一（`shadowRoot.querySelector('button')` 取到的必须是它——
单测与 E2E 都这么取），选择器在它后面、用 `order:-1` 在视觉上排到上面。

```js
// 公众号（默认）：走 handleImport，payload 带 saveDraft
chrome.runtime.sendMessage({
  type: 'mpImport',
  payload: { html, title, platform: 'wechat', saveDraft: true }
}, callback)

// 小红书 / X：走 handleDraft（按平台路由），v2 稿件，**不带 saveDraft**
chrome.runtime.sendMessage({
  type: 'importDraftFile',
  payload: {
    version: 2,
    platform: 'xhs',            // 或 'x'
    html: html, title: title,
    cover: null, images: [], tags: []
  }
}, callback)
```

- 复用 SW 既有的 `handleImport` / `handleDraft`：公众号**总是新开**一个带 token
  的编辑器标签页（token 从已打开的任意 mp 页面取；拿不到不开页），小红书 / X
  开适配层给的发布页（不要 token）；都按 `targetTabId` 分槽投递，新页 content
  script 自动注入正文。这里**没有第二条开页/注入路径**。
- 小红书 / X **只填不发**：这两条链路不碰任何发布按钮，也不存草稿（不带
  `saveDraft`）。公众号的 `saveDraft: true` **会**被 SW 落进产物槽（`normalizeImportOpts` 归一，见
  「消息契约 · 扩展内部」）：正文注入成功后，content script 会替用户点一下
  编辑器底部的「保存为草稿」。它是**尽力而为**——找不到按钮 / 点不动 /
  等待超时，只回报一句「正文已填入，自动存草稿未完成」，**不会**把注入判失败
  （注入结果与存草稿结果是两个独立结论，各走各的回报通道）。
- 响应处理：`ok && (reason === 'queued' || 'injected')` → 成功状态（文案点名平台）；
  `duplicate` → 按成功处理并显示服务端 detail；`no_token` → 提示先登录公众号后台；
  `unsupported_platform` → **用服务端返回的 detail**（哪个平台没接入这件事只有
  插件侧知道，写死一份文案只会说错）；其它 → 显示 `detail` 或通用失败文案。
- `chrome.runtime.lastError`（扩展被重载/更新）与 `sendMessage` 同步抛错都按
  「请刷新本页后再试」处理。
- 发送期间按钮 `disabled`，响应后恢复；**不自动关闭、不导航**当前页面。

### UI 与可访问性

- 宿主 id `pubkit-page-bridge-host`，`data-pubkit-bound="true"`，重复执行只挂一个。
- Shadow DOM 隔离页面样式；宿主 `all: initial`，固定右下角 24px，最高 z-index。
- weui 视觉：品牌绿 `#07C160`、白字、8px 圆角、14px 字号、10px×16px 内边距，
  带 hover / active / focus-visible / disabled 状态。
- 真 `<button type="button">` + `aria-label`（键盘 Enter / Space 原生可激活）；
  按钮下方是 `role="status"` / `aria-live="polite"` 的状态行。
- **平台选择器**：`.pk-picker`（`role="group"` + `aria-label="目标平台"`）里三个
  `.pk-platform` 按钮（微信 / 小红书 / X），`aria-pressed` 表选中态（默认微信，
  选中那个填品牌绿）。选择器在 DOM 里排在主按钮**之后**、用 `order:-1` 在视觉上
  排到它上面——`shadowRoot.querySelector('button')` 必须取到主按钮（单测与
  E2E 都这么取），所以不能为了视觉顺序改 DOM 顺序。

### 安全边界

- 只在**预览结构**上出现；其它页面（包括公众号编辑器）没有入口。
- 必须由用户**点击**才发送，页面脚本无法直接触发导入。
- 发送目标是用户自己已登录的平台后台；插件只把内容填进发布页，**不发布、不保存**
  （公众号那一篇除外：`saveDraft:true` 只让它在正文填好后点一次「保存为草稿」，
  「发表 / 群发」按钮的黑名单见「自动存草稿」一节）。
- 恶意页面理论上可以伪造同样的 `#pv-preview` / `#pv-zoom-inner` 结构诱导点击，
  但正文只会进入用户自己的公众号编辑器，且用户始终看到按钮与状态反馈。
- `file://` 预览页需要用户在 `chrome://extensions` 打开「允许访问 file 网址」，
  否则 content script 不会运行（按钮不出现）。

### 自动存草稿（saveDraft）

网页按钮发的 `saveDraft:true` 会被 SW 落进产物槽（`normalizeImportOpts` → `handleImport` → 与 `html` / `title` / `autoInject` / `draft` / `plan` 并列）。content script 在**正文注入成功之后**据此替用户点一下编辑器底部的「保存为草稿」。

**按钮定位（逐层降级）**：

1. 底部操作区容器内：`.page_action` / `.appmsg_edit_action` / `#js_action_box` / `.edui_editor_bottom` / `.tool_area` / `.appmsg-edit-action`；
2. 全文可见的、文案**精确等于**「保存为草稿 / 存草稿 / 保存」的 `button` / `a` / `[role=button]`；
3. 都找不到 → 不点，回报「未完成」。

**排除规则（比白名单更重要）**：文案里含「发表 / 群发 / 预览 / 发布 / 上线 / 提交 / 发送」任一个的一律不点——真实后台里「保存并群发」「预览并发表」与「保存为草稿」并排着，点错就是一次**不可撤销的群发**。另外跳过 `display:none` 的副本与 `disabled` 的按钮。

**幂等**：一个产物槽只点一次。记忆按**槽键**而不是内容指纹——用户故意把同一篇导入两次是两次独立请求，应该各点一次；SPA 重渲染 / 重复消息 / 恢复路径重放才算同一次。

**只在编辑器页点**：content script 匹配整个 `mp.weixin.qq.com`，主页 / 草稿箱 / 素材库也会加载它，那些页面没有底部操作条。

**失败降级**：找不到按钮 / 点击抛错 / 等待超时（等按钮出现 8s、点完观察 1.5s，都不无限等）→ 只回报「正文已填入，自动存草稿未完成」（面板 toast + `chrome.storage.local` 的 `mp_injector_save_draft`），**不**改注入结论、**不**置 badge `!`、**不**写注入失败台账。注入成功与存草稿成功是两个独立结论。

**为什么不能承诺「已保存」**：微信点完「保存为草稿」不弹 toast、不跳转、按钮也不一定置灰，没有可靠的完成信号。回执里会附上观察到的页面变化（按钮置灰 / 出现「已保存」字样），但只作线索，不作判据。

### 失败模式

| 现象 | 原因 / 处理 |
| --- | --- |
| 预览页没有按钮 | 确认打开的是兼容预览页产物（两个 id 都在）；`file://` 页面检查「允许访问 file 网址」；改过插件后要在扩展管理页**重新加载**并刷新页面。 |
| 点按钮提示「请先登录公众号后台」 | 同一个浏览器里打开一次 `mp.weixin.qq.com`（地址栏出现 `token=`），再回来点导入。 |
| 提示「扩展已更新或重新加载，请刷新本页」 | 插件被重载后旧页面失去消息端口，刷新预览页即可。 |
| 提示「预览正文为空」 | `#pv-zoom-inner` 里剥掉标记后没有内容；重新渲染产物。 |
| 按钮一直不可点 | 上一次消息未返回（SW 异常）；刷新页面重试。 |
| 正文进去了、但没有存成草稿（toast「正文已填入，自动存草稿未完成」） | 编辑器底部没找到「保存为草稿」按钮（后台改版会让容器类名失效，已退回全文精确文案匹配）。正文**已经在编辑器里**，手动点一次「保存为草稿」即可，不需要重新导入。 |

实现与回归：`tests/t_bridge_page.js`（75 断言，含标记字面量与 `push.js` 的逐字比对）、
`tests/t_bridge_platform.js`（57 断言：三平台选择器 / 路由 / 回执 / DOM 顺序）、
`tests/t_save_draft.js`（46 断言：按钮文案白/黑名单、分层查找、按槽去重）、
`tests/t_pubkit_skill.js`（686 断言：平台镜像与插件契约逐条对齐（含控件表逐字锁）、
v2 稿件组装、控件信封的键位与「空则不出现」、原子写、CLI 退出码与
`--set` / `--confirm-risky` / `controls` 的预检、`SKILL.md` 控件数由表供数）、
`tests/t_pubkit_push.js`（122 断言：共享 push 实现的 v2 字段、资产落盘与 CLI 退出码）、
`tests/e2e/verify21.js`（30 断言，真 Chrome + 真扩展全链路，公众号默认路径）、
`tests/e2e/verify24.js`（42 断言，真 Chrome + 三个域名全指本地假服务器，
覆盖 bridge / popup 的平台选择路径，已纳入 `run-e2e.js` 的 `suites.json`）。

## 九、故障自解释表

每条都与 popup / 侧边栏的**实际文案**一致（复制粘贴即可对用户说）。

| 现象 | 用户可操作的提示 |
| --- | --- |
| **宿主未注册**（popup「稿件文件」区显示「未连接（未注册宿主）」） | 按第六节三步安装：`bash agent/register.sh --extension-id <扩展 ID>`，然后重启浏览器；没连上之前先用第八节的拖拽兜底送稿。 |
| **无 token / 未登录公众号后台**（popup 回执「⚠️ 请先登录公众号后台：在同一个浏览器里打开一次 mp.weixin.qq.com，再拖入稿件。」） | 插件不会开出空编辑器页。在同一个浏览器里打开一次 mp.weixin.qq.com（后台主页即可）再 push / 拖入。 |
| **平台未接入**（badge `!` + popup 失败台账「上篇稿件未能送入：尚未接入的平台：douyin（当前支持 wechat / xhs / x）（unsupported_platform）」） | 传进来的 `platform` 不是这三个值之一。改 Agent 侧的 `push --platform`（或 spool JSON 里的 `platform`）为 `wechat` / `xhs` / `x`；未知平台的稿件会留在宿主 spool 里（未 ack），改正后自动补发。 |
| **图片获取失败**（预览卡 notes「图片获取失败: file:///…（检查 chrome://extensions 的「允许访问 file 网址」或改用拖拽）」） | 去 `chrome://extensions` 打开「允许访问 file 网址」，或在面板里手动上传这张本地图；该图已从正文移除，不会留一个破图。 |
| **空稿件**（popup 回执「文件里没有可注入的内容」，reason `empty`） | 稿件没有正文内容：确认 Agent 产物里有正文（`push` 取 `<!--pv-body-->` 标记内的 HTML），或拖入的文件不是空文件。 |
| **稿件一直留在 spool（没有浏览器打开编辑器）** | 先跑 `node skill/pubkit/cli.js doctor`：确认目标浏览器已装、宿主已注册；若 `targetBrowser` 指向的浏览器没开/没注册，稿件会一直等。用 `publish --browser <id>` 指定一个已注册的浏览器，或重跑 `register.sh`。 |
| **坏 JSON 拖入** | popup 会把坏 JSON / 非 v2 JSON 当**裸 HTML** 包装后送入（能进去，但标题/封面/标签全走默认推导）。要按 v2 字段送入，请拖 `skill/pubkit/cli.js publish` 产出的 spool JSON。宿主侧读到坏 JSON 文件则忽略不崩，下一轮轮转再试。 |
| **预览页没有浮动按钮 / 平台选择器** | 确认页面是兼容预览产物（`#pv-preview` + `#pv-zoom-inner` 同时存在）；`file://` 页面去 `chrome://extensions` 打开「允许访问 file 网址」；改过插件后在扩展管理页重新加载并刷新页面。普通网页本来就没有这个按钮。 |
| **小红书 / X 的发布页开了但内容是空的** | 发布页没登录（页面自己跳了登录页），内容脚本不填。在同一个浏览器里登录该平台再投一次；插件不猜登录态、也不拦在开页之前。 |
| **正文超平台上限**（预览卡 notes「正文超出小红书上限：当前 N 字 / 上限 1000 字」） | 超限**不静默截断**——原样填入 + 明确提示。手动精简，或拆成多条笔记。 |

> 另有**相对路径图片**（`./a.png` 这类定位不到的）：SW 不静默丢弃，正文里原样保留
> 并在预览卡 notes 记「相对路径图片无法定位: ./a.png」——需要用户在面板里手动上传。

## 十、规则引擎（填充计划）指针

填充决策全部是本地纯函数，集中在 `plugin/background/fill-rules.js`
（SW `importScripts` 加载；因为 SW 里没有 DOM，HTML 解析全用正则）：

- **标题**：`payload.title` → HTML 首个 `<h1>/<h2>` → 正文首句；按平台截断（小红书 20 字 / 公众号 64 字）
- **封面**：`payload.cover` → HTML 首图 → `payload.images[0]` → `null`（记「封面缺失」）
- **标签**：`payload.tags` → 正文 `#token`（出现序去重）
- **图片**：`payload.images` → HTML 全部 `<img src>`
- **正文**：wechat 原样给 html（照旧走 CSS 内联 + SVG 净化 + 图片上传）；xhs 剥纯文本（1000 字上限）

推导结果在侧边栏预览卡明示，用户可手改标题/标签后再填入（手改不改变规则本身）。
规则的单测在 `tests/t_fillrules.js`。

**平台表不在这里**，在 `plugin/background/platform-adapters.js`（第五节第 1/5 步调它）：
发布页 URL、标题/正文/图片上限、正文模式（html / plainText）、话题形态（inline）都是数据，
配 `normalizePlatform` / `composeText` / `routeForPlatform` / `slotForDraft` 四个纯函数。
标题与正文的**推导**仍复用 fill-rules（不重写），上限与路由按平台表走；超限只上报不截断。
单测在 `tests/t_platform_adapters.js`（含与 `service-worker.js` 的跨文件逐字锁定）。

## 十一、测试与验收指针

| 层 | 位置 | 覆盖 |
| --- | --- | --- |
| 单元 | `tests/t_pubkit_push.js` | 共享 `skill/pubkit/lib/shared/push.js`：v2 字段与宿主/fill-rules 逐字对齐、图片双通道落盘与 src 改写、CLI 退出码、真宿主约定 |
| 单元 | `tests/t_native_host.js` | 帧协议、启动扫描补发、ack 才删、ping→pong、半包/坏 JSON/stdin 断开 |
| 单元 | `tests/t_browser_target.js` | payload 的 targetBrowser 接受/拒绝、CLI `--browser`/`browsers`、register 每浏览器脚本/manifest、双宿主定向过滤与「不匹配不 ack」 |
| 单元 | `tests/t_sw_draft.js` | SW 端口管理、draft 路由各分支（微信逐字保持 + xhs/x 真实路由 + 未知平台拒绝）、图片归一、badge、失败台账 |
| 单元 | `tests/t_sw_import.js` | `handleImport` 开页/分槽/顺序契约 + 产物槽形状（含 `platform` 字段）+ 平台路由走 `importDraftFile` 消息 |
| 单元 | `tests/t_platform_adapters.js` | 平台表与别名归一、`composeText` 按平台组装（超限不截断）、`routeForPlatform`、产物槽字段完整性、与 SW 的跨文件逐字锁定；**辅助控件信封**：49 个控件的声明形状逐个校验、`evidence` 指针有效性（文档存在 + 章节号/行号落在该章节源码里 + 那一行就是控件的页面原文）、`normalizeControls` 正反例、产物槽 `controls` 非空才落 |
| 单元 | `tests/t_controls_impl_gate.js` | **Phase 2a 控件接入闸门**：全表 `impl:true` 的控件数必须是 0（编目规模 49、恒真式「没有 `safety:'PUBLISH'`」、skill 镜像同样为 0）。接入第一个控件时必须有人主动改它，而不是顺手带上一个没验过的 |
| 单元 | `tests/t_bridge_page.js` | 预览页自动按钮：检测保守性、正文/标题提取、`mpImport` 契约、飞行态/错误态、幂等、标记与 `push.js` 逐字一致 |
| 单元 | `tests/t_bridge_platform.js` | 同一个入口的**三平台**回归：选择器三按钮与默认微信、主按钮文案随平台变、微信 → `mpImport`（带 `saveDraft`）/ 小红书 · X → `importDraftFile`（v2、不带 `saveDraft`）、五类回执（含 `unsupported_platform` 用服务端 detail）、DOM 顺序、平台 id 与 `platform-adapters.js` 一致 |
| 单元 | `tests/t_pubkit_skill.js` | `skill/pubkit/`：平台镜像与插件平台契约逐条对齐（含 popup 那份镜像）、`push.js` 的 `SUPPORTED_PLATFORMS` 仍锁在 `wechat,xhs`、v2 稿件组装与字段顺序、原子写、CLI publish/status/doctor 与退出码；**CLI 控件侧**：`--set` 解析（多条 / 同键后者赢 / 缺 `=` / 值含 `=`）、未知旗标拒绝、未知控件键与 `schedule.confirm` 非法键、RISKY 三道门里 CLI 那道、`kind` 与值形状、`controls` 发现性子命令、`SKILL.md` 控件数由表供数 |
| E2E | `tests/e2e/verify20.js` | native messaging **全链路**：spool → 真宿主 → SW → 新开编辑器页 → 预览卡 → 自动填入（缺省 `autoInject:true`）/ 一键填入（显式 `autoInject:false`） |
| E2E | `tests/e2e/verify21.js` | **网页自动按钮全链路**（公众号默认路径）：兼容预览页夹具 → 按钮自动出现 → 点击 → SW 新开编辑器页 → 正文进 ProseMirror；普通网页 / 半套结构 / 编辑器页均不注入 |
| E2E | `tests/e2e/verify24.js` | **三平台入口的平台选择路径**：bridge 选小红书 / X → SW 开对应发布页、切回微信 → 仍开带 token 的编辑器页；popup「打开发布页」与拖裸 HTML 都按所选平台路由。三个域名全 `--host-resolver-rules` 指到本地假服务器（不登录、不发布）。 |
| 手动 | `docs/USER_GUIDE.md` §七 | 真机 Chrome 验收清单（register 实跑、publish 实跑、popup 拖拽、兼容预览页与三平台入口、真机观感） |
