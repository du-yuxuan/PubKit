# PubKit — 安装、使用与验收指引

> Chrome / Chromium 扩展（MV3）。PubKit 把一份**自包含 HTML** 填进三个平台的发布页：
> 微信公众号编辑器、小红书创作服务平台、X 发布框。**只填不发**——发布按钮永远由用户自己点。
>
> 本文只讲 PubKit 自己的安装与使用。PubKit 不负责生成排版；任何能产出
> 自包含 HTML 的工具都可以接上它。需要公众号 SVG 交互排版时，使用外部可选上游
> **mpdesign**（原 mp-wechat-layout，不在本仓库）。
>
> 协议全文见 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md)；第三方网页 / 本地软件接入见
> [`INTEGRATION.md`](INTEGRATION.md)。本文写「怎么装、怎么用、怎么验收」。

## 一、安装与注册（只需一次）

### 1. 加载浏览器扩展（必须）

需要 Chrome 或 Chromium 系浏览器（Chrome / Edge / Brave / Chromium 等）。
扩展目录就是本仓库的 `plugin/`，无需构建。

1. 打开 `chrome://extensions/`。
2. 打开右上角的「开发者模式 / Developer mode」。
3. 点「加载已解压的扩展程序 / Load unpacked」，选择 `<仓库根>/plugin`。
4. 如果稿件里带本地图片，在扩展卡片上打开「允许访问 file 网址 / Allow access to file URLs」。

> 扩展 ID 由加载目录的绝对路径派生。移动或重命名 `plugin/` 后 ID 会变；
> 如果注册过 native messaging 宿主，需要重新注册。

### 2. 注册 native messaging 宿主（可选）

只有当你希望 Agent / 命令行通过 `~/.pubkit/spool/` 投递稿件时才需要：

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

- 扩展 ID 在 `chrome://extensions/` 的扩展卡片上可以看到。
- 想先看会写什么：加 `--dry-run`。
- Windows 上脚本自动改用「注册表 + `.cmd` shim」；注册完**完全退出浏览器再重新打开**。
- 换机器 / 换 Node 版本 / 挪动仓库后重跑一次。
- 卸载：`bash agent/register.sh --unregister`。细节见 [`agent/README.md`](../agent/README.md)。

不想注册宿主也可以：把稿件 JSON 或裸 HTML 文件拖进 popup，走同一条投递路由。

### 3. 安装投递 Skill（可选）

只装一个 Skill：把 `skill/pubkit/` 整个目录放到 `<Skill 根目录>/pubkit/`。
它是自包含的，不依赖其它 Skill：

```text
<Skill 根目录>/
└─ pubkit/          ← 投递编排
```

装好后可以让 Agent 调它，也可以直接用命令行：

```bash
node skill/pubkit/cli.js publish article.html --platform wechat
```

命令与旗标的完整说明见 [`skill/pubkit/SKILL.md`](../skill/pubkit/SKILL.md)。

### 4. 外部可选上游：mpdesign

公众号 SVG 交互排版由 **mpdesign**（原 mp-wechat-layout，独立产品）负责，
不随 PubKit 安装，也不在发布 zip 里。需要时从 mpdesign 的独立仓库自行安装，
把它生成的自包含 HTML 交给 PubKit 投递：

```bash
node skill/pubkit/cli.js publish out/article.html --platform wechat
```

### 5. 本地图片必读：file:// 授权

稿件里的本地图片是**绝对路径**，由扩展直接 `fetch('file:///…')`。
浏览器默认禁止扩展读 `file://` 网址，所以要授权一次：

`chrome://extensions/` → 找到本扩展 → 打开**允许访问 file 网址**。

没开的话本地图会取失败：该 `<img>` 从正文移除，预览卡 notes 记明原因与解法
（「检查 chrome://extensions 的「允许访问 file 网址」或改用拖拽」）——不静默丢图。
远程图（http(s)）不受影响。

**用 `file://` 打开兼容预览页时也要开这个开关**：`plugin/page/bridge.js` 是
content script，浏览器默认不把它注入 `file://` 页面。没开时预览页里不会出现
「导入到公众号编辑器」按钮；开了之后刷新页面即可（不需要重装扩展）。

## 二、四个入口

### 入口一：popup 快速注入

1. 点浏览器工具栏里的 PubKit 图标。
2. 在「目标平台」里选微信公众号 / 小红书 / X。
3. 在「快速注入」里粘贴 HTML（可选填标题），点「注入到编辑器」。
4. PubKit 会打开对应发布页并把内容填进去。检查后自己点发布。

公众号保留 HTML 排版；小红书与 X 自动转纯文本。

### 入口二：拖拽稿件文件

把 `.json`（spool v2 稿件）或 `.html` 文件拖进 popup 的「稿件文件」区。

- 拖入 v2 JSON：稿件自带哪个平台就投哪个平台，一个字段不改。
- 拖入裸 HTML / 坏 JSON / 非 v2 JSON：包装成 v2 稿件，平台取 popup 顶部选中的那个。
- 拖到拖放区之外会被拦掉，不会把 popup 导航成文件查看器。
- 宿主没注册时，这条拖拽路径就是兜底。

### 入口三：兼容预览页浮动按钮

在浏览器里打开**兼容预览页**（例如 mpdesign 等工具生成的自包含 HTML 页面），
页面右下角会出现浮动按钮与平台选择器（默认微信公众号）。点一下即可把标题与正文
送进对应发布页：

- 公众号：走扩展既有的导入路由，并在正文注入成功后保存一次草稿；
- 小红书 / X：只填不发，不碰草稿。

普通网页（包括公众号后台）不会出现这个按钮。检测只认渲染层同时存在的
`#pv-preview` 与 `#pv-zoom-inner` 结构；换成别的排版工具，只要产出页带这两个标记
也能用。兼容预览页需要满足的正文边界与标题约定见
[`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) 第八·1 节。

### 入口四：第三方网页 / 本地软件接入

第三方网页或本地软件可以通过扩展的 `pubkit:deliver` 消息投递 v2 稿件。
默认拒绝一切来源；用户必须先在 popup 的「外部网页调起」区手动把 origin
（精确 origin 或 `*.域名` 通配）加入白名单。

- 消息 schema、错误码与安全边界见 [`INTEGRATION.md`](INTEGRATION.md)。
- 第三方只能投递，不能发布、不能读取扩展状态。
- 白名单为空时返回 `origin_not_allowed`，不打开页面、不写稿件槽。

## 三、三平台流程

| 平台 | 填入方式 | 标题上限 | 正文上限 | 图片数 | 话题 | 发布由谁点 |
| --- | --- | --- | --- | --- | --- | --- |
| 微信公众号 | 新开编辑器页，按 HTML 原文填入（**自动存草稿仅兼容预览页浮动按钮那个入口**） | 64 字 | 不限 | 素材库（本地图不转 Base64 直传） | 不支持 | 你自己 |
| 小红书 | 打开发布页，按图文结构分别填标题 / 正文 / 图片 / 话题 | 20 字 | 1000 字 | 18 张 | 写在正文里 | 你自己 |
| X | **用 Web Intent 打开发布框，X 自己预填正文与 `#话题`，插件只回读校验**（无标题字段，标题折进正文首行） | 0（无标题字段） | 280 字 | 4 张 | 进 intent URL 的 `hashtags` 参数，由 X 展开成正文末尾的 `#话题` | 你自己 |

事实来源是 `plugin/background/platform-adapters.js` 那张平台表（唯一真相源）；
Skill 侧（`skill/pubkit/lib/platforms.js`）、popup、bridge 都只是**只读镜像**，
两边由 `tests/t_pubkit_skill.js` 逐条比对，改一边不改另一边立刻红。

**超限绝不静默截断**：标题 / 正文超平台上限时原样填入，面板与 notes 明确提示
「超长，需你精简或拆条」——静默截断会让用户以为全文发出去了。

**X 没有标题字段**：给了 `--title` 会折进正文首行，不另开标题。

## 四、Agent / 命令行投递（可选）

不装 Agent 也能用上面四个入口；需要批量或自动化时，走 spool：

```
① node skill/pubkit/cli.js publish out/article.html --platform wechat
        ↓  ~/.pubkit/spool/<id>-wechat.json（+ assets/，零 Base64）
② 宿主把稿件转发给扩展
        ↓
③ 扩展按平台打开发布页
        ↓
④ 预览卡出现；缺省自动填入正文，显式 autoInject:false 时等用户点「一键填入」
        ↓
⑤ 用户自己在发布页点「发布」——插件只填不发
```

- `publish` 支持 `--spec`、`--title`、`--tags`、`--cover`、`--browser` 等旗标；
  平台别名都认：`mp` / `wechat`、`小红书` / `rednote` / `xiaohongshu`、
  `twitter` / `x.com`。
- `node skill/pubkit/cli.js status` 看 spool 里还剩哪些稿、回执到哪一步；
- `node skill/pubkit/cli.js doctor` 看宿主注册与 spool 可写性（**只读检查，不改注册**）。
- 多浏览器环境用 `--browser <id>` 定向；`doctor` / `status` 会列出可用的浏览器 slug。

### 回执：`acked` / `injected` / `inject_failed`

`~/.pubkit/spool/` 里的文件被删**不等于**正文已经进了编辑器。扩展在
「开页 + 写产物槽成功」时就回 ack；正文注入结果另发 `result`，宿主写在
`~/.pubkit/receipts/<id>.json`（另存 `last-receipt.json`）：

| `state` | 含义 |
| --- | --- |
| `acked` | 扩展已受理并打开页面 / 写入产物槽；正文注入尚未回报 |
| `injected` | 内容脚本已把正文写进发布页（成功） |
| `inject_failed` | 注入失败；原因在回执的 `detail` 里，稿件槽保留可重试 |

**判断一次投递成没成，看回执，不要看 spool 文件在不在。**

## 五、常见故障自查

| 现象 | 处理 |
| --- | --- |
| popup 显示「未连接（未注册宿主）」 | 跑 `bash agent/register.sh --extension-id <扩展 ID>`，然后重启浏览器；没连上之前先用拖拽兜底。 |
| 回执 `acked` 但一直没到 `injected` | 看 `~/.pubkit/receipts/last-receipt.json` 的 `detail`；确认目标平台的发布页已登录。 |
| 回执 `inject_failed` | 按 `detail` 处理；稿件槽保留，修正后可重试。 |
| 提示「请先登录公众号后台」 | 插件不会打开空编辑器页。在同一浏览器里打开一次 `mp.weixin.qq.com`（后台主页即可）再投。 |
| 平台未接入（`unsupported_platform`） | 只支持 `wechat` / `xhs` / `x`。改 `--platform` 或 spool JSON 里的 `platform`；稿件会留在 spool 里（未 ack），改正后自动补发。 |
| 图片获取失败 / 本地图不见 | 去 `chrome://extensions` 打开「允许访问 file 网址」；该图会从正文移除并在预览卡 notes 说明，不会留破图。 |
| 兼容预览页没有浮动按钮 | 确认 `#pv-preview` 与 `#pv-zoom-inner` 同时存在；`file://` 页面需要 file 访问权限；改过插件后在扩展管理页重新加载并刷新页面。 |
| 小红书 / X 发布页开了但内容为空 | 发布页可能跳了登录页。在同一浏览器登录该平台再投一次。 |
| 正文超平台上限 | 原样填入并提示，不静默截断；手动精简或拆条。 |
| 拖入坏 JSON | popup 会当裸 HTML 包装后送入（标题 / 封面 / 标签走默认推导）；要按 v2 字段送入请使用 `publish` 的产物。 |

更多与实现逐字一致的提示见 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) 第九节。

## 六、已知限制

- 尚未上架 Chrome Web Store，只能用开发者模式加载。
- 平台 DOM 会变：填入依赖各平台发布页结构。公众号优先走官方编辑器 JSAPI，
  取不到时回退 DOM；小红书 / X 依赖发布页的标题框 / 正文编辑区 / 图片文件输入 /
  话题 chip。平台改版后需更新 content script。
- X 的正文由官方 Web Intent 预填，插件只回读校验；字数提示是保守下限，与 X 的
  计数口径（URL / CJK / emoji）可能不同。
- 小红书话题面板部分 DOM 来自 bundle 推断，真机未完全复核；失败会写进 notes。
- 登录态由平台页面自己判定：没登录会跳登录页，插件不接管登录，也不保存密码。
- 仅支持 Chromium 系浏览器；Firefox / Safari 未适配。
- 公众号封面设置尚未接入：`cover` 目前只影响预览卡缩略图。
- **E2E 全绿 ≠ 微信里一定对**：本机 Chrome 不是微信 X5。定稿前在编辑器里点「预览」，
  用手机微信确认排版、交互与图片。
- 需要公众号 SVG 交互排版时，请单独安装 mpdesign；PubKit 只负责投递。

## 七、测试与验收

测试资产的完整说明见 [`tests/README.md`](../tests/README.md)。

```bash
cd tests && npm install
cd tests && node run-unit.js      # 单元
cd tests && node e2e/run-e2e.js   # 真实 Chrome E2E（不需要真实平台账号）
```

E2E 会起本地 HTTPS 服务，用 `--host-resolver-rules` 把平台域名指到 `127.0.0.1`；
证书需按 `tests/README.md` 的说明先生成。测试基线以两条命令末行的
`ASSERTIONS:` 为准，本文不复制数字。

### 7.1 手动验收：register 实跑 → publish 一篇

前置：Chrome 已加载 `plugin/`；同一浏览器登录过公众号后台并开着任一
`mp.weixin.qq.com` 页面（编辑器 URL 的 token 从这里取）；已打开 file 访问权限。

1. **抄扩展 ID**：`chrome://extensions` → 本扩展卡片上的 `ID: …`。
2. **实跑注册**：`bash agent/register.sh --extension-id <ID>`。
   预期打印已写入的宿主脚本与 manifest；Windows 上另打印注册表键。
3. **重启浏览器**：popup「稿件文件」区显示「已连接（…）」。
4. **投一篇**：

   ```bash
   node skill/pubkit/cli.js publish out/article.html --platform wechat
   ```

   终端打印 spool 文件绝对路径、标题与图片数；退出码 0。
5. **后台脚本自动打开编辑器**：SW 新开一个带 token 的公众号编辑器标签页；
   原来的 mp 页面一点不动；徽标显示未填入稿件数。
6. **预览卡 + 自动填入**：新页出现「稿件预览」卡；缺省自动填入正文，卡片切
   「已填入，待发布」。显式 `autoInject:false` 时停在预览，点「一键填入」后才写。
7. **发布前停下**：插件不会点「发表 / 群发 / 发布 / Post」。
8. **看回执**：`~/.pubkit/receipts/<id>.json` 的 `state` 为 `injected`；
   spool 里的稿件已删除，`assets/<id>/` 保留。

### 7.2 手动验收：popup 拖拽

1. 不注册宿主时，popup 显示「未连接（未注册宿主）」。
2. 注册并重启浏览器后，状态位显示已连接。
3. 拖入 `publish` 产出的 v2 JSON：popup 提示已打开对应发布页；新页出现预览卡；
   原编辑器页未被改动。
4. 拖入裸 HTML：本地图按 file:// 授权情况处理；未授权时该图被移除并在 notes 说明。
5. 未登录时拖入：提示先登录，且不打开空编辑器页。
6. 拖入未接入平台的 v2 JSON：badge `!` + popup 显示服务端 detail。
7. 拖到拖放区之外：popup 不导航成文件查看器。
8. 点「或点击选择文件」：选 `.html` / `.json` 与拖入行为一致。

### 7.3 手动验收：兼容预览页与三平台入口

1. 打开兼容预览页：右下角出现浮动按钮与平台选择器（默认微信公众号）。
2. 选小红书 → 主按钮变「导入到小红书发布页」；点击后打开小红书发布页并填入，
   **发布按钮一次都没被点**。
3. 选 X → 打开 `x.com/intent/post?text=…&hashtags=…`，X 自己预填正文与话题；
   插件只回读校验。
4. 切回微信 → 打开带 token 的公众号编辑器页，正文填入后自动保存一次草稿。
5. popup「打开发布页」与拖入裸 HTML 都按当前选中的平台路由。

### 7.4 手动验收：第三方网页接入

1. popup 白名单为空时，第三方页面投递返回 `origin_not_allowed`，不开页、不写槽。
2. 加入精确 origin 或 `*.域名` 后，第三方 `pubkit:deliver` 能投递并打开发布页。
3. 通配不匹配 apex，也拒绝 `example.com.evil.com` / `evil.com/?x=example.com` 等绕过串。
4. 全程发布按钮点击计数为 0。

---

协议全文见 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md)；第三方接入见
[`INTEGRATION.md`](INTEGRATION.md)；平台 DOM 记录见
[`WECHAT_DOM_ANALYSIS.md`](WECHAT_DOM_ANALYSIS.md)、
[`XHS_DOM_ANALYSIS.md`](XHS_DOM_ANALYSIS.md)、
[`X_DOM_ANALYSIS.md`](X_DOM_ANALYSIS.md)。
