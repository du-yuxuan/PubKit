# PubKit 扩展对外接口：网页调起（`externally_connectable`）

> **本文对应的代码版本**：扩展 `plugin/manifest.json` 的 `version` = **0.5.0**，
> service worker 的 `SW_BUILD` = `0.6.0-editor-op`。接口可能随版本变化；
> 每条断言都指向当前代码，改动以代码为准，不先改本文。
>
> **读者**：一个从来没看过本仓库的第三方开发者，要在自己的网页里加一个
> 「用 PubKit 发送」按钮。
>
> **同源文档**：稿件字段、spool 格式、native messaging 帧协议的完整定义在
> [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md)。本文只写**第三方网页这条入口**，
> 术语与它保持一致（稿件 / spool / 宿主 / 产物槽 / 回执 / 只填不发），不另造词。
>
> **最容易变的一段**：X 的发布页 URL。2026-11-15 真机返工后它从「打开空白 composer
> 再由内容脚本硬写」改成了「官方 Web Intent 预填」，`content-x.js` 侧还有一条被
> `service-worker.js` 注释引用、但代码里还不存在的分支（见 8.3）。接入方请把
> X 那条当成「可能再变」的契约，其余两个平台相对稳定。

---

## 一、这是什么 / 不是什么

**这是什么**：你的网页调用 `chrome.runtime.sendMessage(扩展 ID, {type:'pubkit:deliver', payload})`，
PubKit 扩展把这一篇稿件（v2 格式）按目标平台打开发布页、把标题 / 正文 / 图片 / 话题
填进去，然后停手。消息返回时你只知道「已受理并开页」，正文填入的结果发生在你管不到的地方。

**这不是什么**：

- **不是一键发布 API**。三个平台的「发布」按钮都由用户自己在发布页上点，插件一次都不点。
  消息表里只有 `pubkit:deliver` 一种 type，没有 `pubkit:publish` / `pubkit:click` /
  `pubkit:fill`（代码里被断言禁止出现，见 `tests/t_sw_import.js` 的「红线」段）。
- **不是查询 API**。你无法从网页读扩展的内部状态（storage、台账、回执），
  也无法中止一次已经受理的投递。
- **不是无授权 API**。默认拒绝一切外部来源（见第三节）。

```
你的网页                    PubKit 扩展（0.5.0）                 用户的浏览器
─────────                  ─────────────────────               ──────────────
chrome.runtime.sendMessage
  (扩展 ID,
   pubkit:deliver)   →      onMessageExternal
                              ① 运行时白名单闸门（默认拒绝）
                              ② 消息形状
                              ③ payload 大小（8MB / UTF-8 字节）
                              ④ 字段形状
                              ⑤ 路由（与 native messaging 的 draft 帧同一条路）
                                  平台判定 → 组装 → 分槽 → 打开发布页
                            ←  {ok:true, id, state}（异步回执，调用方必须用回调接）
                                                          内容脚本自动填入正文
                                                          用户自己点「发布」
```

---

## 二、前置条件

| # | 条件 | 谁来做 | 说明 |
| --- | --- | --- | --- |
| 1 | 安装 PubKit 扩展 | 用户 | `chrome://extensions/` → 开发者模式 → 加载已解压的扩展程序 → 选本仓库的 `plugin/` 目录。步骤见 `PUBKIT_PROTOCOL.md` 第六节 |
| 2 | 拿到扩展 ID | 接入方 / 用户 | 三种来源，按接入形态选：① **本地软件 / Agent**：读 `~/.pubkit/extension-id`（明文，一行；native messaging 宿主在扩展连上来时写，换 profile / 重载会自动覆盖）或 `~/.pubkit/extension-ids/<浏览器 slug>.json`（结构化，含 `browser` / `build` / `updatedAt`；多浏览器分文件）。② **网页**：让用户打开 PubKit popup →「外部网页调起」→ 点「复制接入代码」，拿到一段**已经填好 ID** 的 JS 片段。③ 兜底：`chrome://extensions` 卡片上的 `ID: …`（32 位小写字母）。加载已解压扩展时 ID 由浏览器按路径生成，**换机器 / 换 profile 会变**——不要假设它稳定；文件与 popup 片段都会跟着变，换环境后重新拿一次 |
| 3 | 把你的 origin 加进白名单 | 用户 | 扩展 popup 的「外部网页调起」区。**默认空白名单 = 谁都不许调起**，见第三节 |
| 4 | 目标平台登录态 | 用户 | 用户在自己的浏览器里登录小红书 / X / 公众号后台。**接入方不碰任何凭据**，插件也不存凭据；登录态由发布页的内容脚本检测 |
| 5 | 本地图片（可选） | 用户 | `chrome://extensions/` → 本扩展 → 打开「允许访问 file 网址」。不开则本地图取失败（该图从正文移除 + 预览卡 notes 提示），不静默丢图 |
| 6 | native messaging 宿主（可选） | 用户 | 注册后扩展会把扩展 ID 写到 `~/.pubkit/extension-id`（见第 2 条），并拿「正文已填入」回执，见第五节 3。没注册不影响投递本身 |

**不需要的**：不需要注册域名、不需要申请 key、不需要 HTTPS（`http://localhost` 也能调，
前提是它的 origin 在白名单里）。

---

## 三、授权模型

### 3.1 manifest 写得宽，那不是安全边界

`plugin/manifest.json`：

```json
"externally_connectable": {
  "matches": ["*://*/*", "http://localhost/*", "https://localhost/*"]
}
```

它只决定「哪些网页的消息**能到达** `onMessageExternal`」。真正的闸门是**运行时白名单**
（`chrome.storage.local` 的 `pubkitExternalOrigins`）：

> **键不存在 / 空数组 / 不是数组 / 读取失败 —— 一律按「拒绝一切」处理。**
> （`service-worker.js` 的 `handleExternalMessage` ① 与 `isExternalOriginAllowed` 开头各判一次；
> 读 storage 抛错时 `list = []`，不能因为读失败就放行。）

### 3.2 原始地址怎么比对

比对的是 `sender.origin`（浏览器算出来的，不是消息里带的字段）。算法在
`isExternalOriginAllowed`：

1. `new URL(sender.origin)` 解析失败 → 拒绝；
2. 取 `hostname`（浏览器已剥掉 userinfo / port / path / query / fragment，并转小写）；
3. 按 `.` 拆段，与白名单条目做**整段**后缀比对。

**为什么必须按段比**：对整串做 `indexOf` / `endsWith` 会被这些绕过——
`https://example.com.evil.com`、`https://evil.com/?x=example.com`、
`https://evil.com#example.com`、`https://user@example.com.evil.com`。
这四条在 `tests/t_sw_import.js` 与 `tests/e2e/verify25.js` 里都有反向断言。

### 3.3 两种条目写法

| 形态 | 例子 | 匹配规则 | 不匹配 |
| --- | --- | --- | --- |
| 精确 origin | `https://tool.example.com` | scheme + host + port 全等；端口缺省按 scheme 默认端口归一（`https://x.com:443` = `https://x.com`，`http://x.com:80` = `http://x.com`） | 换 scheme（`http://` ≠ `https://`）、换端口（`:8443` ≠ 缺省） |
| 域名通配 | `*.example.com` | **任意端口**、`http` 与 `https` 都算；host 必须比后缀**多至少一段** | 裸域 `example.com` 本身（要放开裸域得再加一条精确 origin） |

通配条目的形状限制（`isExternalOriginAllowed` 与 popup 的 `normalizeExternalOriginInput`
同一套判据）：后缀必须**至少两段**、每段非空、只含 `[a-z0-9.-]`。所以 `*.com` / `*.` /
带 scheme 或路径的一律加不进来。

精确条目还要求：不能带 path / query / hash / userinfo（带了就不是 origin 而是 URL），
`origin` 为 `null` 的拒绝。

### 3.4 用户怎么授权（popup UI）

扩展图标 → popup → **「外部网页调起」**区：

| 操作 | 行为 |
| --- | --- |
| 白名单为空 | 显示「当前不允许任何外部网页调起 PubKit」+ 一句说明（第三方网页只能把稿件投进发布页，发布永远由用户自己点） |
| 添加 | 输入框填 `https://tool.example.com` 或 `*.example.com` → 点「添加」或按回车 |
| 输入卫生 | popup 把原始字符串发给 SW（`normalizeExternalOrigin` 消息）用**同一份**实现校验；非法串状态行给 `⚠` + 具体原因，**不进白名单、不清空输入框**（用户要改的是它） |
| 重复添加 | 状态行提示「已经在白名单里了」 |
| 删除 | 每条目右边一个「删除」按钮，点掉即从数组移除 |
| 删空 | 空白提示回来 |

规范化后的条目按 `textContent` 渲染（不拼 HTML）——条目是用户输进去的串，
拼 HTML 等于给扩展页面开 XSS 门。

### 3.5 这个闸门防什么、不防什么

**防**：任意网页乱投。没被用户显式授权的页面，连消息形状都读不到就被拒
（`origin_not_allowed` 是第一个判的，且在**任何副作用之前**——被拒的请求不开页、
不建产物槽、不写失败台账、不动 badge，`verify25.js` ① 逐条断言）。

**不防**：

- **已授权页面为所欲为**。白名单一旦包含 `*.example.com`，该域下**任何**页面
  （包括被 XSS 控制的页面）都能投递稿件。授权粒度是 origin，不是页面、不是用户意图。
- **XSS**。如果你的站被注入脚本，脚本能用你页面的身份调起扩展。这是 origin 级授权
  的固有边界，插件无法区分「你的按钮」和「注入的按钮」。
- **稿件内容本身**。插件只查形状（见第四节），不查内容好坏；内容归规则引擎与平台适配层。
- **登录态**。插件用用户自己的登录态填表，已授权页面等于获得「以用户身份往发布页写内容」
  的能力。请按这个粒度评估要不要授权。

---

## 四、消息格式

只有一种消息：

```js
{
  type: 'pubkit:deliver',
  payload: { /* v2 稿件全文，字段见下表 */ }
}
```

`payload` 的字段定义与 `PUBKIT_PROTOCOL.md` §二 **同源**（同一份 v2 稿件，
native messaging 的 `draft` 帧装的就是它）。外部入口的校验只查**形状**，
内容归规则引擎（`fill-rules.js`）与平台适配层。

### 4.1 payload schema

| 字段 | 类型 | 必填 | 约束 | 说明 |
| --- | --- | --- | --- | --- |
| `version` | number | **是** | 必须 `=== 2`（数字，`'2'` 字符串也不行） | 外部入口与 popup 拖拽同一个口径 |
| `platform` | string | **是**（缺省会以 `unsupported_platform` 拒绝） | 归一到 `wechat` / `xhs` / `x`；大小写不敏感 | 别名：`mp`→wechat；`xiaohongshu` / `rednote` / `小红书`→xhs；`twitter` / `tweet` / `x.com`→x |
| `id` | string | **是** | 非空（`'   '` 也不行） | 去重、台账、回执全按它索引。重复投递同一 `id` 不会重复开页 |
| `title` | string | **是** | 必须存在且是字符串；**空串放行**（规则引擎按 `payload.title` → HTML 首个 `h1/h2` → 正文首句 推导） | 不能是数字等非字符串 |
| `html` | string | **是** | 必须存在且是字符串；**空串被拒** | 正文。X / 小红书会剥成纯文本；微信按 HTML 原文 |
| `images` | `({path} \| {url})[]` | 否 | 每条必须有 `path` 或 `url` | `{url}` 必须 http(s)；`{path}` 必须是本地绝对路径（`/…`、`C:\…`、`\\server\share\…`、`file://…`）。相对路径、`data:`、`blob:` 一律拒 |
| `tags` | string[] | 否 | 数组 | 话题标签；不传则由规则引擎从正文 `#token` 推导 |
| `cover` | `{path}` \| `{url}` \| `null` | 否 | **不校验**（原样透传） | 微信侧目前只影响预览卡缩略，不会替用户设封面 |
| `createdAt` | string | 否 | **不校验** | ISO-8601 |
| `autoInject` | boolean | 否 | 只有 `=== false` 生效 | 缺省 / `true` = 自动填入正文；`false` = 只画预览卡，等用户点「一键填入」 |
| `targetBrowser` | string | — | **一律剥掉** | 见 8.2 |

最小可用示例（小红书，`verify25.js` 用的就是它）：

```json
{
  "version": 2,
  "platform": "xhs",
  "id": "ext-demo-1",
  "title": "外部入口标题",
  "html": "<p>正文第一段</p><p>第二段</p>",
  "cover": null,
  "images": [{ "url": "https://example.com/a.png" }],
  "tags": ["话题一"]
}
```

### 4.2 被剥掉 / 不生效的字段

| 字段 | 行为 | 出处 |
| --- | --- | --- |
| `targetBrowser` | `Object.assign({}, payload)` 之后 `delete draft.targetBrowser` | 外部网页不知道用户装了几个浏览器、哪个开着；让网页指定会把「稿子投进一个没开的浏览器」这种谁也排查不了的故障引进来 |
| `saveDraft` | 对外部入口**无效** | `handleDraft` 的微信分支调 `handleImport` 时不传 `saveDraft`，槽里恒为 `false`。只有 `plugin/page/bridge.js`（Skill 预览页浮动按钮，另一个入口）才写 `saveDraft:true` |
| 其它未列字段 | 原样透传给 `handleDraft`，不校验 | 白名单机制，不在 schema 表里的字段不保证将来被保留 |

### 4.3 校验顺序（这是契约）

| 顺序 | 检查 | 失败 code |
| --- | --- | --- |
| ① | 运行时白名单（`sender.origin`） | `origin_not_allowed` |
| ② | 消息是对象；`type === 'pubkit:deliver'`；`payload` 是非数组对象 | `bad_message` |
| ③ | `JSON.stringify(payload)` 后的 **UTF-8 字节数** ≤ 8388608（8MB） | `payload_too_large` |
| ④ | 字段形状（4.1 的表） | `invalid_payload` |
| ⑤ | 路由：平台 → 空稿件 → 各平台链路 | `unsupported_platform` / `no_token` / `queue_failed` / `query_failed` / `internal_error` |

①必须在任何副作用之前——被拒的请求不许在 storage 里留下任何东西。
③按**字节**算不按字符数（中文一字三字节），且**超限直接拒、不静默截断**。

---

## 五、调用示例

### 5.1 网页里（唯一被真机验证过的调起方式）

文件：`pubkit-send.html`（你的页面）。把 `EXTENSION_ID` 换成用户的 32 位扩展 ID。

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>用 PubKit 发送</title></head>
<body>
  <h1>第三方网页工具</h1>
  <button id="send" type="button">用 PubKit 发送</button>
  <pre id="result"></pre>

  <script>
    // 扩展 ID（32 位小写字母）。最省事的来源：用户打开 PubKit popup →
    // 「外部网页调起」→ 点「复制接入代码」，那段代码里的 ID 已经填好，
    // 可以直接整段粘到你的页面脚本里。手动填时来自 chrome://extensions 卡片；
    // 本地软件也可以读 ~/.pubkit/extension-id（宿主在扩展连上时写）。
    var EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';

    // 稿件：v2 全文。字段含义见 docs/INTEGRATION.md 第四节。
    var DRAFT = {
      version: 2,
      platform: 'xhs',                 // 'wechat' / 'xhs' / 'x'（别名也认）
      id: 'my-tool-' + Date.now(),     // 非空；同一 id 重投不会重复开页
      title: '文章标题',
      html: '<p>正文第一段</p><p>第二段</p>',
      cover: null,
      images: [{ url: 'https://example.com/a.png' }],
      tags: ['话题一']
    };

    // 发送。用**回调**形式接响应：扩展侧的监听器 return true，响应是异步的，
    // 拿不到同步返回值（tests/e2e/verify25.js 用的就是这个形式）。
    function sendToPubkit(msg) {
      return new Promise(function (resolve) {
        chrome.runtime.sendMessage(EXTENSION_ID, msg, function (resp) {
          var err = chrome.runtime.lastError;
          resolve({ resp: resp || null, lastError: err ? err.message : null });
        });
      });
    }

    document.getElementById('send').addEventListener('click', function () {
      var out = document.getElementById('result');
      out.textContent = '正在投递 …';
      sendToPubkit({ type: 'pubkit:deliver', payload: DRAFT }).then(function (r) {
        out.textContent = JSON.stringify(r, null, 2);
      });
    });
  </script>
</body>
</html>
```

运行方式：用浏览器直接打开这个文件所在的 URL（`http://localhost/tool` 或
`https://tool.example.com/tool` 都行，**这个页面的 origin 必须已经在用户的
PubKit 白名单里**），点按钮，看 `<pre>` 里的回执。

> **不想手抄 ID**：popup 的「复制接入代码」按钮生成的就是同一套
> `sendToPubkit`（含 `EXTENSION_ID` 与 v2 示例），整段粘进页面脚本即可。
> ID 随安装路径 / profile 变化，换环境后重新复制一次。

关于 `return true`：它写在**扩展侧**（`chrome.runtime.onMessageExternal.addListener`
的监听器 `return true`，表示「我会异步调 sendResponse」）。调用方不需要、也没法
`return true`；调用方要做的是**用回调接响应**，并且处理 `chrome.runtime.lastError`：

| `lastError` | 含义 | 处理 |
| --- | --- | --- |
| 有值，`resp` 是 `undefined` | 消息没到扩展：扩展 ID 写错 / 扩展没装 / 被禁用 / 刚被重载 | 提示用户检查扩展 ID 与安装状态；扩展刚重载过就刷新页面再试 |
| 无值，`resp.ok === true` | 已受理并开页 | 见第六节 |
| 无值，`resp.ok === false` | 被明确拒绝，`resp.code` 说明原因 | 见第六节 |

**关于 `file://` 页面**：manifest 的 `externally_connectable.matches` 是
`*://*/*`，按 Chrome 的 match pattern 规则它只覆盖 `http` / `https`，
不含 `file://`。本仓库**没有**在 `file://` 页面上实测过外部调起——不要依赖它。

### 5.2 本地 Node 脚本 / 本地软件

**目前没有「本地直接调扩展」的 API**——没有 HTTP 服务、没有 socket、没有 stdio 入口
（`cli.js serve` 那条本地 http 服务已在 2026-11 移除，`PUBKIT_PROTOCOL.md` 开头有记）。

本地软件只有一条路：**往 spool 目录写一份符合 v2 约定的稿件文件**，由 native messaging
宿主（`agent/native-host.mjs`）扫到后转成 `draft` 帧送进扩展——走的 SW 路由与
`pubkit:deliver` **完全相同**（同一个 `handleDraft`）。

```js
// 文件：spool-deliver.js（本地软件直接写 spool，不依赖 skill CLI）
// 运行：node spool-deliver.js
// 前提：用户已跑过 `bash agent/register.sh --extension-id <扩展 ID>` 且浏览器开着
//      （宿主由 Chrome 在 connectNative 时按需拉起，退出浏览器即回收）
const fs = require('fs');
const path = require('path');
const os = require('os');

const SPOOL = process.env.PUBKIT_SPOOL_DIR
  || path.join(os.homedir(), '.pubkit', 'spool');

const id = 'local-' + Date.now().toString(36);
const platform = 'xhs';                       // 文件名后缀用同一个平台值
const draft = {
  version: 2,
  platform,
  id,
  title: '本地脚本标题',
  html: '<p>本地脚本正文</p>',
  cover: null,
  images: [],
  tags: [],
  createdAt: new Date().toISOString()
  // 不要写 targetBrowser：宿主拿自己的 PUBKIT_BROWSER 与它比对，不等就跳过
  // 且不 ack（文件留给「正确」的宿主；没有那个宿主就永远躺在 spool 里）
};

// 原子写：宿主每 500ms 轮转 + 在目录上挂 fs.watch，任何时刻读到某个 .json
// 都可能立刻 parse 并转发。读到半包时它忽略、下一轮再试（不崩也不删），
// 但你的稿件会晚至少 500ms 甚至更久才被转发。所以先写同目录 .tmp 再 rename。
const finalName = path.join(SPOOL, id + '-' + platform + '.json');
fs.mkdirSync(SPOOL, { recursive: true });
fs.writeFileSync(finalName + '.tmp', JSON.stringify(draft, null, 2));
fs.renameSync(finalName + '.tmp', finalName);
console.log('已写入 ' + finalName);
```

> 注意：这个例子的 `images` 是空数组。投到**小红书**会因为没有图而填不进表单
> （见 8.3）；投 X / 微信不受影响。

更省事的做法是直接用仓库自带的 CLI（它复用同一条资产流水线并处理好原子写）：

```bash
node skill/pubkit/cli.js publish out/article.html --platform x --title "标题"
node skill/pubkit/cli.js status     # 看 spool 里还剩什么 + 最近回执（acked / injected）
node skill/pubkit/cli.js doctor     # 只读检查宿主注册与 spool 可写性
```

**本地软件拿不到 `pubkit:deliver` 的回执形状**：它等的是宿主写的回执文件
`~/.pubkit/receipts/<id>.json`（`PUBKIT_RECEIPT_DIR` 可覆盖），
以及 `~/.pubkit/receipts/last-receipt.json`。

**另一种本地路径**：本地软件如果能驱动一个 Chromium（CDP / puppeteer / Playwright），
可以在网页上下文里跑 5.1 的那段代码。这不改变接口本身，只是换了个调起者。

### 5.3 Agent / 自动化场景

**怎么拿扩展 ID**：本地软件 / Agent **优先读文件**，不要让用户抄——

| 路径 | 内容 |
| --- | --- |
| `~/.pubkit/extension-id` | 明文，一行 32 位 ID（最近一次连接；最容易读） |
| `~/.pubkit/extension-ids/<browser>.json` | 结构化 `{version, id, browser, build, updatedAt, source}`；`<browser>` = `chrome` / `edge` / `brave` / `chromium` / `arc` / `zigzag` / `ego` / `unknown` |
| `~/.pubkit/extension-ids/last-extension-id.json` | 最近一次的同一份结构化记录 |

- 文件由 native messaging 宿主在**扩展连上时**写（`ping` 帧带 `chrome.runtime.id`，
  或 Chrome 传给宿主的 `chrome-extension://<id>/` 启动参数）。宿主没注册、
  浏览器没开、扩展没连上时**文件不存在**——先按第六节注册宿主并打开浏览器。
- **覆盖写，不缓存旧 ID**：扩展重载 / 换 profile 后 ID 变了，下一次连接就刷新。
  本地软件每次用之前重读，不要把它缓存到自己的配置里。
- 同浏览器多 profile：宿主拿不到 profile 信息，`<browser>.json` 是最后连上的
  那个 profile；要精确到 profile 时回退到 `chrome://extensions`。
- 兜底：`chrome://extensions` 卡片上的 `ID: …`；网页侧用 popup 的
  「复制接入代码」。自动化场景还可以从 service worker 的 target URL 反推
  （`chrome-extension://<id>/background/service-worker.js`，
  `tests/e2e/verify25.js` 的 `extensionId()` 就是这么拿的）——MV3 的 SW 懒启动，
  target 不保证 `launch` 完就在，要轮询等。

**怎么等结果**：投递的响应是**受理**级别，不是**填入**级别。分三层看：

| 层 | 判据 | 谁能拿到 |
| --- | --- | --- |
| 受理 | 响应 `{ok:true, id, state:'queued'}` | 调起方（网页 / 脚本） |
| 开页后去重 | 同一 `id` 重投返回 `state:'duplicate'` | 调起方 |
| 正文填入 | 内容脚本回报，台账 `mp_injector_seen[id].state` 变 `injected` / `failed` | 只有扩展内部（popup / 侧边栏）。**网页读不到 `chrome.storage.local`** |

**回执在哪、`acked` 与 `injected` 的区别**（这是接入方最容易误解的一处）：

- 回执目录：`~/.pubkit/receipts/<id>.json`，另有一份 `last-receipt.json`。
  由 native messaging 宿主写，扩展通过帧发给它。
- `state: 'acked'` = **已受理并开页**。ack 在「开页 + 写产物槽成功」时就发了，
  跟「正文有没有真的进发布页」无关。
- `state: 'injected'` = **正文真的填进去了**（内容脚本注入完回报）。
  `state: 'inject_failed'` = 填入失败。
- **判断成没成看回执，不要看 spool 文件在不在。**

**外部入口的回执缺口（重要）**：

| 情况 | 会不会写回执 |
| --- | --- |
| `state: 'acked'` | **不会**。ack 帧只在宿主 `draft` 帧路径发（`onHostMessage` 的 `draft` 分支）。`pubkit:deliver` 走 `handleExternalMessage` → `handleDraft`，全程不发 ack |
| `state: 'injected'` / `inject_failed'` | **宿主已注册且端口连着时才会**。`handleDraftResult` 无条件 `sendHostMessage({type:'result'})`，而端口没连时这帧被静默丢掉 |
| 宿主没注册 / 浏览器没开宿主 | **没有任何回执文件** |

所以：**外部网页调起这条路上，`queued` 是你唯一能拿到的确定结论**。想拿到
`injected` 级别的凭据，要么让用户把 native messaging 宿主注册上，要么自己在发布页上
等内容脚本把面板状态推到「已填好，待发布」。

---

## 六、返回值与错误码

### 6.1 成功

```json
{ "ok": true, "id": "ext-demo-1", "state": "queued" }
```

| 字段 | 取值 |
| --- | --- |
| `id` | 回显 `payload.id` |
| `state` | `queued`（已开页等填入）/ `duplicate`（这篇此前已经送过，没有重复开页） |

`duplicate` 也是 `ok:true`。判据：台账里这篇已 `injected`，或已 `routed` 且那个标签页还活着；
页被关掉了就允许重投。

**响应里没有的东西**：没有 `tabId`、没有 `url`、没有规则引擎的 `notes`
（「哪张图没进去」「正文超限」这类提示只在扩展内的预览卡 / popup / 宿主路径可见）。

### 6.2 失败

统一形状 `{ok:false, code, detail}`。`code` 是稳定的机器可读值；`detail` 是给人看的
中文文案，可能随版本变。

| `code` | 触发条件 | 你该做什么 |
| --- | --- | --- |
| `origin_not_allowed` | 来源不在白名单（含白名单空 / 读失败）。detail 里会带上你的 origin | 让用户在 popup「外部网页调起」里加你的 origin |
| `bad_message` | 消息不是对象 / `type` 不是 `pubkit:deliver` / `payload` 不是非数组对象 | 改消息形状 |
| `payload_too_large` | `JSON.stringify(payload)` 超过 8388608 UTF-8 字节。detail 带实际字节数 | 减小稿件（见 8.1） |
| `invalid_payload` | 字段形状不符（4.1 的表），或 `html` 是空串 | 按 detail 改字段 |
| `unsupported_platform` | `platform` 无法归一到 `wechat` / `xhs` / `x`（含缺省） | 改 `platform`；detail 里列了当前支持的三个值 |
| `no_token` | 目标是 `wechat`，且取不到 token（先从**已打开**的 `mp.weixin.qq.com` 标签页 URL 里现取，取不到再回退 storage 缓存） | 让用户先登录并打开一次公众号后台，再投一次 |
| `queue_failed` | 开标签页或写产物槽失败（`chrome.storage.local` 配额被打满是常见原因） | 让用户关掉几个旧的发布页再试 |
| `query_failed` | `chrome.tabs.query` 抛错 | 罕见；看 detail |
| `internal_error` | 路由过程抛异常，或监听器外层兜底 | 看 detail 里的异常信息；这是 bug 的信号 |

`no_token` / `queue_failed` / `query_failed` 是**从 SW 内部原样透传**的 reason
（`externalCodeForReason` 只改写在规格表内的六个，表外 reason 透传当 code），
因为它们本来就不是 payload 的错——硬塞进 `invalid_payload` 会让接入方以为
「改 payload 就能好」，然后反复重投同一篇。

失败时扩展侧会写失败台账（`mp_injector_failed`）+ badge `!`，用户在自己的 popup 里看得到——
这是故意的，不是静默丢消息。

---

## 七、平台能力矩阵

事实来源是 `plugin/background/platform-adapters.js` 的 `PLATFORM_TABLE`（唯一真相源）。
填入行为来自 `service-worker.js` 的 `handleDraft` 分支。

| | 微信公众号 | 小红书 | X |
| --- | --- | --- | --- |
| `platform` 值 | `wechat`（别名 `mp`） | `xhs`（别名 `xiaohongshu` / `rednote` / `小红书`） | `x`（别名 `twitter` / `tweet` / `x.com`） |
| 标题字段 | 有 | 有 | **没有**（`titleLimit: 0`） |
| 标题上限 | 64 字 | 20 字 | — |
| 正文模式 | `html`（HTML 原文） | `plainText`（剥纯文本） | `plainText` |
| 正文上限 | 不限（`null`） | 1000 字 | 280 字 |
| 图片上限 | 不限（`null`，走素材库） | 18 张 | 4 张 |
| 话题形态 | 不支持（`topicMode: null`） | `inline`（正文内 `#token`） | `inline`（正文内 `#token`） |
| 打开发布页 | `https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10&token=…&lang=zh_CN` | `https://creator.xiaohongshu.com/publish/publish?target=image` | 自动填入档：`https://x.com/intent/post?text=…&hashtags=…`；手动档 / 无正文：`https://x.com/compose/post` |
| 要 token | **要**（取不到就不开页 → `no_token`） | 不要 | 不要 |
| 发布边界 | 填入正文即停；**外部入口不自动存草稿** | 填完停手，等用户点发布 | 填完停手，等用户点 Post |

补充：

- **X 的标题**：平台没有独立标题字段，`payload.title` 非空时会被折进正文首行
  （`title + '\n\n' + text`）。走的是标题推导链时**不**折（推导出来的标题就是正文首句，
  折进去等于重复一遍）。
- **超限不静默截断**：`composeText` 超限时原样返回全文 + `overLimit` + 字符计数，
  由预览卡提示用户手改。外部调起方在响应里看不到这个提示。
- **话题的落地方式**：`#tag` 以纯文本追加到正文末尾，然后尝试点话题联想下拉的候选项
  （点之前过 `safeClick` 守卫，发布控件一律拒点）。X 走 Web Intent 时话题改从 URL 的
  `hashtags` 参数交给 X，且**正文里已经写过的 `#话题` 不会重复传**（X 会把参数展开成
  正文末尾的 `#科技 #AI `，重复传就是两遍）。

---

## 八、限制与已知坑

### 8.1 载荷上限

- 单条消息的 `payload` 序列化后 **≤ 8388608 UTF-8 字节（8MB）**。
  判据是「严格大于才拒」——恰好等于上限放行。
- 超限**直接拒**，不静默截断。按字节算（中文一字三字节），8MB ≈ 280 万汉字。
- 8MB 的出处：`chrome.storage.local` 总配额 10MB，而一篇稿件的 html + 图片路径清单
  实测 85KB～2.3MB。产物槽按 `targetTabId` 分槽、30 分钟过期清理，但攒几篇大稿仍可能
  撑爆配额 → 表现为 `queue_failed`。
- **未验证**：8MB 是扩展侧的判据。从网页经 `chrome.runtime.sendMessage` 真的能传多大，
  仓库里没有实测（`verify25.js` 用的稿件都很小）。接近上限时请自己试。

### 8.2 其它限制

| 限制 | 说明 |
| --- | --- |
| `targetBrowser` 被剥掉 | 外部投递不指定浏览器。稿子进**收到消息的那个**浏览器 |
| `saveDraft` 无效 | 见 4.2。想自动存草稿只能用 Skill 预览页浮动按钮那个入口 |
| 无法查询 / 无法中止 | 受理之后你没有任何手段阻止开页或填入 |
| 无法读扩展状态 | 网页读不到 `chrome.storage.local`、台账、回执 |
| `notes` 不回传 | 「哪张图没进去」「正文超限」只在扩展内可见 |
| 并发 | 同一 `id` 会被去重；不同 `id` 会各开一个标签页，没有队列上限 |
| 响应里没有 URL | 你不知道开的是哪个标签页，只能让用户自己看 |
| X 的正文会进 URL | 自动填入档走官方 Web Intent，`text` 参数带全文且不截断；URL 过长时 `chrome.tabs.create` 可能失败 → `queue_failed`（推断，未实测） |

### 8.3 平台已知坑

**微信公众号**

- 编辑器 URL **必须带 token**，否则微信跳「请重新登录」、正文区永远不渲染
  → `no_token`。token 从**已打开**的 mp 页面 URL 里现取（后台主页 / 草稿箱都带），
  一个都没有时回退 SW 的 storage 缓存；两者都空才拒绝。
- URL 的 `type` 必须是 **10**，不是 77（`type=77` 报「系统错误(200004)」）。
- 本地图要「允许访问 file 网址」；没授权时该图从正文移除 + notes 提示。
- `payload.cover` 目前只影响预览卡缩略，不会替用户设封面。

**小红书**

- 发布页 URL 必须带 `?target=image`。裸 `/publish/publish` 默认落在「上传视频」tab，
  那一页标题框 / 正文区根本不在 DOM 里（真机实测）。内容脚本另有「点上传图文 tab」兜底。
- 图文是渐进披露的：没传图时标题框 / 正文区**不在 DOM 里**，只有上传区。
  所以**没有图片的稿件很可能什么都填不进去**——脚本只给 800ms 宽限，然后照实报
  「页面上找不到：正文区（选择器分层全部落空，平台可能改版了）」（不傻等、也不静默报成功）。
  `verify25.js` 的稿件因此带了一张图。
- 登录态由内容脚本检测，发布页自己会跳登录；SW 不猜、也不拦在开页之前。

**X**

- 打开发布页走**官方 Web Intent**：`https://x.com/intent/post?text=<正文>&hashtags=<裸词,分隔>`。
  文字由 **X 自己的代码**填进发布框，内部状态天然正确。出处是 2026-11-15 真机返工的结论：
  程序化写入 DraftJS 的每条路在真机上都是坏的（DOM 读回正确，而 X 点发布时用的是另一份
  内部状态，只有用 X 自己的字数环当判据才看得出来），Web Intent 是真机上唯一验证可用的预填路径。
  - **手动档**（`payload.autoInject:false`）与**无正文**时退回不带正文的
    `https://x.com/compose/post`——手动档的语义是「只画预览卡、等用户点一键填入」，
    正文进 URL 会让用户还没点就看到发布框里有字。
  - `hashtags` 参数只在有话题时加；正文里已有的 `#话题` 不重复传（规则见
    `platform-adapters.js` 的 `xHashtagParam`）。
- **超限不截断，所以超长稿件会把全文拼进 URL**（280 字上限照旧只上报不截断）。
  URL 过长时 `chrome.tabs.create` 可能直接失败 → `queue_failed`。这条是**从代码推断的**，
  仓库里没有实测（`verify25.js` 用的稿件都很小）。
- 产物槽里**仍然带正文**，内容脚本挂载后仍会执行一次 `fillBody`：一次粘贴试探
  （`ClipboardEvent` + `text/html`）+ 最多两轮 `execCommand('insertText')`。也就是说
  intent 预填之后，脚本还会再写一遍同一份文本。
  - **未验证 / 疑似进行中**：`service-worker.js` 的注释说手动档「面板会把这句话说清楚
    （`content-x.js` 的 `needsManual` 分支）」，但当前 `content-x.js` 里**没有**这个分支；
    「intent 预填 + 脚本再写一遍」的最终真机结果仓库里也没有记录。接入方不要把这一条
    当成稳定契约。
- 页面载入后的第一次 `insertText` 会把文本弄坏，而且是异步的（坏的时刻落在写入后
  0～600ms：整段重复 / 只重复最后一行 / 最后一行被塞到第一行末尾）。所以写一轮 →
  等 1000ms → 回读比对 → 失配就重写一轮 → 等 700ms → 再比对，两轮都失配才判失败，
  面板报「正文没落稳：X 的发布框在页面刚打开时会把最后一行重复一遍（真机实测），
  已自动重写一次仍未通过」。
- 两个 `input[data-testid="fileInput"]` 分属两个 `[role=dialog]`（一个高度 0 的内联框、
  一个真正的发布框），取的是 dialog 面积最大的那个。
- 没有话题联想下拉（X 的 hashtag 发布时自动成链，不需要点候选）。
- 280 字上限是 `text.length` 口径；X 自己的计数（URL 恒占 23、CJK 记 2、emoji 记 2）
  与它不同，面板按插件口径判超限。

### 8.4 三个平台共用的红线

内容脚本只有一个点击入口 `safeClick`，它先问「这是不是发布控件」——命中
`[data-testid="tweetButton"]` / `[data-testid="tweetButtonInline"]` / `button[type=submit]`，
或文案 ≤12 字且含「发布 / 发表 / 立即发布 / 确认发布 / 投稿 / post / publish / tweet」
（`aria-label` ≤24 字同判）的一律**拒点**。`tests/e2e/verify25.js` 在真浏览器上
数发布按钮点击次数 = 0。

---

## 九、排障

| 现象 | 查什么 |
| --- | --- |
| `lastError` 有值、`resp` 是 `undefined` | 扩展 ID 不对（32 位小写字母，逐个字符对）；扩展没装 / 被禁用；扩展刚被重载或更新（刷新页面再试）。本地软件先读 `~/.pubkit/extension-id` 核对（宿主已注册且扩展已连接时才有这个文件）；网页让用户重新点 popup 的「复制接入代码」 |
| 不知道 ID / 换 profile 后 ID 变了 | 本地软件读 `~/.pubkit/extension-id`（多浏览器看 `~/.pubkit/extension-ids/<browser>.json`）；网页让用户点 popup 的「复制接入代码」。ID 由加载路径 / profile 决定，换机器 / 换 profile 会变，旧代码里写死的 ID 会失效 |
| `origin_not_allowed` | ① 用户 popup 的「外部网页调起」区是不是空的；② 加的条目和你的**实际 origin** 是否一致——端口、scheme 都要算（`http://localhost:8080` 与 `http://localhost` 是两个 origin）；③ 用了 `*.example.com` 但你的页面在裸域 `example.com` 上（通配不匹配裸域）；④ 白名单被写坏成非数组（popup 与 SW 都按空处理） |
| `bad_message` | `type` 是不是逐字 `pubkit:deliver`；`payload` 是不是一个对象（不是数组、不是字符串） |
| `payload_too_large` | detail 里有实际字节数。图片条目本身很小（只有路径 / URL），大都在 `html`——精简正文、别把 dataURL 塞进 html（v2 的约定就是传输层零 Base64） |
| `invalid_payload` | 逐个字段对 4.1 的表。最常见的四个：`version` 不是数字 2、`id` 空、`title` / `html` 不是字符串、`images[i].path` 是相对路径 |
| `unsupported_platform` | `platform` 拼写；detail 里列了当前支持的三个值 |
| `no_token` | 让用户在同一个浏览器里打开一次 `mp.weixin.qq.com`（地址栏出现 `token=`），再投一次 |
| 发布页开了但内容是空的 | 发布页没登录（页面自己跳了登录页），内容脚本不填。让用户登录后重投 |
| `queue_failed` | 多半是 `chrome.storage.local` 配额被打爆（大稿 + 多个旧发布页）。让用户关掉几个旧的发布页（标签页一死，下一次投递前的过期清理就会把它的槽收走），再投 |
| 小红书发布页开了、表单没出现 | 稿件没有图片（渐进披露）。带至少一张图再投 |
| X 里正文是双份 / 串行了 | 已知的 DraftJS 首次写入破坏，两轮重写都没自愈成功 → 面板报「正文没落稳：X 的发布框在页面刚打开时会把最后一行重复一遍（真机实测），已自动重写一次仍未通过」，而框里已经是坏的文本。让用户按提示手动清空发布框；想重投得换一个**新的 `id`**（同一 `id` 会被去重） |
| 「到底发没发出去」 | 看 `~/.pubkit/receipts/<id>.json` 的 `state`（`acked` ≠ 已填入）；宿主没注册时没有回执，只能让用户在发布页上看 |

**让用户提供给你的一份最小排障包**：popup 里「外部网页调起」区的截图（白名单条目）、
失败时 popup 顶部的失败台账文案（`上篇稿件未能送入：…（reason）`）、以及发布页面板的
状态文字。

---

## 十、相关文件

| 文件 | 作用 |
| --- | --- |
| `plugin/background/service-worker.js` | 外部入口全链：`EXTERNAL_ORIGINS_KEY` / `EXTERNAL_DELIVER_TYPE` / `EXTERNAL_MAX_PAYLOAD_BYTES` / `isExternalOriginAllowed` / `validateExternalPayload` / `externalCodeForReason` / `handleExternalMessage` |
| `plugin/background/platform-adapters.js` | 唯一平台契约：平台表 + `normalizePlatform` / `composeText` / `routeForPlatform` / `slotForDraft`；X 的 Web Intent 拼装在 `X_INTENT_BASE` / `xHashtagParam` / `xIntentUrl` |
| `plugin/content/content-x.js` / `content-xhs.js` / `content.js` | 发布页内容脚本：填正文 / 图片 / 话题，唯一的点击入口 `safeClick` 拒点一切发布控件 |
| `plugin/popup/popup.html` / `popup.js` | 「外部网页调起」白名单管理 UI + 「复制接入代码」（生成的片段已填好扩展 ID） |
| `agent/native-host.mjs` | native messaging 宿主；扩展连上时把 `chrome.runtime.id` 写到 `~/.pubkit/extension-id` 与 `~/.pubkit/extension-ids/<browser>.json`，并转发 spool 里的稿件 |
| `plugin/manifest.json` | `externally_connectable`、content script 匹配、扩展 version |
| `tests/e2e/verify25.js` | 外部入口的 E2E（真 Chrome + 真扩展）：白名单正反用例、四种错误码、真路由、只填不发红线 |
| `tests/t_sw_import.js` | 外部入口的单测：闸门顺序、响应契约、路由复用、红线静态断言 |
| `tests/t_sw_draft.js` | `handleDraft` 各平台分支（含 X 的 intent URL 断言） |
| `docs/PUBKIT_PROTOCOL.md` | 协议全文：v2 稿件字段、spool、native messaging 帧、回执语义 |
| `docs/X_DOM_ANALYSIS.md` / `docs/XHS_DOM_ANALYSIS.md` | 两个平台的选择器分层与真机待验项 |
