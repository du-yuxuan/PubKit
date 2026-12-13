# 接入你自己的工具

PubKit 是本地多平台内容投递与填入工具：把单份自包含 HTML 按平台规范解析、处理素材并映射到微信公众号、小红书、X 发布编辑器。

本文只讲本地 CLI / 脚本接入；第三方网页接入请看 INTEGRATION.md。

只填不发；超限只提示，不静默截断；不保存账号、密码、Cookie、token；扩展必须你手动加载；不代登录。

本文适合谁：要把自己的 Agent、脚本、网页或 CMS 接到 PubKit 的开发者。

读完你会做什么：选一条路径、跑通最小示例、按字段表核对载荷、按错误码排查、按验收清单确认结果。

先记住六个词：扩展（也叫插件）是加载进浏览器的 PubKit 页面桥；宿主是扫描 spool 的本地进程；Skill 是给 Agent 的投递命令集；spool 是稿件队列；回执记录注入结果；发布页是平台里真正点发布按钮的页面。

> 这份文档是**导航**，不是第二套协议：它只回答「我的工具该走哪条路、看哪份文档」。
> 字段、帧格式、错误码、平台上限的权威定义在
> [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) 与 [`INTEGRATION.md`](INTEGRATION.md)。
> 三平台**只填不发**：发布按钮永远由你在发布页上点。

你会得到什么：四条路径的入口与必读文档。

前提：先按工具类型选一条，不要混用。

| 你的工具 | 走哪条路 | 从哪读起 |
| --- | --- | --- |
| Agent（Claude Code / 其它 Agent） | 安装 `skill/pubkit`，让 Agent 调 `publish` | [`AGENT_SETUP.md`](AGENT_SETUP.md)；本文「由 Agent 开始」；[`../skill/pubkit/SKILL.md`](../skill/pubkit/SKILL.md) |
| 本地 CLI / 脚本 | 直接调用 `node skill/pubkit/cli.js publish`，或按 v2 约定写 spool | 本文「从 CLI / 脚本接入」；[`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) |
| 自己的网页 / 桌面工具 | 网页用 `chrome.runtime.sendMessage` 发 `pubkit:deliver`；本地软件写 spool | 本文「从网页 / 桌面工具接入」；[`INTEGRATION.md`](INTEGRATION.md) |
| CMS / 排版工具 | 产出一份自包含 HTML，交给 `publish` 或插件 | 本文「从 CMS / 排版工具接入」；[`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) |

一张图看清所有路径：

你会得到什么：每条路径的终点。

前提：路径可以不同，终点必须相同。

```
Agent / CLI / 脚本 ──publish──→ ~/.pubkit/spool/*.json ──宿主──→ 扩展 ──→ 发布页
CMS / 排版工具 ──自包含 HTML──→ publish（或拖拽 / 预览页按钮）──→ 同上
自己的网页 ──pubkit:deliver──→ 扩展 ──→ 发布页
```

所有路径最终都停在同一个地方：**内容填好，发布由人点**。

最小示例按三条主路径组织：Agent、CLI、网页。CMS 示例放在最后，用它生成前三条路径需要的 HTML。

> 想让 Agent 自己完成安装：把 [AGENT_SETUP.md](AGENT_SETUP.md) 的 raw URL 或本地路径
> 交给它；里面有分步命令、停止条件与完成判据。

---

## 由 Agent 开始

你会得到什么：Agent 用 Skill 完成一次投递。

前提：Agent 能执行 bash 命令；扩展已由你手动加载；宿主已注册。扩展必须由你手动加载到浏览器，程序不能代劳。

### 1. 装齐三件套

你会得到什么：完整包解压后的四个目录。

前提：下载并解压完整包。

完整包（`PubKit-0.5.0-complete.zip`）解压后：

| 目录 | 作用 |
| --- | --- |
| `extension/` | 浏览器扩展。在 `chrome://extensions` 用「加载已解压的扩展程序」加载。 |
| `agent/` | native messaging 宿主与注册脚本。让 Agent / CLI 能把稿件交给扩展。 |
| `skill/pubkit/` | 投递 Skill。整个目录放进 Skill 根目录，目录名保持 `pubkit`。 |
| `docs/` | 协议、接入与平台文档。 |

只用 popup / 拖拽 / 预览页按钮时不需要宿主；用 Agent 或 CLI 才需要。

### 2. 注册宿主（每台机器一次）

你会得到什么：Agent / CLI 与浏览器扩展之间的通道。

前提：扩展卡片上的扩展 ID 已抄好。

先在 `chrome://extensions` 抄下扩展卡片上的 32 位扩展 ID，然后在完整包根目录运行：

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

- Windows 在 Git Bash 里跑，脚本会自动改走注册表 + `.cmd` shim。
- 注册后**完全退出浏览器再重新打开**（Chrome 会留在后台）。
- 想先看会写什么：加 `--dry-run`。
- 换机器、换 Node 版本或挪动仓库后要重跑一次。

### 3. 体检

你会得到什么：宿主注册、spool 可写、回执目录的检查结果。

前提：命令在完整包根目录执行。

```bash
node skill/pubkit/cli.js doctor
```

`doctor` 是**只读**检查：宿主注册没、spool 目录能不能写、回执目录在不在。它不会替你注册，
退出码 `1` 表示有待处理项。

### 4. 投递

你会得到什么：一份写进 spool 的稿件。

前提：正文 HTML 已准备好。

```bash
node skill/pubkit/cli.js publish out/article.html --platform wechat
node skill/pubkit/cli.js publish out/article.html --platform xhs \
  --title "标题（≤20 字）" --tags "效率,工具" --cover cover.png
node skill/pubkit/cli.js publish --spec spec.json --platform x
```

`publish` 组装 spool v2 稿件并原子写入 `~/.pubkit/spool/`；宿主扫到后转给扩展，扩展按平台
打开发布页并填入标题 / 正文 / 图片 / 话题。**停在这里**——发布由你在页面上自己点。

### 5. 给 Agent 的指令示例

你会得到什么：一条可以直接发给 Agent 的指令。

前提：Agent 已装好 Skill 与宿主。

> 把 `out/article.html` 投到小红书，标题不超过 20 字，话题「效率工具」。只填不发，投完把回执告诉我。

Agent 侧要做的是：

1. 选对平台（`--platform`，或让产物页的 `<meta name="pubkit-platform">` 决定缺省值）；
2. 调 `publish`，拿退出码（`0` 成功 / `1` 用法或文件错误 / `2` 稿件级错误）；
3. 用 `status` 与回执确认到哪一步，不要把「已开页」说成「已填入」。

### 6. 回执怎么读

你会得到什么：区分「已受理」和「正文已填入」的判据。

前提：宿主已注册，回执目录可读。

```bash
node skill/pubkit/cli.js status
```

| 位置 / 状态 | 含义 |
| --- | --- |
| `~/.pubkit/spool/<id>-<platform>.json` | 稿件还在等宿主；不代表失败，也不代表成功。 |
| `~/.pubkit/receipts/<id>.json` 的 `acked` | 扩展已受理并开页。**不等于正文已注入。** |
| 同一份回执的 `injected` | 正文真的填进发布页了。 |
| 同一份回执的 `inject_failed` | 填入失败，`detail` 里有原因。 |

判断成没成看回执，不要看 spool 文件在不在。宿主没注册时没有回执，只能让你在发布页上确认。

---

## 从 CLI / 脚本接入

你会得到什么：不依赖 Agent 的命令行接入方式。

前提：本机有 Node；命令在完整包根目录执行。

### 最省事的做法：调用现成 CLI

你会得到什么：投递、状态、体检三类命令。

前提：正文 HTML 已准备好。

```bash
# 投递一篇 HTML
node skill/pubkit/cli.js publish out/article.html --platform xhs \
  --title "标题" --tags "效率,工具"

# 用 spec 描述一篇（JSON）
node skill/pubkit/cli.js publish --spec spec.json --platform x

# 机器可读输出（stdout 只有 JSON）
node skill/pubkit/cli.js publish out/article.html --platform x --json

# 看 spool 与最近回执；只读体检
node skill/pubkit/cli.js status
node skill/pubkit/cli.js doctor
```

`spec` 形态是 `{ platform?, title?, html? | file?, cover?, images?, tags?, controls? }`，
`--spec` 与位置参数只能给一个；命令行旗标覆盖 spec 里的同名字段。

常用旗标：

| 旗标 | 说明 |
| --- | --- |
| `--platform` | `wechat` / `xhs` / `x`（别名也认：`mp`、`小红书`、`xiaohongshu`、`twitter`、`tweet`…） |
| `--title` | 显式标题；不给就从正文第一个 `<h1>/<h2>` 取 |
| `--tags` | 话题标签，逗号分隔（带不带 `#` 都行） |
| `--cover` | 封面：本地路径或 http(s) URL |
| `--browser` | 定向到某个浏览器（`chrome` / `arc` / `edge` / `brave` / `chromium` / `zigzag` / `ego`） |
| `--spool-dir` | spool 目录（默认 `~/.pubkit/spool`，`PUBKIT_SPOOL_DIR` 优先） |
| `--set` | 设一个辅助控件（可重复）；键必须是该平台控件表里的 id |
| `--confirm-risky` | 确认一个会定时发布 / 改分发面的 RISKY 控件；不写进 payload |
| `--json` | stdout 只出 JSON |

未知旗标一律拒绝（退出码 `1`），不会静默丢进位置参数。`push` 是内部共享实现的旧名字，
不是对外子命令——对外只用 `publish` / `status` / `doctor`（控件查询另有 `controls`）。

### 自己写 spool：只适用于没有 Node / 想完全自控的脚本

你会得到什么：直接落盘的稿件文件与回执位置。

前提：脚本能写本地文件，并已读完协议第二节。

按 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) 第二节的 v2 字段写
`~/.pubkit/spool/<id>-<platform>.json`，图片放 `assets/<id>/`。两条硬约定：

- **原子写**：先写同目录 `.tmp`，再 `rename()` 成最终名；宿主随时可能读到文件。
- **传输层零 Base64**：图片只给 `{path}` / `{url}`，不要把 dataURL 塞回 html。

本地软件等的是宿主写的回执 `~/.pubkit/receipts/<id>.json`，不是 `pubkit:deliver` 的响应。

---

## 从网页 / 桌面工具接入

你会得到什么：网页消息路径与本地软件路径。

前提：网页来源已进白名单；本地软件能运行 Chromium 或写 spool。

### 网页：`pubkit:deliver`

你会得到什么：网页调用扩展的最小代码。

前提：扩展 ID 已知，来源已进 popup 白名单。

网页只能调用一种消息：

```js
chrome.runtime.sendMessage(EXTENSION_ID, {
  type: 'pubkit:deliver',
  payload: {
    version: 2,
    platform: 'xhs',                 // 'wechat' / 'xhs' / 'x'
    id: 'my-tool-' + Date.now(),     // 非空；同一 id 重投不会重复开页
    title: '文章标题',
    html: '<p>正文第一段</p><p>第二段</p>',
    cover: null,
    images: [{ url: 'https://example.com/a.png' }],
    tags: ['话题一']
  }
}, function (resp) {
  // 必须用回调接响应：扩展侧是异步 sendResponse
  console.log(resp || chrome.runtime.lastError);
});
```

四条硬边界：

1. **你先授权来源。** 扩展 popup 的「外部网页调起」区维护运行时白名单；默认空白名单 = 谁都不许调起。
2. **载荷 ≤ 8MB。** 判据是 `JSON.stringify(payload)` 的 UTF-8 字节数；超限直接拒，不截断。
3. **响应是异步的。** 用回调接，并处理 `chrome.runtime.lastError`。成功响应只有 `{ok:true, id, state}`，`queued` / `duplicate` 都是受理级别，不是「正文已填入」。
4. **只有 `pubkit:deliver`。** 没有 `pubkit:publish` / `pubkit:click` / `pubkit:fill`；网页也读不到扩展内部状态。

白名单写法、错误码、平台矩阵与排障细节见 [`INTEGRATION.md`](INTEGRATION.md)。

### 桌面工具 / 本地软件

没有「本地直接调扩展」的 HTTP / socket API。两条可用路径：

- **写 spool**：按 v2 约定写文件，由宿主转发；回执看 `~/.pubkit/receipts/`。
- **驱动 Chromium**：在网页上下文里跑上面的 `pubkit:deliver`（CDP / Puppeteer / Playwright 都行），接口不变。

扩展 ID 不必让你手抄：宿主注册且扩展连上后，本地软件读
`~/.pubkit/extension-id`（明文）或 `~/.pubkit/extension-ids/<browser>.json`（结构化）。
ID 随加载路径 / profile 变化，用前重读，不要缓存。

### 桌面工具能拿到什么

| 层 | 判据 | 谁能拿到 |
| --- | --- | --- |
| 受理 | 响应 `{ok:true, id, state:'queued'}` | 调起方 |
| 去重 | 同一 `id` 重投返回 `state:'duplicate'` | 调起方 |
| 正文填入 | 回执 `state:'injected'` / `inject_failed` | 宿主已注册且端口连着时才有 |

---

## 从 CMS / 排版工具接入

PubKit 只收**自包含 HTML**：样式内联、图片已带入，不依赖外部 CSS / JS。最小约定：

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="pubkit-platform" content="wechat">  <!-- wechat | xhs | x；不写 = wechat -->
  <title>文章标题</title>
</head>
<body>
  <!--pv-body-->
  <h1>文章标题</h1>
  <p>正文……</p>
  <img src="https://example.com/a.png" alt="">
  <!--/pv-body-->
</body>
</html>
```

- **正文边界**：`<!--pv-body-->` 与 `<!--/pv-body-->` 之间是正文；`publish` 只取这一段。
  没有标记的裸 HTML 会整篇当正文。
- **标题**：显式 `--title` 优先；否则取正文里第一个非空的 `<h1>` / `<h2>`（文档序）。
  X 没有独立标题字段，标题会折进正文首行。
- **平台**：`<meta name="pubkit-platform">` 只是缺省值；命令行 `--platform` 优先级更高。
  写了不认识的平台会明确报错，不静默降级。
- **图片**：`<img src>` 与 CSS `background-image:url()` 里的 dataURL 由 `publish` 解码落盘，
  html 改写为绝对路径；远程 http(s) 图保持 URL。传输层零 Base64。
- **样式**：尽量内联；公众号保留 HTML / SVG 结构，小红书与 X 会剥成纯文本。

产出之后，把 HTML 交给 `publish`、拖进 popup，或在兼容预览页点浮动按钮都可以。协议字段与
原子写约定见 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md)。

---

## 边界与排查

### 三条边界

1. **不代发。** 三个平台的发布按钮都由你点；带「发表 / 群发 / 预览」字样的按钮也一律不碰。
2. **不查内部状态。** 网页读不到扩展的 storage、台账、回执；只能拿到受理级响应。
3. **不存平台凭据。** 扩展不保存账号密码，登录态由发布页自己判；公众号只从已打开的 mp 页面取 URL 里的 token。

### 常见错误

| 现象 | 先查什么 |
| --- | --- |
| `doctor` 报「native messaging 宿主未注册」 | 跑 `bash agent/register.sh --extension-id <ID>`，然后**完全退出浏览器再打开**。 |
| 稿件一直躺在 spool | 目标浏览器没开 / 宿主没起来；`status` 看它还在不在，`--browser` 可重新定向。 |
| `origin_not_allowed` | 网页 origin 没进 popup 白名单；端口、scheme 都算 origin，`*.example.com` 不匹配裸域。 |
| `payload_too_large` | 稿件序列化后超过 8MB；图片条目本身很小，大都在 `html`。 |
| `invalid_payload` | 对 v2 字段表：`version` 必须是数字 `2`、`id` 非空、`title` / `html` 必须是字符串。 |
| `no_token`（公众号） | 同一浏览器里打开一次 `mp.weixin.qq.com`，让地址栏出现 `token=`。 |
| 发布页开了但内容是空的 | 发布页没登录，或小红书稿件没有图片（表单渐进披露）；登录 / 带图后重投。 |
| 回执 `acked` 但正文没进去 | `acked` 只表示已受理并开页；等 `injected`，或让你在发布页上确认。 |

更完整的错误码与排障见 [`INTEGRATION.md`](INTEGRATION.md) 第六、九节；宿主注册细节见
[`../agent/README.md`](../agent/README.md)。

---

**记住一条就够了：PubKit 负责填好，发布由你点。**

### 1.0.0 PolyForm Noncommercial 许可证

源码公开，个人与非商业用途免费；商业使用需单独授权，见公开仓库的 COMMERCIAL.md。

## 下一步

- 让 Agent 完成安装：读 [AGENT_SETUP.md](AGENT_SETUP.md)。
- 用 CLI 或脚本投递：读 [PUBKIT_PROTOCOL.md](PUBKIT_PROTOCOL.md)。
- 从网页或桌面工具接入：读 [INTEGRATION.md](INTEGRATION.md)。
