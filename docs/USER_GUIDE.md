# PubKit — 手动加载与验收指引

> Chrome 扩展（MV3），作用于三个平台的发布页：
> 公众号编辑器 `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10`、
> 小红书创作服务平台 `https://creator.xiaohongshu.com/publish/publish?target=image`、
> X `https://x.com/compose/post`——**只用于不带正文的手动开页**；带正文的稿件走
> `/intent/post?text=…&hashtags=…`（X 官方 Web Intent，正文由 X 自己的代码预填，
> 插件只回读校验、一个字都不写）。
>
> `type` 必须是 **10**，不是 77——`type=77` 的新建文章页会报
> 「系统错误(200004)，请点击返回首页」，页面根本不渲染（详见
> [`DOM_ANALYSIS.md`](DOM_ANALYSIS.md) §一）。
>
> **Agent → 插件的新协议**（native messaging + spool）已落地：Agent 侧
> `cli.js push`（或发布编排 Skill `skill/pubkit/cli.js publish`）把稿件写进
> `~/.pubkit/spool/`，宿主转发给扩展，后台脚本自动打开发布页并填入正文，
> 用户自己发布。只有 payload 显式 `autoInject:false` 时才先出预览卡、
> 由用户点「一键填入」。
> 协议全文见 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md)，本文只写「怎么用、怎么验收」。
>
> **三个平台都只填不发**：插件把标题 / 正文 / 图片 / 话题填进发布页就停，
> 「发布」永远由用户自己点。公众号「顺手存成草稿」这件事**只对 Skill 预览页
> 浮动按钮那个入口成立**（`plugin/page/bridge.js` 发 `saveDraft:true`，只点保存类
> 按钮，「发表 / 群发」一次都不碰）；Agent push / popup 快速注入 / 拖稿这几条路
> 都是「填入正文即停」，**不自动存草稿**。

## 一、安装与注册（只需一次）

三步，顺序不能换（第三步要第二步抄到的扩展 ID）：

1. **加载已解压扩展**：打开 `chrome://extensions/` → 右上角开启 **开发者模式**
   → **加载已解压的扩展程序** → 选择目录 `<仓库根>/plugin`
2. **抄扩展 ID**：扩展卡片上的 `ID: xxxxxxxx…`（32 位小写字母）
3. **注册宿主**：

   ```bash
   bash agent/register.sh --extension-id <Arc ID> --extension-id <Zigzag ID>
   ```

   `register.sh` 检测 Chrome / Arc / Edge / Brave / Chromium / Zigzag，给每个
   命中的浏览器生成 `本机宿主目录/pubkit-host-<id>.sh`（烤着 `node` 绝对路径与
   `PUBKIT_BROWSER=<id>`），并写该浏览器的 `com.pubkit.agent.json`，`path` 指向
   对应脚本。`--extension-id` 可重复传多个；默认合并现有 manifest 的
   `allowed_origins`，不会把已连接的 Arc/Zigzag 踢掉。
   想先看会写什么，加 `--dry-run`。**注册后重启浏览器生效。**

> **Windows（11 / 10）走的是另一条路**：注册表 + `.cmd` shim，同一个脚本自动分流。
>
> ```bash
> bash agent/register.sh --extension-id <扩展 ID>     # Git Bash 里跑
> ```
>
> Windows 上脚本做三件事：生成 `本机宿主目录/pubkit-host-<slug>.cmd`（CRLF 批处理：
> `node` 的原生绝对路径 + `PUBKIT_BROWSER=<slug>`）与
> `本机宿主目录/com.pubkit.agent.<slug>.json`；往该浏览器的注册表根写一条
> `com.pubkit.agent` 默认值；打印出已注册的键。
>
> **实测生效的注册表根（2026-11-13，Chrome for Testing 153 + 稳定版 Chrome 157）**：
> Chrome for Testing **优先读** `HKCU\Software\Chromium\NativeMessagingHosts`
> （该键不存在时回落 `HKCU\Software\Google\Chrome\NativeMessagingHosts`）；
> 稳定版 Chrome 读 `HKCU\Software\Google\Chrome\NativeMessagingHosts`；
> Edge 读 `HKCU\Software\Microsoft\Edge\NativeMessagingHosts`。
> `HKCU\Software\Google\Chrome for Testing\…` **没有浏览器读**。
>
> Windows 上**必须完全退出浏览器再重新打开**（关掉所有窗口；Chrome 还会留在
> 后台，必要时结束 `chrome.exe` / `msedge.exe`）——注册表里的 manifest 只在
> 浏览器启动时读一次。卸载：`bash agent/register.sh --unregister`。
> 细节见 [`agent/README.md`](../agent/README.md) 的「Windows」一节。

> **换机器 / 换 Node 版本 / 挪动仓库后要重跑第三步**——manifest 的 `path` 指向
> `本机宿主目录/pubkit-host-<id>.sh`，重跑即刷新。卸载见
> [`agent/README.md`](../agent/README.md)。

### 本地图片必读：file:// 授权

稿件里的本地图片（封面、正文图）是**绝对路径**，由扩展直接 `fetch('file:///…')`。
浏览器默认禁止扩展读 `file://` 网址，所以要授权一次：

`chrome://extensions/` → 找到本扩展 → 打开**允许访问 file 网址**。

没开的话本地图会取失败：该 `<img>` 从正文移除，预览卡 notes 记明原因与解法
（「检查 chrome://extensions 的「允许访问 file 网址」或改用拖拽」）——
不静默丢图。远程图（http(s)）不受影响。

**用 `file://` 打开 Skill 预览页时也要开这个开关**：`plugin/page/bridge.js` 是
content script，浏览器默认不把它注入 `file://` 页面。没开时预览页里不会出现
「导入到公众号编辑器」按钮；开了之后刷新页面即可（不需要重装扩展）。

### 扩展文件

| 文件 | 作用 |
| --- | --- |
| `manifest.json` | MV3 清单（`tabs` / `nativeMessaging` / `alarms` 权限 + `file:///*` host 权限；**四个** content_scripts：公众号编辑器页的 `content/content.js`、小红书创作平台的 `content-xhs.js`、X 的 `content-x.js`、全站检测的 `page/bridge.js`） |
| `content/content.js` | 注入面板（`render(state)` 单一渲染入口，工具条按钮 + 下方浮层）+ CSS 内联化 + SVG 净化 + 图片上传 + **稿件预览卡** |
| `content/platform-shell.js` | 平台内容脚本的公共外壳：产物槽归属校验 / 队列 / 面板挂载 / 「只填不发」的按钮黑名单（小红书与 X 两个脚本共用） |
| `content/content-xhs.js` | 小红书发布页填入：标题框、正文、图片、话题（标题按 20 字上限截断并写进 notes，正文超限不截断只提示） |
| `content/content-x.js` | X 发布框填入：正文与 `#话题`（X 没有标题字段，标题折进正文首行） |
| `page/bridge.js` | **网页自动按钮入口**：只在 Skill 预览页（`#pv-preview` + `#pv-zoom-inner`）挂浮动按钮 + **平台选择器**（微信 / 小红书 / X，默认微信），点击按所选平台走 SW 的 `mpImport`（公众号）或 `importDraftFile`（小红书 / X）；其它页面零 UI |
| `background/service-worker.js` | 远程图下载、MAIN world 上传转发、**原生宿主端口管理与 draft 路由**（按平台开页） |
| `background/platform-adapters.js` | **平台契约唯一事实源**：平台表（发布页 URL / 标题与正文上限 / 图片数 / 话题模式）+ 归一 / 组装 / 路由 / 产物槽 |
| `background/fill-rules.js` | 规则性一键填充引擎（SW `importScripts` 加载的纯函数模块） |
| `popup/popup.html` / `popup.js` | 快速注入 + **目标平台选择器** + 「打开发布页」+ **稿件文件拖放区** + 宿主连接状态 + 失败台账 |
| `assets/icon16/48/128.png` | 图标 |

> **改过插件代码后要重载扩展**：Arc / Chrome 里加载的是「已解压的扩展程序」，
> 指向仓库的 `plugin/` 目录，但浏览器不会自动重新读取文件。
> 需要在扩展管理页点一次 **重新加载**（Arc：`arc://extensions` → 找到「PubKit」
> → 刷新图标），然后刷新公众号页面。不重载的话跑的还是旧代码。
>
> 验证新代码是否生效，在编辑器页控制台执行：
> ```js
> document.getElementById('mp-injector-root')?.getAttribute('data-mpi-state')
> // 'mounted' = 扩展注入并挂上了；null = 扩展没注入（检查是否在编辑器页）
> ```
>
> **光看 `data-mpi-state` 不够**：content script 和 service worker 是**两套**代码，
> 重载扩展后旧 SW 进程有时还会活一会儿（要等它空闲回收）。这时 content script
> 是新的、SW 还是旧的，症状是「点了导入，提示『编辑器未找到正文编辑区』」。
> 要分别确认两个：
>
> ```js
> const r = document.getElementById('mp-injector-root');
> r?.getAttribute('data-mpi-sw-build')   // service worker 的版本标记
> r?.getAttribute('data-mpi-pending-keys') // 产物键名（排查投递/消费）
> ```
>
> `data-mpi-sw-build` 不是当前 `plugin/background/service-worker.js` 里
> `SW_BUILD` 那个值 → **service worker 还没换新**，重载一下扩展即可。
>
> 当前 `SW_BUILD` = **`0.6.0-editor-op`**（native messaging 端口管理 + draft
> 路由：规则填充计划 / 图片归一 / 分槽开页 / badge）。

## 二、使用方式（新流程六步）

**面板只出现在编辑器页**：打开微信公众号 **新建文章** 编辑器后，编辑工具条上
会出现一个 **✦ 排版注入** 按钮（与「图片 / 视频 / 音频」同级）。点它展开面板。

后台主页、草稿箱、素材库、设置页、数据分析页，以及**已发布文章页**都不会出现——
插件用「页面上有可见的可编辑正文区」来判定，而不是靠 URL。判据与实测数据见
[`DOM_ANALYSIS.md`](DOM_ANALYSIS.md) §「只在编辑器页注入」。

> 微信后台是 SPA，站内跳转进入编辑器时不重新加载页面。插件会等编辑器出现
> 再挂载（最长 30 秒），这期间送来的内容会排队，不会丢。

### 三平台能力速查

| 平台 | 填入方式 | 标题上限 | 正文上限 | 图片数 | 话题 | 发布由谁点 |
| --- | --- | --- | --- | --- | --- | --- |
| 微信公众号 | 新开编辑器页，按 HTML 原文填入（**自动存草稿仅 Skill 预览页浮动按钮那个入口**） | 64 字 | 不限 | 素材库（本地图不转 Base64 直传） | 不支持 | 你自己 |
| 小红书 | 打开发布页，按图文结构分别填标题 / 正文 / 图片 / 话题 | 20 字 | 1000 字 | 18 张 | 写在正文里 | 你自己 |
| X | **用 Web Intent 打开发布框，X 自己预填正文与 `#tag`，插件只回读校验**（无标题字段，标题折进正文首行） | 0（无标题字段） | 280 字 | 4 张 | 进 intent URL 的 `hashtags` 参数（裸词、逗号分隔），由 X 展开成正文末尾的 `#tag` | 你自己 |

事实来源是 `plugin/background/platform-adapters.js` 那张平台表（唯一真相源），
Skill 与落地页都只是只读转述；两边由 `tests/t_pubkit_skill.js` 逐条比对，
改一边不改另一边立刻红。

### 主流程：Agent push → 自动打开发布页 → 自动填入正文 → 用户自己发布

```
① register 一次性安装（第一节三步 + file:// 授权）
        ↓
② Agent 侧：node skill/mp-wechat-layout/cli.js push <文章.html>
        ↓  ~/.pubkit/spool/<id>-wechat.json（+ assets/，零 Base64）
③ 后台脚本自动打开公众号编辑器（新标签页，URL 带 token）
        ↓
④ 侧边栏出现「稿件预览」卡（封面缩略 / 标题 / 标签 / 图片计数 / notes）
        ↓
⑤ 正文自动填入，卡片切「已填入，待发布」
   （payload 显式 autoInject:false 时停在预览，等用户点「一键填入」）
        ↓
⑥ 用户自己在编辑器里点「发布」——插件只填不发布
```

逐步说明：

1. **安装一次**：第一节的三步（加载扩展 → 抄 ID → `register.sh`）+ file:// 授权。
   只在换机器 / 换 Node / 挪仓库后重跑 `register.sh`。
2. **Agent 侧 push**：

   ```bash
   node skill/mp-wechat-layout/cli.js build spec.json -o out/article.html
   node skill/mp-wechat-layout/cli.js push out/article.html
   # 可选 --platform wechat|xhs（默认 wechat；x 走发布编排 Skill，见下）
   # 多浏览器：--browser zigzag（先跑 cli.js browsers 看清单）
   ```

   终端打印 spool 文件绝对路径、标题、图片数与「tags/cover 由插件规则推导」。
   `push` 不接受无标题稿件（取不到 `<h1>/<h2>` 报错退出码 2）。
   产物约定见 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) 第二、三节。
3. **后台脚本自动打开编辑器**：SW 收到 draft → 规则引擎算填充计划 → 图片归一 →
   **总是新开一个**带 token 的编辑器标签页（从已开的任意 mp 页面取 token；
   拿不到 token 就**不开页**，popup 提示先登录）。你原来开着的编辑器页**一点不动**。
4. **预览卡 + 自动填入**：新页的侧边栏最上面出现「稿件预览」卡——封面缩略、
   规则推导出的标题、标签、图片计数、notes（哪张图没自动进来）；native 稿件
   默认**自动把正文填入编辑器**（走与手动注入完全相同的管线：CSS 内联 + SVG
   净化 + 图片上传 + 官方 JSAPI），成功后卡片切「已填入，待发布」，按钮禁用。
   只有 payload 显式 `autoInject:false` 时才停在预览、由用户点「一键填入」。
5. **手动路径（`autoInject:false`）**：点卡片上的「一键填入」→ 同一条注入管线 →
   卡片切「已填入，待发布」；填入失败标「填入失败，可重试」且**不消费稿件**
   （刷新或重新到达可再试）。扩展徽标（badge）= 未填入的稿件数，填入成功后由
   SW 重算清零。
6. **用户自己发布**：插件只填不发布，「发表」按钮永远由用户点。

### 三平台投递：Agent → pubkit Skill → spool → 插件 → 发布页

排版 Skill（`skill/mp-wechat-layout`）与投递 Skill（`skill/pubkit`）是**两件事**：
前者把 spec 排成文章页，后者把文章页组装成 spool v2 稿件并按平台投放。
要发小红书 / X，走投递 Skill（`cli.js push` 的 `--platform` 只到 wechat/xhs，
`x` 只在 pubkit 侧认）：

```
① 排版：node skill/mp-wechat-layout/cli.js build spec.json -o out/article.html
        ↓
② 投递：node skill/pubkit/cli.js publish out/article.html --platform xhs \
              --title "标题" --tags "效率工具,AI" --cover cover.png
        ↓  ~/.pubkit/spool/<id>-xhs.json（+ assets/，零 Base64）
③ 后台脚本按平台打开发布页（小红书 / X 的 URL 由平台适配层给，**不要 token**）
        ↓
④ 内容脚本把标题 / 正文 / 图片 / 话题按平台规矩填好
        ↓
⑤ 你自己在发布页点「发布」——插件只填不发
```

- 平台别名都认：`mp` / `wechat`、`小红书` / `rednote` / `xiaohongshu`、`twitter` / `x.com`；
  不认识的平台名会被明确拒绝（`unsupported_platform`，文案用服务端返回的 detail）。
- **超限绝不静默截断**：标题 / 正文超平台上限时原样填入，面板与 notes 明确提示
  「超长，需你精简或拆条」——静默截断会让用户以为全文发出去了。
- X 没有标题字段：给了 `--title` 会折进正文首行，不另开标题。
- `node skill/pubkit/cli.js status` 看 spool 里还剩哪些稿、回执到哪一步；
  `node skill/pubkit/cli.js doctor` 看宿主注册与 spool 可写性（**只读检查，不改注册**）。
- 命令与旗标的完整说明见 [`skill/pubkit/SKILL.md`](../skill/pubkit/SKILL.md)。

### 预览页一键导入（不经过 Agent / 宿主）

只想先渲染出来看看、或者宿主没注册时，可以完全绕开 Agent：

```
① node skill/mp-wechat-layout/cli.js build spec.json -o out/article.html
        ↓
② 用浏览器打开 out/article.html（双击 / 本地静态服务都行）
        ↓
③ 页面右下角自动出现浮动按钮 + 平台选择器（微信 / 小红书 / X，默认微信）
        ↓
④ 点按钮 → 插件按**所选平台**打开发布页 → 标题 + 正文自动填入
        ↓
⑤（仅公众号）插件顺手在编辑器底部点一下「保存为草稿」（只点保存，绝不点发表/群发）
        ↓
⑥ 用户自己检查后点「发布」
```

- 按钮只在 Skill 的**预览产物页**上出现（页面里有 `#pv-preview` 与
  `#pv-zoom-inner` 这对稳定结构）；普通网页、公众号后台、编辑器页都不会有。
- **平台随选择走**：微信 → SW 的 `mpImport`（**总是新开**编辑器页，不动你正在
  写的稿子）；小红书 / X → SW 的 `importDraftFile`（按平台路由到各自的发布页，
  正文按平台规矩组装）。小红书 / X **只填不发**，也不存草稿。
- 正文取 `<!--pv-body-->` 标记内、标题取页头 `<h1>`。
- **前提**：同一个浏览器里已登录过公众号后台（至少打开过一次
  `mp.weixin.qq.com`，让地址栏出现 `token=`）。没有 token 时按钮下方会提示
  「请先登录公众号后台」，不会开出一个空白编辑器页。小红书 / X 不要求 token——
  它们的登录态由发布页自己判（没登录会跳登录页，插件不猜也不拦）。
- **`file://` 打开时**：去 `chrome://extensions` 打开本扩展的
  **「允许访问 file 网址」**，否则 content script 不会运行，按钮不出现。
  本地静态服务（`http://127.0.0.1:…`）不受此限制。
- 改过 `plugin/` 后要**重新加载扩展**并刷新预览页，否则跑的还是旧代码。
- **一键发布 = 填入正文 + 自动存草稿**（仅公众号）：正文注入成功后，插件会替你在编辑器
  底部点一下「保存为草稿」。它**只点保存类按钮**（文案精确是「保存为草稿 /
  存草稿 / 保存」），带「发表 / 群发 / 预览 / 发布 / 上线 / 提交 / 发送」字样
  的按钮一律不碰——「保存并群发」这种二合一按钮点下去就是真发布。
- 自动存草稿是**尽力而为**：找不到按钮、点不动、或等超时时，面板会提示
  「正文已填入，自动存草稿未完成」。此时**正文已经在编辑器里**，手动点一次
  底部的「保存为草稿」即可，不需要重新导入（重新导入会把正文灌两遍）。

### 扩展弹窗：选平台 → 打开发布页 / 拖稿

点扩展图标，popup 最上面是**目标平台**选择器（微信 / 小红书 / X，默认微信）：

- **打开发布页**：按所选平台打开——公众号优先聚焦已开的编辑器页（没有就新开
  一个**带 token** 的编辑器页），小红书 / X 有开着的发布页就聚焦它，否则新建。
- **快速注入**：把 HTML 粘进文本框点「注入到编辑器」——公众号走 `mpImport`，
  小红书 / X 走 `importDraftFile`（v2 稿件，platform 随消息走）。
- **稿件文件拖放区**：拖进来的 **v2 JSON 原样转发**（稿件自带哪个平台就投哪个
  平台）；**裸 HTML / 坏 JSON 包装成 v2 稿件，平台取当前选中的那个**——裸 HTML
  没有平台信息，用户在上面的选择就是意图。
- 回执文案点名平台（「已打开小红书发布页，内容会自动填入」）；
  `unsupported_platform` **用服务端返回的 detail**，不写死一份文案。

### 多浏览器共存：用 `--browser` 指定在哪个浏览器打开

同时开着 Arc 和 Zigzag 时，两边都会连 native host。若稿件没有目标浏览器，
两个宿主会扫到同一个 spool 文件——谁先拿到谁打开编辑器。2026-11-10 09:19:53
就发生过一次：一份 13 张远程图的稿件被 **Arc** 抢走，编辑器在 Arc 里打开，
而用户其实想用 Zigzag。

现在可以定向：

```bash
# 先看本机浏览器、宿主注册、PubKit 扩展位置
node skill/mp-wechat-layout/cli.js browsers

# 只让 Zigzag 拉起发布
node skill/mp-wechat-layout/cli.js push out/article.html --browser zigzag
```

- `--browser <id>` 支持 `chrome` / `arc` / `edge` / `brave` / `chromium` / `zigzag` / `ego`。
- 不传 `--browser` = 任意浏览器（旧行为，向后兼容）。
- 宿主收到带 `targetBrowser` 的稿件：**不等于自己就跳过且不 ack**，文件留在
  spool，等正确的浏览器来取；匹配的宿主收到 ack 后才删除。
- `register.sh` 给每个浏览器生成独立启动脚本，脚本里烤 `PUBKIT_BROWSER=<id>`。
  Zigzag 没有自己的 NativeMessagingHosts 目录，会读 Chrome/Brave/Chromium/Edge
  的共享 manifest；Arc 也读 Chrome 的。宿主会再按父进程识别浏览器，覆盖共享
  manifest 带来的误判。
- popup 拖拽是手动兜底：把 `targetBrowser: zigzag` 的 JSON 拖进 Arc 的 popup
  仍会送入 Arc——这是你显式的选择，不经过宿主过滤。
- **Zigzag 的扩展目录**：`browsers` 会显示 `unpackedPath`。如果它指向
  `项目仓库`（master）而不是当前 worktree，改了 worktree 的 `plugin/`
  不会自动生效——需要同步 `plugin/` 到 master，或让 Zigzag 重新指向当前目录。

### 「自动打开 + 自动填入」是怎么保证的

这条链路上有四个容易断的点，插件逐个处理：

| 环节 | 问题 | 处理 |
| --- | --- | --- |
| **打开编辑器** | 微信的编辑器 URL 少了 `token=` 会跳「请重新登录」，正文区永远不渲染 | service worker 从**任意已打开的 mp 页面**的 URL 里取 token，拼进编辑器 URL；取不到就不开页，让用户先登录 |
| **总是新开一页** | 复用用户已打开的编辑器页，会把新内容追加进他**正在写的稿子**里，或顶掉他的草稿 | 每次导入都 `chrome.tabs.create` 新开一个编辑器标签页；用户已有的编辑器页**一点不动** |
| **产物送到正确的页** | `chrome.storage.onChanged` 是**广播**给所有标签页的。用全局单键投递时，页面上每个编辑器页都会抢——内容可能进了旧页（用户看不到），新开的那个空着 | 产物带 `targetTabId`，且**按 tabId 分槽**（两篇并发互不覆盖），只有那个标签页才消费（content script 通过 `whoAmI` 问出自己的 tabId） |
| **等编辑器就绪** | 编辑器 DOM 是异步渲染的（真机实测正文区在 load 事件前约 **7.7s** 才出现），content script 还没挂载时发消息会打空 | 轮询重试最多 30 秒；仍不成就排队兜底并提示刷新 |

**怎么在真实后台验收**：

```bash
node tools/real-mp-guard-check.js
```

它会逐页验证守卫（编辑器页挂载 / 后台主页与已发布文章页不挂载）。**只读**：
不注入内容、不点保存草稿 / 发表 / 预览。**需要先在浏览器里重载扩展**
（改了 `plugin/` 目录后浏览器不会自动重读）。

### 拖拽兜底（宿主没注册 / 非 Chromium / 手动送一篇）

点扩展图标 → popup 的 **「稿件文件」** 区：

- 把 `cli.js push`（或 `skill/pubkit/cli.js publish`）产出的 spool JSON 或裸 `.html`
  拖进去，或点「或点击选择文件」；
- **v2 JSON 原样转发**（稿件自带哪个平台就投哪个平台）；裸 HTML / 坏 JSON /
  非 v2 JSON 包装成 v2 稿件，**平台取 popup 上面选中的那个**（规则引擎只认 v2）；
- 走的是**同一条 SW 路由**：按平台打开发布页 → 自动填入正文（payload 显式
  `autoInject:false` 时才停在预览卡、由用户点「一键填入」）；
- 拖到拖放区之外会被拦掉（否则浏览器把文件导航进 popup，面板变成文件查看器）。

popup 的「宿主连接状态」行显示 `已连接（SW 0.6.0-editor-op）` 或
`未连接（未注册宿主）`；上篇稿件失败时显示失败台账（「上篇稿件未能送入：…」）。
**未连接时拖拽兜底照样能用**——这是它存在的理由。

### 手动模式（不用 skill 也能用）

打开公众号新建图文页，工具条点 **✦ 排版注入** 展开面板：

1. 把 HTML 粘贴进 **HTML 内容** 文本框（支持普通 HTML / SVG 交互 / SMIL 动画），
   或者点文本框右上角的 **导入 HTML** 从 `.html` 文件读入
2. 面板自动列出图片并分类：**远程 / 本地 / 内嵌 dataURL**
3. 标题输入框留空则不改动原标题；填了就在注入时写入公众号标题栏
4. 远程图与 dataURL 自动上传到微信素材库；本地图需点 **上传本地图片** 选文件，或 **跳过本地图片**
5. 点 **注入到正文**，内容进入编辑器正文区（优先走微信官方编辑器 JSAPI，
   拿不到时回退 DOM 方案）
6. 再点一次按钮变成 **清空内容**，可一键清空编辑器

两个已处理的边界：**BOM**（UTF-8 with BOM 的文件开头带一个 `U+FEFF`，不去掉会在正文最前面
多出一个不可见字符，读入时自动剥掉）；**空白文件**（不覆盖面板里已有的内容）。

快捷键：文本框内 `Ctrl/Cmd + Enter` 直接注入。

### 常见故障自查（三平台）

| 症状 | 原因 | 怎么办 |
| --- | --- | --- |
| 按钮 / 弹窗提示「没有找到公众号后台的登录凭据」（`no_token`） | SW 要从**已打开的** mp 页面 URL 里取 `token=`，一个都没有就拒 | 在同一浏览器里打开一次 `mp.weixin.qq.com` 后台（地址栏出现 `token=`），再回来点导入。**不会**开出空白编辑器页 |
| 公众号发布页打开了但正文区是空白的 | 编辑器 URL 少了 `token`，微信跳「请重新登录」 | 同上；换账号后 token 会变，重新打开一次后台即可 |
| 小红书 / X 的页开了，但里面什么都没有 | 发布页没登录（跳了登录页），内容脚本不填 | 在同一个浏览器里登录该平台，再投一次 |
| 面板提示「正文超出小红书上限：当前 N 字 / 上限 1000 字」 | 超限**不静默截断**（原样填入 + 提示） | 手动精简，或拆成多条笔记 |
| 面板提示「标题超出小红书上限：当前 N 字 / 上限 20 字」 | 同上（标题 20 字） | 手动改短 |
| X 的正文首行突然多出一行标题 | X 没有标题字段，`--title` 折进正文首行 | 设计如此；不想要就别给 `--title` |
| 回执说「尚未接入的平台：xxx」 | 平台名不认识（或别名没录） | 用 `wechat` / `xhs` / `x` 或它们的别名（`mp` / `小红书` / `twitter`…）；文案取的是服务端 detail，以它列的当前支持为准 |
| popup 显示「未连接（未注册宿主）」 | 宿主没注册 / 没重启浏览器 | 跑 `bash agent/register.sh --extension-id <ID>` 后**完全退出并重启浏览器**；或先用拖拽兜底（不经宿主） |
| `doctor` 报「native messaging 宿主未注册」 | 同上 | `node skill/pubkit/cli.js doctor` 是**只读**检查，不会替你注册；要注册跑 `agent/register.sh` |
| 拖进去的裸 HTML 投错了平台 | 裸 HTML 没有平台信息，走的是 popup 上**当前选中**的平台 | 先在 popup 最上面选对平台，再拖 |
| 改了 `plugin/` 没反应 | 浏览器不会自动重读已解压扩展 | 扩展管理页点**重新加载**，再刷新页面；`data-mpi-sw-build` 对不上说明 SW 还没换新 |

## 三、调试 API

在编辑器页面按 F12 打开控制台：

```js
window.__mpInjector.processHtml('<p style="color:red">Hello</p>') // 直接走完整流程
window.__mpInjector.getState()                                    // 查看分类/上传/注入状态
window.__mpInjector.inject('<p>Hi</p>', '可选标题')                // 走 injectNow：每次都真注入，不触发清空切换
window.__mpInjector.setTitle("文章标题")                          // 写入标题输入框
window.__mpInjector.getTitle()                                    // 读回当前标题
window.__mpInjector.getEditorContent()                            // 查看编辑器当前 HTML
window.__mpInjector.setCompliance({ errors: [], warnings: [] })   // 挂合规报告（skill 链路用；不调用则合规区隐藏）
window.__mpInjector.render(state) / getRenderState()              // 单一渲染入口（测试用）
window.__mpInjector.dumpPending()                                 // dump storage 里所有待注入产物（键名/长度/targetTabId）
```

getState() 返回字段：`rawHtml`、`processedHtml`、`processedHtmlLength`、
`classified`、`uploadedUrlMap`、`uploadedFailed`、`injected`、`svgWarnings`、`compliance`。
其中 `uploadedUrlMap` / `uploadedFailed` 是数量而非内容。

**现状说明**：`window.__mpInjector` 仍是**面板侧**的调试入口，服务的是
「手动粘 HTML 进面板」这条链。新协议（native messaging）走的是
`storage 槽 → applyDraftPending → 预览卡`，**不经这个 API**——要排查 draft 链路用：

- `window.__mpInjector.dumpPending()`：看 storage 里有哪些待注入产物、各自的
  `targetTabId` 与 `autoInject`（draft 槽默认 `autoInject=true` 自动填入；
  显式 `autoInject:false` 落成 `'manual'` 等用户点「一键填入」；`draft=true`）；
- 根元素上的诊断属性：`data-mpi-state` / `data-mpi-sw-build` /
  `data-mpi-pending-keys` / `data-mpi-pending-count` / `data-mpi-my-tab`；
- SW 侧消息：`{type:'hostStatus'}` 回 `{connected, build}`（popup 状态行的数据源）。

另有一条页面级入口：任意页面 `postMessage({ type: 'mp-injector-html', html, title })`
可让 content script 用新 payload 填充面板文本框并预处理
（`content.js`）。同一消息发到编辑器页**只填面板、不自动注入**；
发到非编辑器页没有接收方（`content/content.js` 只在公众号编辑器页挂载）。
Skill 预览页的「导入到公众号编辑器」按钮是**另一条**入口，由
`page/bridge.js` 实现、只认预览结构，不经过这个 postMessage 通道。

## 四、重点回归项

| # | 场景 | 期望 |
| --- | --- | --- |
| 1 | 点设置（齿轮）按钮 | 正常弹出 popup，控制台无报错 |
| 2 | `<img src="//host/a.png">` | 归为 **远程图片**，不出现本地图片按钮 |
| 3 | 含 `&` 的图片 URL（如 `?wx_fmt=png&wxfrom=5`） | 注入后 URL 完好，属性内正确写成 `&amp;` |
| 4 | 微信自有域名图（mmbiz.qpic.cn / mmbiz.qlogo.cn） | 标记为 **跳过**，不上传 |
| 5 | 注入成功后再次点按钮 | 标签变 **清空内容**；点击后编辑器与输入框都清空，标签回到 **注入到正文** |
| 6 | 上传失败的图片 | 徽标显示 **失败**，注入时该 `<img>` 被移除，其余内容保留 |
| 7 | CSS `<style>` 块（含 `@media`、嵌套） | 展平为 inline style，`<style>` 标签被移除 |
| 8 | SVG 交互/动画 | `id`/`class`/`href`/`defs` 被移除，`<text>` 自动包 `<tspan leaf="">` |
| 9 | SVG 元素 | 所有元素补上 `style="outline:none"`，已有 `outline` 不重复追加 |
| 10 | 标题输入框填了内容 | 注入时同步写入 `textarea#title`，前后空白被 trim |
| 11 | 修改 HTML 内容 | 标题输入框内容不被清掉 |
| 12 | `width="100%"` / `max-width` / `margin-left:-x` / `position` 无 flex | 面板出现黄色警告条，控制台同步输出 |
| 13 | SVG 内嵌 `<foreignObject>` 的 HTML | 内部 HTML 原样保留，不加 `outline:none`、不剥 `id/class`、不包 `tspan` |
| 14 | 连续调用 `__mpInjector.inject()` | 每次都注入新内容，不会被清空逻辑顶掉 |
| 15 | `<svg>` 根元素自身的 `id`/`class`/`href` | 与后代一视同仁地剥离（`querySelectorAll('*')` 只覆盖后代，根元素需单独处理） |
| 16 | `foreignObject` 内再嵌一层 `<svg>` | 内层 svg 同样按 HTML 对待，不加 `outline:none`、不剥属性、不包 `tspan` |

## 五、面板长什么样（工具条里的一个按钮）

面板**不是浮在页面上的浮层，也不是正文里的一张卡片，更不是弹窗**——
它是公众号编辑器**工具条里的一个按钮**，和「图片 / 视频 / 音频」这些并排：

```
┌─ 编辑区 ───────────────────────────────────────────┐
│  图片  视频  音频  视频号  账号名片  超链接  [✦ 排版注入] │  ← 按钮在这一行
│  ┌─ 排版注入（点开后的浮层）─────────────┐            │
│  │ 标题 / HTML 内容 / 图片列表 / 合规检查  │            │
│  └───────────────────────────────────────┘            │
│  正文区（ProseMirror）                                 │
└───────────────────────────────────────────────────────┘
```

- **点按钮**才展开下方面板；面板是按钮下方的浮层，**右对齐**落在按钮正下方
- 面板宽 360px（窄屏由 `max-width` 兜底 + JS 钳制），**不遮挡工具条**
- **进页面就展开**（自动调起），不需要点扩展图标
- 有内容送进来时（draft 预览卡 / 排队注入）面板**自动展开并接收**
- 面板标题栏的齿轮展开的是**面板内的内联设置区**（图片缓存计数 + 清缓存），不弹独立窗口

### 按钮长什么样

入口按钮跟微信官方的**「导入文档」**那个按钮**逐项对齐**。规格是真实后台实测出来的
（2026-10-24，`#js_import_file` / `.media_extra_item.import_file`），我们照抄：

| 属性 | 官方「导入文档」 | 我们的「排版注入」 |
| --- | --- | --- |
| 尺寸 | 56 × 36 | 56 × 36 |
| `display` | `inline-block` | `inline-block` |
| 与官方按钮的间距 | —（那一组只有它自己） | **6px**（图标间距 38px，见下） |
| 边框 | 无（`0px none`） | 无 |
| 圆角 | 0 | 0 |
| 底色 | `rgba(0,0,0,0.03)` | `rgba(0,0,0,0.03)` |
| hover 底色 | `rgba(0,0,0,0.07)` | `rgba(0,0,0,0.07)` |
| 字色 | `rgb(53,53,53)` | `rgb(53,53,53)` |
| 字号 | 0（纯图标，文字在 tooltip） | 0（同官方） |
| 图标 | 24×24 **背景图**，`fill` 固定 `#4a4a51` | 24×24 **背景图**，`fill` 固定 `#4a4a51` |
| 图标位置 | 居中 `no-repeat 50% 50%` | 同左 |
| 文字 | 无，靠 `<a class="weui-desktop-tooltip">` | 同左（`排版注入`） |
| tooltip 位置 | 按钮**下方**，`left:28px` + `translateX(-32px)` → **居中于按钮** | 同左 |
| tooltip 箭头 | **朝上**的三角（`::before` 的 border 画法） | 同左 |
| tooltip 间距 | 与按钮留 10px（`margin: 10px 0 0`） | 同左 |
| tooltip 底色 | 深灰 `rgb(85,85,86)`、白字、12px、24px 高、圆角 2px | 同左 |

三条关键点，少一条两块方块并排就「看着不是一家的」：

1. **尺寸与底色一样** → 才是同一个形状（所以不做「灰底只托图标、文字放外面」，
   那个会在图标位留下一块突兀的小方块）
2. **图标走背景图、颜色固定 `#4a4a51`** → 灰度才一致。若图标是 `<svg>` 元素并
   `fill: currentColor`，它会跟字色走（展开态变绿），两块就不齐了
3. **tooltip 用官方那套** → 悬停时是深灰气泡在按钮正下方，**居中于按钮**、
   **带一个朝上的箭头**、与按钮留 10px 间距——不是浏览器原生 `title`，
   也不是「贴左下角的一块」

**和官方按钮的间距为什么是 6px**：用户看到的是**图标**之间的距离，不是方块
边缘的距离（官方那个 `li` 的 24px 图标居中在 56px 方块里，两侧各留 16px）。

微信自己的实测值（真实后台）：

| 关系 | 图标间距 |
| --- | --- |
| 「⋯」图标 → 「导入文档」图标 | **38px** |
| 「超链接」图标 → 「小程序」图标 | 24px |

我们对齐的是**紧邻的官方按钮**那一条（38px），换算成 margin 就是 **6px**。
走过的两次弯路：12px → 图标间距 44px，两个**同色**灰底方块看着连成一块；
25px → 图标间距 57px，比微信自己的节奏松。
间距是**算出来的**不是写死：量「官方按钮右边缘 → 右边最近那个组」的可用空间
（扣掉我们按钮的 56px + 2px 空白字符），在 6px / 2px / 0px 里取装得下的
那个；实际用了多少记在 `data-mpi-gap` 属性上，排查时直接读。

**箭头为什么自己画**：官方那个箭头是微信样式表里
`.weui-desktop-tooltip__up-center` 的一部分，我们不能引用它（会把整个微信
样式表拽进来），所以用 `::before` + `border` 三角复刻一份：0×0 的方块、
`border: 5px solid transparent`、`border-bottom-color` 染成气泡底色，
位置 `top:-10px / left:32px`。注意面板里有一条全局
`box-sizing: border-box`（对 `*::before` 也生效），箭头要显式改回
`content-box`，量到的宽度才和官方一样是 0px。

**图形不同、画法相同**：官方那枚是「文档 + 导入箭头」，我们用**自己的星芒**，
但尺寸（24×24）、画法（background-image data URI）、灰度（`#4a4a51`）完全一致。
展开态底色换成微信淡绿（`--mpi-accent-weak`），文字转绿 `#07c160`。

### 面板用 weui 视觉语言（微信编辑器同款）

展开的面板与 popup 用 **weui@2.6.26**（MIT，<https://github.com/weui/weui>）的
设计令牌**最小子集**——只 vendor 了配色 / 分隔线 / 圆角 / 字号的**字值**，
不含 weui 的完整 CSS 包，也没有运行时 CDN 依赖：

| 令牌 | 值（weui 官方） | 用在哪 |
| --- | --- | --- |
| `--mpi-bg` | `#FFFFFF`（`--weui-WHITE`） | 面板/popup 卡片底 |
| `--mpi-page` | `#EDEDED` | 页面底（popup 灰底 + 白色 cell 组） |
| `--mpi-surface` / `--mpi-surface-2` | `#F7F7F7` | 输入框底 / 次级填充 |
| `--mpi-line` / `--mpi-line-strong` | `rgba(0,0,0,.1)` / `.15`（`--weui-SEPARATOR-0/1`） | 分隔线 / 虚线空态 |
| `--mpi-ink` / `--mpi-ink-2` / `--mpi-ink-3` | `rgba(0,0,0,.9)` / `.55` / `.3`（`--weui-FG-0/1/2`） | 正文 / 次级 / 三级文字 |
| `--mpi-accent` | `#07C160`（`--weui-BRAND`，唯一强调色） | 主按钮、选中态、焦点 |
| `--mpi-accent-dim` / `--mpi-accent-soft` | `rgba(7,193,96,.1)` / `#38CD7F`（`--weui-BRAND-120`） | 弱底色 / hover 亮档 |
| `--mpi-on-accent` | `#FFFFFF` | 主按钮上的白字 |
| `--mpi-danger` / `--mpi-warn` | `#FA5151` / `#FA9D3B`（`--weui-RED` / `--weui-ORANGE`） | 语义状态色（不算强调色） |
| `--mpi-link` | `#576B95`（`--weui-LINK`） | 链接色 |

语言：**白底卡片 + 1px 分隔线**（不再有左上 sheen）、**无衬线标题**
（不再有宋体标题栈）、**元信息用普通无衬线**（等宽只剩「代码输入框」那一处，
那是代码不是元信息）、圆角 **8px / 4px**、正文字号 **14px**（标题 16/17px）。

**唯一事实源 = `tests/t_weui_tokens.js`**：那张表同时断言
① 每一档字值 = weui 2.6.26 的官方值 ② `content.js` 与 `popup/popup.html`
两处字值**逐条相同**（parity）③ 深色主题残留已清干净 ④ 两处都带 MIT 授权
与版本钉 ⑤ 三份 UI 文件里**没有彩色 emoji**（✉ / ✅ / VS16），图标一律
`stroke="currentColor"` 的**单色 SVG**——emoji 是系统彩色渲染，落在微信绿
实心按钮上会跳色（截图里那个粉红小信封），而且各平台长相还不一样。

**为什么两处不共用一个文件**：content script 的样式必须在**挂载之前同步注入**
（见 `docs/DOM_ANALYSIS.md` §「样式注入必须在挂载之前」）——外部 CSS 要等
fetch 回来，那一刻 root 还没有 `position: relative`，面板会退化成 `static`
参与正常布局（实测 root 被撑到 385×159px）。所以两处各自内联，一致性由
单测守住（漂移会当场被抓）。

**popup 窗口宽度 = 内容宽 360px，减去纵向滚动条只剩 ~345px 可用**：
所以 body 写 `width: 360px; max-width: 100%`（跟着可用宽度收敛，内容回流
而不是被裁掉），`html` 上再兜一层 `overflow-x: hidden`——**不用固定高度硬裁
内容**。少了 `max-width` 时真机会在弹窗底部多出一条横向滚动条。

**工具条入口按钮不随主题换色**：它融在微信工具条里，与官方「导入文档」并排，
混色是其职责——那套规格（56×36 / `rgba(0,0,0,0.03)` / tooltip）原样保留，
由 verify13 ⑫-B 组逐项钉住。

面板经历的三版形态：右上角浮层 → 正文区里的大卡片 → 现在的工具条按钮。
每一版都是因为「这样不对」而改的，理由与实测数据见 `docs/DOM_ANALYSIS.md` §九点六。

**找不到按钮时**：按钮所在的容器会带 `data-mpi-mount` 属性，
取值 `extra` / `toolbar` / `inline` / `fallback` 分别表示
「挂进『导入文档』那组」「挂进工具条」「退到正文区之前」「页面开头」。
在编辑器控制台执行 `document.getElementById('mp-injector-root').getAttribute('data-mpi-mount')`
就知道实际走了哪条路。

挂载点于 2026-10-24 **在真实后台重新校准**过：

- **首选 `.media_extra_inner`**（官方「导入文档」那个 `li` 的父容器）——
  语义上「导入文档」和「排版注入」是同一类动作，放一起一眼就知道干什么；
  视觉上那一组容器是**透明**的，而 `ul.tpl_list` 自带 `rgba(0,0,0,0.03)` 底色，
  按钮的灰底叠上去会变成两层（rgb(240)），比官方的单层（rgb(247)）明显更脏。
- 挂在 `ul.media_extra_list`（而不是 `.media_extra_inner`）会**换行掉到第二行**：
  ul 是 inline-block，第一个子节点是 block 的 `.media_extra_inner`，
  root 排在它后面就换行了。所以要挂到 inner 里面。
- 这一组的宽度是**内容撑出来的**（实测 126px）。间距是算出来的：量「官方按钮
  右边缘 → 右边最近那个组」的可用空间，在 6px / 2px / 0px 里取装得下的。
  插件还会先探一下宽度，装不下就自动退到下一个候选（`ul.tpl_list`），
  免得微信改一点间距就把按钮挤到第二行、把整个工具条撑高。
- 旧类名 `.editor-toolbarbox-placeholder` 已经退化成 `position:fixed` 的
  **空占位 div**（挂上去按钮会跑到整行最左、面板跟着跑出屏幕），
  所以排在候选的**最后**。

详见 `docs/DOM_ANALYSIS.md` §「工具条定位的三层策略」。

## 六、面板的本地合规检查

往面板里粘贴 HTML 时，插件会**自己**跑一遍合规检查，结果显示在「合规检查」区块：

- **红色错误** —— 会被微信直接过滤的内容（如 `<script>`）
- **黄色提醒** —— 会被微信忽略或静默失效的写法（如顶层 svg 的 viewBox 宽与 width 属性不一致、
  SVG 里的 `id`/`class`/`href`、`<text>` 缺 `<tspan leaf="">`）

标题旁的小圆点同时变色：有问题时变红/黄，滚动到别处也能看出来。

检查对象是**你粘进来的原始 HTML**，不是净化后的结果——所以「你粘的 `<script>` 被我丢掉了」
这种信息不会丢。修复建议直接写在每条问题里。

skill 链路另有更完整的 12 项渲染层检查（`cli.js validate`）与发布前检查器
（`cli.js check`），见 [`PUBLISH_CHECK.md`](PUBLISH_CHECK.md)。

### 组件可以按中文名或编号写

`spec.json` 里的 `type` 除了英文 canonical type，还可以直接写**组件清单里的中文名**或
**编号**——渲染层自己归一化，不用先查表：

```json
{ "blocks": [
  { "type": "无缝图（深色模式高亮）", "src": "https://…", "height": 300 },
  { "type": 1, "src": "https://…", "height": 300 }
] }
```

两种写法都落到 `image-card`。清单项带的默认参数（`preset`）会被 spec 里显式写的同名
参数覆盖。清单里还没实现、或微信正文根本做不到的项会**直接报错**并给出可替代的组件，
不会产出「长得不像」的降级产物。

清单全貌见 [`component-roadmap.md`](../skill/mp-wechat-layout/references/component-roadmap.md)，
命令行 `node skill/mp-wechat-layout/cli.js roadmap`。

---

## 七、测试资产

测试已固化进仓库，不再依赖 `/tmp`：

| 位置 | 内容 |
| --- | --- |
| `tests/README.md` | 每个测试文件的覆盖点、环境准备、E2E 启动参数配方（**测试资产的唯一说明**） |
| `tests/run-unit.js` | 单元一键回归：7 个语法门 + extract + 63 个 `t_*.js` |
| `tests/harness.js` | jsdom + stub chrome API |
| `tests/extract.js` | 从 `content.js` 抽取函数源码，避免测试与实现漂移 |
| `tests/e2e/run-e2e.js` | E2E 一键回归：依次跑 20 个 suite（verify2–verify25，其中无 verify14；旧交接的 verify8/verify10 已移除）。环境不具备的 suite（如 native messaging 宿主注册不了）会输出 `RESULT: SKIPPED` 并以退出码 0 结束，计为 skipped 不计失败。verify23（小红书 / X 假发布页填入 + 发布按钮计数红线）、verify24（三平台入口）与 verify25（第三方网页调起入口）均已登记进 `SUITES` |
| `tests/e2e/verify*.js` | 真实 Chrome E2E，每个 suite 的覆盖点与断言数见 `tests/README.md` |
| `tests/e2e/certs/` | E2E 用本地 HTTPS 证书（`mkcert.sh` 可重新生成） |
| `tests/e2e/lib/fresh-editor.js` | E2E 共用件：「总是新开一个编辑器标签页」这条契约的辅助函数（找新开的那个编辑器页、轮询等注入完成、读正文区） |

首次使用先装依赖：

```bash
cd tests && npm install
```

一键回归：

```bash
cd tests && node run-unit.js
cd tests/e2e && node run-e2e.js
```

（`cd tests && npm test` 等同于 `node run-unit.js`。）

E2E 会把 `mp.weixin.qq.com` 用 `--host-resolver-rules` 指到本地 HTTPS 服务，
因此不需要真实微信账号；macOS 系统代理会劫持请求，必须带 `--no-proxy-server`。

**当前状态（2026-11-25 实跑）**：单元 72 文件全过，合计 **9278 断言**；
E2E **20 个 suite 全过，940 断言**（verify2 14 / verify3 15 / verify4 30 / verify5 21 / verify6 17 / verify7 28 / verify9 17 / verify11 29 / verify12 19 / verify13 317 / verify15 22 / verify16 11 / verify17 53 / verify18 7 / verify19 30 / verify20 38 / verify21 30 / verify23 109 / verify24 42 / verify25 91）。
逐 suite 的覆盖点见 `tests/README.md`，这里不再维护第二份副本。
> **`tests/e2e/verify22.js`（注入态交互审计 harness，未纳入 `run-e2e`）**：
> 2026-11-14 注入态交互审计的驱动脚本，33 个实例 × 2 模式（注入态 + 纯页对照态），
> 按需跑：`node tests/e2e/verify22.js`，可用环境变量 `MP_AUDIT_BLOCKS=25,27` /
> `MP_AUDIT_MODES=injected` 裁剪，`MP_AUDIT_DEBUG_DOM=1` 打开落定轮询诊断。
> 它输出 `RESULT: N passed, M failed`（口径 = 66 个实例，UNCERTAIN 计入 failed），
> 但**不**作为 `run-e2e` 的通过线，原因有三：① 全量两态实测 **46.4 分钟**
> （修掉落定判据缺陷前是 50 分钟以上还没跑完；注入态约 4 分钟、对照态约 42
> 分钟，按需跑 `MP_AUDIT_BLOCKS=33` 只要 1 分半）；② 对照态预览页同时挂着 10 来块
> `repeatCount="indefinite"` 的 SMIL + 退场后 6937×14121 的浮层盒，主线程一紧
> 就会读到动画中段（审计 H1–H4 定性为非缺陷，实测浮动在同一批 25–31 块上，
> 注入态两轮 33/33 全 PASS）；③ 它的通过依赖前置条件
> 「先把开屏浮层退场」，与 `run-e2e` 里其他 suite 的「独立可跑」语义不同。
> 耗时与稳定性达标后加进 `SUITES` 只需改一行，`RESULT:` 契约行已经写好。
> 审计报告见 `内部设计记录（未随公开导出提供）`。

## 八、已知限制

完整的微信能力边界见 [`WECHAT_LIMITS.md`](WECHAT_LIMITS.md) §五、§六；这里只列与「使用插件」直接相关的：

- 图片上传走微信内部 `filetransfer` 接口，依赖页面里的 `window.wx.data.t`（token）；微信改版需同步更新 `service-worker.js` 的 `uploadImageInMainWorld`
- **注入正文走微信官方编辑器 JSAPI**（`window.__MP_Editor_JSAPI__` 的
  `mp_editor_insert_html`），拿不到该对象时才回退 DOM 方案
  （`execCommand('insertHTML')`）。这条回退链**仍然依赖微信内部类名**
  （`.rich_media_content` / `.ProseMirror`），微信改版后 DOM 方案可能失效——
  但只要官方 jsApi 还在，主路径就不受影响。实测数据与两个接口的签名见
  [`DOM_ANALYSIS.md`](DOM_ANALYSIS.md) §四
- **三个平台都只填不发**：插件把标题 / 正文 / 图片 / 话题填进发布页就停，
  「发布」永远由用户自己点。公众号「顺手点一次保存为草稿」**只发生在 Skill 预览页
  浮动按钮那个入口**（`plugin/page/bridge.js` → `mpImport` 带 `saveDraft:true`，
  见 `t_save_draft.js` 的黑名单）；Agent push、popup 快速注入、拖稿这三条路都是
  「填入正文即停」，不自动存草稿。
- **平台上限不静默截断**：小红书标题 20 字 / 正文 1000 字、X 正文 280 字、
  图片 18 / 4 张。超限时原样填入 + 面板与 notes 明确提示「需你精简或拆条」。
- **X 没有标题字段**：`--title` 折进正文首行，不会另开标题。
- **小红书 / X 的登录态由发布页自己判**：没登录会跳登录页，插件不猜也不拦在
  开页之前（SW 只为公众号取 token，因为它的编辑器页少了 token 会跳「请重新登录」）。
- **小红书 / X 的 DOM 会变**：填入依赖发布页的标题框 / 正文编辑区 / 图片文件输入 /
  话题联想下拉（**X 例外**：正文由官方 Web Intent 预填、内容脚本只回读校验，话题也
  不再点联想下拉，所以 X 那边真正依赖的只剩发布框回读与文件输入），平台改版后要同步
  `content-xhs.js` / `content-x.js`
  （调研记录见 `docs/XHS_DOM_ANALYSIS.md`、`docs/X_DOM_ANALYSIS.md`）。
- **`cli.js push` 的 `--platform` 只到 wechat / xhs**：那是排版 Skill 的旧入口，
  **不许被扩成三平台**（`t_pubkit_skill.js` 钉住 `SUPPORTED_PLATFORMS` 仍是
  `wechat,xhs`）；要发 X 用 `skill/pubkit/cli.js publish --platform x`。
- **微信封面未接入**：规则引擎只做「封面缺失」记录与首图回退，「设置封面」面板的
  DOM 调研未完成（需真实后台登录态），所以 `payload.cover` 目前只影响侧边栏缩略，
  不会替用户设封面
- **全链路 E2E（verify20）的注册路由分平台**：
  - **macOS**：先用 `--load-extension` 起 Chrome for Testing，把宿主 manifest 写进
    **本次启动的 user-data-dir** 内的 `NativeMessagingHosts`（profile 内注册）再指向
    真宿主；连不上时**回落**两个用户级候选目录（`Chrome for Testing` 与 `Chrome` 的
    `NativeMessagingHosts`，写前备份、退出恢复，命中后重启浏览器）；两种路由都不通
    才整组 SKIP 并注明原因。
  - **Windows**：profile 内注册**不生效**（Windows 只认注册表），所以改成往注册表
    写 `HKCU\Software\Chromium\NativeMessagingHosts\com.pubkit.agent`
    （实测 Chrome for Testing 优先读这个根），连不上再试
    `HKCU\Software\Google\Chrome\NativeMessagingHosts`、最后换**稳定版 Chrome**
    （品牌版 137+ 不再支持 `--load-extension`，改用 CDP `Extensions.loadUnpacked`
    装扩展）兜底；每换一次注册表根就重启一次浏览器（manifest 只在启动时读）。
    注册表是**用户级全局**的：写前备份旧值、退出时恢复/删除，SIGINT 也会清理。
    全都不通才整组 SKIP 并**列出已试过的键**与手动排查步骤。
  - 链路是真的，但注册方式与真机不同——自动化跑法不代表用户机器上的注册结果
- [`DOM_ANALYSIS.md`](DOM_ANALYSIS.md)（历史记录）第十节仍有 5 项**待调研**（图片上传按钮 DOM / 上传 XHR 参数 / 草稿保存 API / 发布按钮流程 / 历史版本）：均需真实微信账号登录后才能观察，**不在插件职责范围内**，当前实现未依赖它们
- SVG 潜规则（`width="100%"`/`max-width`/负 `margin-left`/`position` 无 flex/`width` 动画 + `repeatCount="indefinite"）只做**警告**，不自动改写：改写会破坏作者意图，且 `width="100%"` 没有等价像素写法
- **E2E 全绿 ≠ 微信里一定对**：本机 Chrome 与真机工具链用的 Quetta（Blink）都不是微信 X5。定稿前必须注入编辑器 → 人工点「预览」→ 手机微信确认
- 仓库交付 `plugin/`、`skill/`、`shared/`、`tests/`、`docs/`、`tools/`、`立项调研资料：` 七部分。其中 `skill/`（Agent 排版生成侧）与 `shared/wechat-limits.json`（白名单唯一真相源）为重构新增；文档旧版曾称 `skill/` 等是「已清理的空目录」，经 `git log --all` 核实这些目录从未存在于任何提交，该表述已作废
- 仓库已 `git init` 并纳入版本管理

## 九、手动验收清单（真机 Chrome）

自动化（单测 + E2E）覆盖不到的三类事，按本节在**真机 Chrome** 逐条过。
前置：仓库已 `git clone`、`cd tests && npm install` 装过依赖、本机有 Node。

### 9.1 register 实跑 → push 一篇（新协议主链路）

前置：Chrome 已加载 `<仓库根>/plugin` 的扩展；**同一浏览器登录过公众号后台**并开着
任一 `mp.weixin.qq.com` 页面（编辑器 URL 的 token 从这里取）；已按第一节打开
「允许访问 file 网址」。

1. **抄扩展 ID**：`chrome://extensions` → 本扩展卡片上的 `ID: …`（32 位小写字母）。
2. **实跑注册**（用户级注册，真机 Chrome 生效）：

   ```bash
   bash agent/register.sh --extension-id <上面抄到的 ID>
   ```

   预期：打印 `node:` / `host:` / `hosts dir:` / `extension:` / `detected:` 几行 +
   每个命中浏览器的「已写入 …/hosts/pubkit-host-<id>.sh」与
   「已写入 …/com.pubkit.agent.json」+ 「注册完成（N 个浏览器）。重启浏览器后生效。」
   可以先 `bash agent/register.sh --extension-id <id> --dry-run` 看会写什么。

   **Windows 上换成 `.cmd` + 注册表**：预期打印 `platform: Windows（注册表注册 +
   .cmd shim）`、`detected: chrome ← …` 与「已写入 …/hosts/pubkit-host-chrome.cmd」、
   「已注册 HKCU\Software\…\NativeMessagingHosts\com.pubkit.agent = …」，
   最后提示「**必须完全退出浏览器再重新打开**」。
   核对注册表：
   `reg query "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.pubkit.agent" /ve`
   （Chrome for Testing 读的是 `HKCU\Software\Chromium\NativeMessagingHosts`）。
3. **重启浏览器**（Windows 上要**完全退出**：关掉所有窗口，必要时结束
   `chrome.exe` / `msedge.exe` 进程），点扩展图标 → popup「稿件文件」区状态位显示
   **`已连接（SW 0.6.0-editor-op）`**。显示「未连接（未注册宿主）」→ 回第 2 步
   核对扩展 ID 与浏览器目录。
4. **push 一篇**：用仓库样例 `skill/mp-wechat-layout/examples/gallery.json`：

   ```bash
   S=skill/mp-wechat-layout
   node $S/cli.js build $S/examples/gallery.json -o /tmp/pubkit-accept/article.html
   node $S/cli.js push /tmp/pubkit-accept/article.html
   ```

   预期终端三行：spool 文件绝对路径（`…/<id>-wechat.json`）、标题与图片数、
   「宿主会把稿件转发给浏览器插件，收到 ack 后删除该文件」。退出码 0。
5. **后台脚本自动打开编辑器**：预期 SW **新开一个**公众号编辑器标签页
   （URL 带 `token=`），页面加载后工具条出现 ✦ 排版注入按钮、面板自动展开；
   **你原来开着的 mp 页面一点没动**。
6. **徽标**：扩展图标角标显示 **1**（未填入稿件数）。
7. **预览卡 + 自动填入**：新页侧边栏最上面出现「稿件预览」卡——封面缩略（有封面时）、
   标题、标签、图片 N 张、notes；正文区**自动出现标题与内容**（缺省 `autoInject:true`）。
8. **手动路径**：只有 payload 显式 `autoInject:false` 时，正文区才保持占位符、等用户
   点卡片上的「一键填入」；点后正文出现标题与内容，卡片同一张卡内切
   **「已填入，待发布」**且按钮禁用；badge 清零。
9. **发布前停下**：编辑器里**没有**被自动点开的「发表」按钮或群发确认框——
   插件只填不发布，最后一步由用户自己点。
10. **spool 被消费**：`ls ~/.pubkit/spool/` 里那个 `<id>-wechat.json` 已被删除
    （ack 才删），`assets/<id>/` 保留。

### 9.2 popup 拖拽真机验收 8 步

前置：Chrome 已加载 `plugin/` 目录的扩展；同一浏览器登录过公众号后台并开着任一
`mp.weixin.qq.com` 页面——编辑器 URL 要从这里取 token。

1. **未注册宿主**：不跑 `agent/register.sh`，点扩展图标 → 「稿件文件」区状态位显示
   「未连接（未注册宿主）」。
2. **注册宿主**：`bash agent/register.sh` + 重启浏览器 → 状态位显示
   「已连接（SW 0.6.0-editor-op）」。
3. **拖 v2 JSON**（`node skill/mp-wechat-layout/cli.js push <文章.html>` 的 spool
   产物）：popup 显示「已打开编辑器，内容会自动填入」；**新开**的编辑器页
   右侧出现 draft 预览卡（封面/标题/标签/图片计数），badge 显示 1；
   **原来开着的编辑器页未被改动**。
4. **拖外部导出的裸 HTML**（src 形如 `file:///abs/a.png`）：同上；本地图被 SW 直取
   换成 dataURL（**无需**手动上传本地图——file:// 短路的真机表现）；若
   chrome://extensions 的「允许访问 file 网址」没开，该图会从正文移除，预览卡 notes 显示
   「图片获取失败: file:///abs/a.png（检查 chrome://extensions 的「允许访问 file 网址」或改用拖拽）」。
5. **未登录态**（全新 profile，无任何 mp 页面）：拖入稿件 →
   「⚠️ 请先登录公众号后台…」，且**没有**开出空编辑器页。
6. **失败可见性**：未登录时拖一篇 `platform:'douyin'`（未接入的平台）的 v2 JSON
   → badge `!` + popup 状态区显示服务端返回的 detail（「尚未接入的平台：douyin
   （当前支持 wechat / xhs / x）」）；随后登录并成功拖一篇 → 台账消失、badge 变 1。
7. **拖到拖放区之外**（如 popup 头部）：popup 不导航成文件查看器，UI 还在。
8. **「或点击选择文件」**：点拖放区弹出文件选择器，选 .html/.json 与拖入行为一致。

### 9.2b 三平台入口真机验收（bridge / popup 的平台选择）

自动化覆盖见 `tests/e2e/verify24.js`（三个域名全指本地假服务器，**不登录、
不发布、不访问真实平台**）。真机上按下面几条过：

1. **预览页选择器**：打开 Skill 产物页，右下角浮动按钮上方有微信 / 小红书 / X
   三个小按钮，默认微信填绿；点小红书 → 主按钮变「导入到小红书发布页」。
2. **小红书只填不发**：点主按钮 → 新开小红书发布页，标题 / 正文 / 图片 / 话题
   被填好；**页面上的「发布」按钮一次都没被点**。
3. **X 同理**：点 X → 新开 `x.com/intent/post?text=…&hashtags=…`，X 自己把正文与
   `#话题` 预填进发布框，插件只校验不写入；没有标题字段、也不点发布。
4. **切回微信**：点微信 → 主按钮变回「导入到公众号编辑器」，点它开的是**带 token**
   的公众号编辑器页，正文填入后会自动保存草稿。
5. **popup 打开发布页**：popup 最上面选小红书 → 点「打开发布页」→ 开小红书发布页
   （已开着的同名页只聚焦，不重复开）。
6. **popup 拖裸 HTML**：保持选中小红书，把一个 `.html` 拖进「稿件文件」区 →
   走小红书链路（platform 随 payload 走），回执文案点名小红书。

### 9.3 真机观感（weui 视觉语言）

E2E 量的是 computed style（令牌/圆角/边框），「好不好看」只能人眼确认：

1. 在公众号编辑器页展开面板：看**白底面板与微信白底编辑器并存**是否协调
   （面板是浮层，靠 1px 分隔线 + 轻投影与页面分开）。
2. **分隔线**：区块之间是 1px `rgba(0,0,0,.1)` 分隔线而非一块块底色卡片。
3. **标题**：面板标题的无衬线字形，与微信编辑器旁边的观感。
4. **主按钮**：品牌绿 `#07C160` 实心 + 白字，hover/按下的反馈。
5. **输入框**：浅灰底 `#F7F7F7` + 8px 圆角，focus 圈是微信绿。
6. **窄视口**：把编辑器窗口拉到 ~700px 宽，面板仍被钳制在视口内、不溢出。
7. **扩展弹窗**（点扩展图标打开）：页面底是灰 `#EDEDED` + 白色分组卡、
   主按钮是微信绿实心 + **白字 + 单色信封图标**（不是彩色 emoji），
   **底部没有横向滚动条**（只有右侧一条纵向滚动条）。
8. **图标一致性**：面板与弹窗的图标都是**单色**描边 SVG，跟按钮文字同色，
   没有任何彩色 emoji 混进来。

---

组件与边界见 [`COMPONENT_SPEC.md`](COMPONENT_SPEC.md) 与
[`WECHAT_LIMITS.md`](WECHAT_LIMITS.md)。协议全文见 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md)。
skill 侧上手命令见仓库根 `README.md` 的「5 分钟上手」。

---

> **公开导出说明**：上面的「72 文件 / 9278 断言」是**源仓库全量**基线；本仓库
> 不含 `t_skill_components.js` 与 `t_tokens_guard.js`，单测文件数会少 **2** 个、
> 断言数会少 **900** 条。请以本仓库 `cd tests && node run-unit.js` 的末行为准。
> E2E 的 `verify20` 在未注册 native messaging 宿主的环境会 SKIP，不计失败；
> 上面的 20/940 是全环境实跑值。
