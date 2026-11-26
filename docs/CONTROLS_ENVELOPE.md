# 辅助控件信封（controls）规范

> **本文是公开规范，并明确标出当前实现边界。** 控件编目陆续到陆续接，
> 本文把「通用信封」定到能被现有测试体系验证的粒度；当前实现边界见 §8。
>
> 要解决的事：`外部排版产物（例如 mpdesign）→ skill/pubkit/cli.js publish → spool v2 JSON → 宿主 → service worker
> → 内容脚本 → 平台发布页` 这条链上，目前只能送**标题 / 正文 / 图片 / 话题**四样。
> 三个平台的发布页上各有一批「正文下方的配置控件」（小红书 33 个、X 15 个、公众号
> 11 个候选），编目已经做完了，但**没有一条通道能把「我要把定时发布设到 20:00」
> 这句话从 Agent 送到发布页**。本文定义这条通道。
>
> 三条不可动的边界（继承自既有红线，本文只复述不重立）：
>   ① **只填不发**——发布按钮一次都不点，`platform-shell.js` 的 denylist 继续生效；
>   ② **不静默**——任何填不上都进 `notes`，不截断、不猜、不假成功；
>   ③ **UNKNOWN 级控件不进自动填充范围**——语义拿不准的，宁可声明了不接，也不接。
>
> 相关文档：协议 [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md)（§二 字段表）、
> 平台契约 `plugin/background/platform-adapters.js`、安全分级
> [`X_DOM_ANALYSIS.md`](X_DOM_ANALYSIS.md) §3.5.3 / [`XHS_DOM_ANALYSIS.md`](XHS_DOM_ANALYSIS.md) §3.5.4 /
> [`WECHAT_DOM_ANALYSIS.md`](WECHAT_DOM_ANALYSIS.md) §五。

---

## 一、结论速览

| # | 问题 | 结论 |
|---|---|---|
| 1 | spool v2 加什么 | 顶层 **`controls` 映射**（`{ [控件id]: {kind, value} }`），不加逐控件顶层字段 |
| 2 | 单个控件形状 | `{kind, value}` 两个字段；**不放** `safety`、**不放** `confirm`（理由见 §2.2 / §4.2） |
| 3 | 向后兼容 | 旧稿件无 `controls` → 照常；键为空时**整个键不出现**（沿用 `targetBrowser` 的 `delete` 先例） |
| 4 | 旧插件读新稿件 | **静默忽略**，这是协议唯一诚实的选择；缺口由新插件的诊断与 CLI 提示兜（§2.3） |
| 5 | 平台声明 | `PLATFORM_TABLE` 每个平台行加 `controls` 映射：`id → {kind, safety, impl, warn?, evidence}` |
| 6 | 回读判据 | **只放指针**（`evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #5'`），判据本身留在 DOM 分析文档与内容脚本里 |
| 7 | 镜像 | skill 镜像 + popup 镜像；popup **不需要**控件表（它不填控件），它的逐字锁测试一个字不改 |
| 8 | PUBLISH | denylist 一个字不动；新增的是**结构闸**（闭阴影根拒绝 + 发布动词精确匹配拒绝 + 按控件选择器作用域） |
| 9 | RISKY 二次确认 | **预览卡上的显式勾选**，未勾选前插件不填。CLI 的 `--confirm-risky` 不写进 payload、不能代替勾选 |
| 10 | `Schedule post` | 走新的 `clickControl`，**不走 `safeClick`**（后者的正则含 `post`，会误拒） |
| 11 | CLI 形态 | 通用 `--set key=value` + `--confirm-risky id` + `controls` 发现性子命令；**不做逐控件 flag** |
| 12 | 失败 | 六态状态机；「平台不支持」与「支持但没填上」是两个不同的态，notes 文案由**内容脚本**生成 |
| 13 | 当前实现阶段范围 | 信封 + 表 + 镜像 + CLI + 状态机 + 守卫 + 回执，**可自动填充的控件集合为空** |
| 14 | 初始编目 | 小红书 29 项 / X 10 项 / 公众号 10 项全部进表、全部 `impl:false`；刻意排除的 5 类见 §3.5 |
| 15 | 一条恒真式 | `controls` 映射里**永远没有** `safety:'PUBLISH'` 的条目——发布类只归 denylist |
| 16 | 槽字段 | `slot.controls`，与 `plan` 平级；**非空才落**（旧槽与新槽在存储里长得一样） |

---

## 二、spool v2 的控件信封

### 2.1 为什么是顶层 `controls` 映射，不是逐控件顶层字段

`docs/PUBKIT_PROTOCOL.md:59` 写着「**字段序即文档序**」——这不是排版偏好，是
`tests/t_pubkit_skill.js:180` 用 `Object.keys(p).join(',')` 逐字钉住的硬约定
（当前期望 `version,platform,id,title,html,cover,images,tags,createdAt`）。

逐控件顶层字段会让「加一个控件」= 「改一次协议字段序」= 「改一次那个逐字断言」。
而编目的增长速度是「陆续到陆续接」：小红书 33 个、X 15 个、公众号 11 个候选，
加完就是 59 个顶层字段和一份每加一个控件就要重排的文档表。这与「字段序即文档序」
直接冲突——那个约定的价值在于**协议面是稳定的**，一次加一个字段就该被测试红一次。

一个映射把这两件事同时解决：

- 协议面只多**一个**键，字段序只动一次；
- 控件编目的增长全部发生在 `controls` **内部**，协议文档与逐字断言都不再为它红。

另外两条次要但真实的理由：

- **校验面收敛**：popup 拖入路径只放行 `version === 2` 的 JSON 并原样转发
  （`PUBKIT_PROTOCOL.md` §八），外部入口的 `validateExternalPayload`
  （`service-worker.js:338`）只查**形状**不查内容。映射形态下，「这个平台认不认
  这个控件 id」是一次字典查询，不需要知道任何字段名。
- **风险收口**：RISKY 的门只有一处可挂（§4.2），N 个顶层字段就意味着 N 个地方
  可能漏挂。

### 2.2 单个控件的形状

```json
{
  "controls": {
    "schedule": { "kind": "datetime", "value": "2026-11-20T20:00:00+08:00" },
    "original": { "kind": "toggle",  "value": true },
    "comment_scope": { "kind": "select", "value": "仅粉丝可评论" }
  }
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `kind` | `'toggle' \| 'select' \| 'datetime' \| 'text' \| 'number' \| 'menu'` | 值的类型标签。当前实现阶段只允许 `toggle` / `select` / `datetime` 进入 payload（其余见 §8） |
| `value` | boolean \| string \| number | `toggle` → 布尔；`select` → **选项文案**（不是 value 属性，见下）；`datetime` → 带偏移的 ISO-8601；`text` → 字符串；`number` → 数字 |

**控件 id 不在条目里，是映射的键。** 理由：同一个 id 写两处必然漂移，而漂移的表现是
「键叫 `schedule`、条目里写 `id: 'timing'`」这种只能靠人眼发现的错。但条目被拷贝出
映射后（进产物槽、进面板、进 notes）会丢失自己的身份，所以插件侧的归一函数
`normalizeControls()` 输出时**把键填进条目**：线上最小、内部自描述。

**`safety` 不在 payload 里。** 安全级是插件侧 `PLATFORM_TABLE` 的属性，是**权威**的；
payload 里再放一份只会制造「谁说话算数」的问题。若将来有人以「Agent 想表达意图」为由
把它加回来，唯一的合法语义是**建议值**，且与表不符时必须进 notes 而不是静默采信一个。

**`confirm` 不在 payload 里。** 这是本节最重要的决定，理由见 §4.2——RISKY 的确认门
必须是一道人能摸到的闸，任何能把它写进 payload 的通道都会让闸失效。

**`select` 的 value 用选项文案，不用 `option.value`。** 平台的下拉 `value` 属性是内部
id（小红书的 `address-card-select` 是远程搜索的，option 是动态生成的），文案才是
用户与 Agent 都能稳定指代的东西。代价是「文案匹配」要容忍平台改文案——所以回读判据
必须是「选中后 Select **显示**这个文案」（`XHS_DOM_ANALYSIS.md` §3.5.2 对 `添加地点`
给的正是这条），而不是「`select.value === 传入值`」。

### 2.3 向后兼容

**旧 v2 稿件（没有 `controls`）**：照常工作，且是**逐字节**照常。做法沿用
`skill/pubkit/lib/publish.js:199-208` 已经为 `targetBrowser` 立好的先例——
先赋 `undefined`，落盘前 `delete`：

```js
controls: hasControls ? normalized : undefined,
// …
if (!hasControls) delete payload.controls;
```

于是 `Object.keys(payload)` 在没有控件时**与今天逐字相同**，
`t_pubkit_skill.js:180` 那条字段序断言不用改一个字。带了控件时期望序变成
`version,platform,id,title,html,cover,images,tags,controls,createdAt`——这是本文唯一
一次触碰「字段序即文档序」，并据此定 `controls` 的位置：**在 `tags` 之后、
`createdAt` 之前**。

为什么不是追加在 `createdAt` 之后：`createdAt` 是写入时间戳，在这份协议里一直扮演
**收尾字段**（`publish.js` 的对象字面量把它写在最后、协议文档的表也把它列在最后）。
把可选扩展挂在收尾字段之前，`createdAt` 的收尾地位就保住了，Phase 3 再加可选元数据
也有同一个落脚带（`tags … createdAt`）。代价是对象字面量里要插入一行而不是追加一行
——一行的事，换一个不变量。

**旧版插件读到带 `controls` 的新稿件**：会**静默忽略**。旧插件的 `handleDraft` 只读
`p.platform` / `p.html` / `p.title` / `p.images` / `p.tags`，从来不碰 `p.controls`，
所以稿件照常路由、照常开页、照常填正文——只有控件配置不见了。

这是不是一个可以接受的失败？按仓库自己的标准（「静默是更差的失败」，
`PUBKIT_PROTOCOL.md` §二）不算。但这里必须把两件事分开说：

1. **已经发出去的旧插件，行为不可能改**。没有任何协议机制能让一个不认识 `controls`
   的读者对它发声。`targetBrowser` 在 2026-11-10 引入时面对的是同一个问题，当时的
   裁决也是「旧宿主直接跳过、不 ack」——靠的是**文档**而不是机制。
2. **我们能让新插件永不静默**。新插件对每一个控件都给出结论并写进 `notes` 与回执
   （§6），所以「支持但没填上」「平台不支持」「已编目未接入」「待用户确认」四种
   情况用户全看得见。

因此本文的裁决是：**`controls` 对读者是「不理解就必须忽略」的软字段**（与
`targetBrowser` 同类），并明确记录「旧插件静默丢弃」是**本设计唯一无法关闭的兼容缺口」，
不假装有机制兜它。兜它的只有两件不是机制的东西：

- `cli.js publish` 在 `controls` 非空时打一行提示：「控件配置需要较新的 PubKit 扩展，
  旧版扩展会忽略它们」；
- 用户本来就必须升级扩展才能用上控件——升级那一刻缺口就关了。

不选「旧插件遇到 `controls` 就整篇拒绝」：那会让一篇标题正文图片都好好的稿件发不出去，
只因为上面挂了一个它不认识的配置。**拒绝比忽略更诚实，但代价不对等**——这是本文少数
几处「诚实让位于可用性」的地方，记录下来备审。

### 2.4 与字段序约定的协调

| 位置 | 变动 |
| --- | --- |
| `docs/PUBKIT_PROTOCOL.md` §二 表 | 在 `tags` 与 `createdAt` 之间插一行 `controls`；JSON 示例同步 |
| `docs/PUBKIT_PROTOCOL.md` §二 约定 | 加一条：「`controls` 是可选字段；不传时整个键不出现；读者不理解它时忽略它」 |
| `skill/pubkit/lib/publish.js` | `buildPublishPayload` 增 `opts.controls`，按 §2.3 的 `delete` 先例落盘 |
| `plugin/background/platform-adapters.js` | `slotForDraft` 增 `o.controls`，**同样按非空才落**（见 §2.5） |
| `plugin/background/service-worker.js` | xhs/x 分支把 `p.controls` 归一后传进 `slotForDraft` |

### 2.5 控件怎么到内容脚本

内容脚本只认产物槽（`mp_injector_pending:<tabId>`），所以控件必须进槽。进槽的字段
叫 `controls`，是 `plan` 的**兄弟**而不是儿子：

```
slot = { platform, html, title, autoInject, draft, saveDraft, draftId,
         targetTabId, writtenAt, plan, controls? }
```

**为什么不做 `plan.controls`**：`plan` 由 `fill-rules.js` 的 `resolveFillPlan` 产出，
那是「标题/封面/标签/图片」的纯函数推导层，让它知道「定时发布」会污染它的职责
（它的单测 `t_fillrules.js` 也会被牵连）。

**为什么是非空才落**：`t_platform_adapters.js:500-512` 的「slot 缺省与旧 handleImport
写槽逐字一致」逐字段断言虽然没有查键序，但多一个恒为 `{}` 的键会让「旧槽」与「新槽」
在存储里长得不一样。按 `targetBrowser` 的同一先例：**没有控件时这个键不出现**，
旧内容脚本读到的槽与今天逐字节相同。

---

## 三、`PLATFORM_TABLE` 怎么声明「这个平台支持哪些控件」

### 3.1 描述符

`PLATFORM_TABLE` 的每一行加一个 `controls` 映射：

```js
{
  id: 'xhs',
  label: '小红书',
  url: '…',
  titleLimit: 20, bodyMode: 'plainText', textLimit: 1000,
  imageLimit: 18, topicMode: 'inline',
  controls: {
    schedule: {
      kind: 'datetime',
      safety: 'RISKY',
      impl: false,
      warn: '定时发布会让这篇笔记在未来自动发出；插件必须先要你在预览卡上勾选',
      evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D'
    },
    // …
  }
}
```

| 字段 | 域 | 说明 |
| --- | --- | --- |
| `kind` | `toggle`/`select`/`datetime`/`text`/`number`/`menu` | 与 payload 的 `kind` 同域，**表是权威**：不一致时按表归一并进 notes |
| `safety` | `CONFIG` / `RISKY` / `UNKNOWN` | 见 §3.3：**这个域里没有 `PUBLISH`** |
| `impl` | boolean | 这个控件**有没有可用的填入路径**。`false` = 已编目、未接入 |
| `warn?` | string | 人类可读的后果说明。请求该控件时逐字进 notes / 预览卡 |
| `evidence` | string | 回读判据与选择器的**指针**，见 §3.2 |

`safety` 与 `impl` 是两个独立的轴，别合起来：

- `safety` 回答「碰它危不危险」——由 DOM 分析文档的安全分级决定，**与实现进度无关**；
- `impl` 回答「现在接不接」——由有没有真机验证过的填入路径决定。

小红书「选择群聊」正是只能靠这两个轴才能表达的东西：文档建议按 `RISKY`（语义是改分发面），
但它同时没有任何验证过的填入路径，所以是 `{safety:'RISKY', impl:false}`。
只用一个「能不能填」的布尔量的话，这条信息必然丢掉一个。

### 3.2 回读判据只放指针

`evidence` 的格式是 `'<文档相对路径> <章节号>'`，例如：

- `'docs/X_DOM_ANALYSIS.md §3.5.1 #5'`（X 的 `Schedule post`，第 5 行）
- `'docs/XHS_DOM_ANALYSIS.md §3.5.2 C'`（小红书的「添加组件」分区）
- `'docs/WECHAT_DOM_ANALYSIS.md §四.1 #1'`（公众号摘要）

**判据本身不抄进表。** 三个理由：

1. 判据是「选中后 Select 显示地点名、清空后回到 `添加地点`」这种**带条件的自然语言**，
   抄进平台表会把一份数据表变成第二份文档，而两份文档必然漂移；
2. 判据的**权威位置**在 DOM 分析文档（那里同时记着「哪些验了、哪些没验」），
   平台表是运行时查的契约，不该背证据；
3. 抄进来的判据会过期得无声无息——平台改版后文档会更新，表里那份没人记得改。

**这条规则可被测试锁住**：见 §7 的 `evidence` 指针可解析断言。

内容脚本侧对应有一份 `CONTROL_FILLERS` 注册表（`controlId → {layers, apply}`），
三层职责因此分开：

| 层 | 文件 | 管什么 |
| --- | --- | --- |
| 契约 | `platform-adapters.js` 的 `controls` | 有哪些控件、危不危险、接没接、后果一句话、证据在哪 |
| 机制 | `content-xhs.js` / `content-x.js` 的 `CONTROL_FILLERS` | 三层选择器、怎么设、怎么回读 |
| 证据 | `docs/*_DOM_ANALYSIS.md` | 选择器与判据从哪来、哪条真机验过 |

### 3.3 `safety` 的域里没有 `PUBLISH`

**`controls` 映射里永远不出现 `safety: 'PUBLISH'` 的条目。** 发布类按钮不属于
「可填充注册表」，它们属于 denylist（`platform-shell.js` 的 `PUBLISH_SELECTORS` +
`PUBLISH_TEXT`，一行不动）。

这样做的收益是结构性的而不是检查性的：「无法通过控件通道请求插件点发布」变成一条
**恒真式**，而不是一条要靠 `if (safety === 'PUBLISH') return` 守住的规则。它同时
可被测试钉住（§7）。

顺带一个反例说明为什么不能反过来：小红书的「暂存离开」文案不碰黑名单、按规则落
`CONFIG`，但它是**唯一一个「看起来是配置、其实是真实写入」的控件**（
`XHS_DOM_ANALYSIS.md` §3.5.4 的原话）。它不进 `CONFIG`——本文给它
`safety:'UNKNOWN'` + `impl:false` + `warn` 说明它会写草稿箱。这正是
`UNKNOWN` 这一级的用途：**语义拿不准的不自动碰**，哪怕文案规则说它是配置。

### 3.4 镜像与跨文件逐字锁定

**popup 那份镜像一个字不改。** `plugin/popup/popup.js:15-19` 的 `PLATFORMS` 只有
`id / label / short / url` 四个字段，因为 popup 只做「选平台、打开发布页、拖稿」，
**不填控件**。`t_pubkit_skill.js:141-158` 用正则从 `popup.js` 解析出这份镜像逐条比对
的那个正则是：

```js
/\{\s*id:\s*'([a-z]+)',\s*label:\s*'([^']+)',\s*short:\s*'([^']+)',\s*url:\s*(null|'[^']+')\s*\}/g
```

它按 `{id,label,short,url}` 的固定形状匹配，`controls` 加在平台行的**其它位置**
不会破坏它。**这是本文刻意选择「popup 不带控件表」的主要原因**——少一份镜像，
少一处会漂移的地方。

**skill 那份镜像要带整个 `controls` 映射。** `skill/pubkit/lib/platforms.js` 是
CLI 做预检（「这个平台认不认这个控件」）的唯一依据，所以它必须知道控件表。
它的字段很小（`kind/safety/impl/warn/evidence`，选择器层不在表里），所以镜像是
机械的。

`t_pubkit_skill.js` 的锁测试这样扩（**不替换现有断言，只追加**）：

```js
// 逐平台整表比对（映射没有「两侧该不一样」的字段，所以整表 JSON 比就够）
for (const p of ADAPTERS.PLATFORM_TABLE) {
  H.check('控件表 ' + p.id + ' 与事实源逐字一致',
    JSON.stringify(PL.getPlatform(p.id).controls),
    JSON.stringify(p.controls));
  for (const [id, d] of Object.entries(p.controls)) {
    H.checkTrue('控件 ' + id + ' 的 kind 合法', ALLOWED_KINDS.includes(d.kind));
    H.checkTrue('控件 ' + id + ' 的 safety 合法', ALLOWED_SAFETY.includes(d.safety));
    // harness 只有 check / checkTrue / checkContains / checkNotContains / summary，
    // 没有 checkNotTrue——反向断言就是「期望值为 false 的 check」。
    H.check('控件 ' + id + ' 不是 PUBLISH', d.safety === 'PUBLISH', false);
  }
}
// evidence 指针必须指得动（§3.2 的可锁版本）
for (const p of ADAPTERS.PLATFORM_TABLE) {
  for (const [id, d] of Object.entries(p.controls || {})) {
    const m = /^(docs\/[^\s]+)\s+(§[^\s]+)/.exec(d.evidence || '');
    H.checkTrue('控件 ' + id + ' 的 evidence 格式合法', !!m);
    if (!m) continue;
    H.checkTrue('控件 ' + id + ' 指向的文档存在', fs.existsSync(path.join(ROOT, m[1])));
    H.checkContains('控件 ' + id + ' 指向的章节存在',
      fs.readFileSync(path.join(ROOT, m[1]), 'utf8'), m[2]);
  }
}
```

**现有断言会被打破吗？会，一条。** `t_platform_adapters.js` 里那条「无多余字段」断言
逐字段枚举平台表的全部键（`Object.keys(spec).sort().join(',')` 对一个白名单数组比对），
给平台行加 `controls` 会打破它。实现方的处理是**加法式**的：把 `'controls'` 加进那个
白名单数组，**不放宽断言的意图一个字**——它守的是「表里不许躺着没人知道的字段」，
而现在契约面是真的多了一个键（实现方在原处留了注释写明「不是被放宽，而是契约面真的
多了一个键」）。除它之外：逐字段那 8 条（label/url/titleLimit/bodyMode/
textLimit/imageLimit/topicMode/urlNeedsToken）全是标量，与 `controls` 无关；
popup 正则只认四字段形状；别名表的 JSON 比对也不受影响；`t_pubkit_skill.js:180` 的
payload 字段序断言按 §2.3 的 `delete` 先例，无控件时逐字不变。

### 3.5 初始编目表（当前实现阶段的全部内容，**全部 `impl: false`**）

控件 id 用小写下划线（`xhs.comment_scope` 这种带平台前缀只在跨平台同名时用；
同名不同义的（`schedule` / `geo`）就带前缀，避免 Agent 把 X 的 schedule 设到小红书）。

**小红书**（出处 `docs/XHS_DOM_ANALYSIS.md` §3.5.2）：

| id | 页面原文 | kind | safety | warn |
|---|---|---|---|---|
| `original` | 原创声明 | `toggle` | `CONFIG` | 开启会禁用「内容类型声明 → 来源转载」；视频 <10s 时开关本身禁用 |
| `declaration` | 添加内容类型声明 | `select` | `CONFIG` | 选 `自主拍摄` / `来源转载` 会各弹一个模态要补信息 |
| `collection` | 合集 | `select` | `CONFIG` | |
| `co_creation` | 共创 | `menu` | `CONFIG` | **会改作者署名** |
| `chapter` | 章节（仅视频） | `menu` | `CONFIG` | |
| `short_drama` | 添加短剧（仅视频） | `menu` | `CONFIG` | |
| `emoticons` | 表情 | `menu` | `CONFIG` | 面板 Teleport 到 `body` 下 |
| `topic_template` | 话题模版 | `menu` | `CONFIG` | |
| `timestamp` | 时间点（仅播客） | `toggle` | `CONFIG` | |
| `geo` | 添加地点 | `select` | `CONFIG` | **聚焦会触发 `navigator.geolocation.getCurrentPosition`（3s 超时）→ 一次定位授权请求**；多 POI 时「暂不支持多POI修改」 |
| `group` | 选择群聊 | `select` | `RISKY` | **把笔记绑定到群聊 = 改分发面**，看不出会不会推给群成员 |
| `vote` | 投票 | `menu` | `CONFIG` | 发布后问题与选项不可改 |
| `live_preview` | 关联直播预告 | `menu` | `UNKNOWN` | 关联外部直播计划，看不出会不会通知已预约用户 |
| `next_live` | 预约下一场直播 | `toggle` | `CONFIG` | |
| `red_circle` | 添加小红圈 | `select` | `CONFIG` | |
| `relate_note` | 关联笔记 | `menu` | `CONFIG` | |
| `relate_podcast` | 关联播客 | `menu` | `CONFIG` | |
| `route` | 添加路线 | `menu` | `CONFIG` | 清除路线后才允许添加地点 |
| `file` | 添加文件 | `menu` | `CONFIG` | |
| `game` | 添加游戏 | `menu` | `CONFIG` | |
| `marker` | 标记 | `menu` | `CONFIG` | |
| `schedule` | 定时发布 | `datetime` | `RISKY` | 会让笔记在未来自动发出；北京时间，未来 1 小时～14 天；发布键文案会变成「定时发布」 |
| `allow_copy` | 允许正文复制 | `toggle` | `CONFIG` | |
| `allow_duet` | 允许合拍 | `toggle` | `CONFIG` | |
| `comment_scope` | 评论权限 | `select` | `CONFIG` | |
| `visibility` | 公开可见 | `select` | `CONFIG` | 「只给谁看 / 不给谁看」会开 `SelectUserModal`；内容合作订单会把它锁成公开 |
| `pro_review` | 专业审核通道 | `toggle` | `CONFIG` | |
| `gift` | 允许向我送礼物 | `toggle` | `CONFIG` | **改留言会弹「将更新所有笔记的礼物留言」——跨笔记生效** |
| `save_draft` | 暂存离开 | — | `UNKNOWN` | **唯一「看起来是配置、其实是真实写入」的控件**：会把当前内容写进草稿箱 |

**X**（出处 `docs/X_DOM_ANALYSIS.md` §3.5.1 工具栏内 6 项 + §3.5.2 工具栏外 / 条件控件 4 项）：

| id | 页面原文 | kind | safety | warn |
|---|---|---|---|---|
| `x.schedule` | Schedule post | `datetime` | `RISKY` | 会让帖子在未来自动发出 |
| `x.gif` | Add a GIF | `menu` | `CONFIG` | |
| `x.poll` | Add poll | `menu` | `CONFIG` | |
| `x.emoji` | Add emoji | `menu` | `CONFIG` | |
| `x.geo` | Tag location | `menu` | `CONFIG` | **本账号下 `disabled=true / aria-disabled=true`，点不了** |
| `x.disclosure` | Content disclosure | `menu` | `CONFIG` | 定性是推断的（文档标「CONFIG（推断）」） |
| `x.reply_scope` | Everyone can reply | `menu` | `CONFIG` | |
| `x.add_post` | Add post | — | `UNKNOWN` | 点了会改 composer 数量与发布结构 |
| `x.drafts` | Drafts | — | `UNKNOWN` | 点开可能加载/切换草稿、替换当前 composer 内容 |
| `x.close` | Close | — | `UNKNOWN` | 关闭 composer，可能丢弃内容 |

**公众号**（出处 `docs/WECHAT_DOM_ANALYSIS.md` §四.1，11 项候选全部真机待验）：

| id | 页面原文 | kind | safety | warn |
|---|---|---|---|---|
| `wechat.digest` | 摘要 | `text` | `CONFIG` | 自动截取与手动填的优先级未验 |
| `wechat.cover` | 封面 / 封面小图 | — | `CONFIG` | **文件输入还是弹层未定（§六.2 标 `UNKNOWN`）** |
| `wechat.collection` | 合集 | `select` | `CONFIG` | |
| `wechat.author` | 作者 | `text` | `CONFIG` | |
| `wechat.source_url` | 原文链接 | `text` | `CONFIG` | |
| `wechat.original` | 声明原创 | `toggle` | `CONFIG` | 打开后通常要补原创声明信息，表单未验 |
| `wechat.reward` | 赞赏 | `toggle` | `CONFIG` | 大概率依赖「声明原创」先打开 |
| `wechat.comment` | 留言 | `toggle` | `CONFIG` | |
| `wechat.topic` | 话题标签 | `text` | `CONFIG` | `topicMode: null` 意味着正文里的 `#token` 不会自动进这里 |
| `wechat.schedule` | 发表时间 / 定时 | `datetime` | `RISKY` | **依赖先展开「发布形式」弹层，而展开它要点一次发布类按钮 → 与红线冲突**（`WECHAT_DOM_ANALYSIS.md` §六.3），可能最终设计成「永不接入」 |

**刻意不进注册表的编目项**（记下来，免得实现时有人「补全」）：

| 项 | 为什么不进 |
|---|---|
| `Add photos or video` / `fileInput`（X）、`上传图片` / `上传视频`（小红书） | **已经由 `images` 通道实现**，走 controls 会变成第二条图片路径 |
| `话题` / `用户(@)`（小红书正文下方那排） | 插件 append `#tag` / `@` 即可，**不需要点按钮**（`XHS_DOM_ANALYSIS.md` §3.5.2 A 的原话：「点了反而多一次点击」） |
| `Previous` / `Next`（X）、`字数 N/1000`（小红书）、`countdown-circle`（X） | 只读 / 只滚动，不是填入目标 |
| `Post` / `tweetButton` / `tweetButtonInline`（X）、`发布` / `定时发布` 主键（小红书）、`发布形式`（公众号） | `PUBLISH`——§3.3：它们属于 denylist，不属于注册表 |
| `div.creator-tab` tab 栏、`打开创作助手`、`收起` / `展开`（小红书） | 页面导航 / 分区折叠，不是稿件配置 |

**`kind` 与 `menu` 的关系**：`menu` = 「点开一个面板，在面板里选一项」。当前实现阶段**没有任何 `menu` 控件会被填入**——全部 CONFIG 面板「点开后的 DOM 没有证据」
（X）或「未传媒体时表单不在 DOM」（小红书）。它在表里的作用是**把形状记下来**，
等真机轮次补上面板 DOM 后再决定 `impl`。

### 3.6 被拒绝的替代方案：单独一个 `platform-controls.js`

有人会提议「控件表单独一个文件，`PLATFORM_TABLE` 只放指针」。它解决镜像体积问题，
但制造一个**第二份平台契约文件**——正是 `platform-adapters.js:5-8` 与
`skill/pubkit/lib/platforms.js:3-11` 反复警告的那件事（「两份清单必然漂移」）。
skill 侧还要多带一份。镜像体积是**成本**，契约分裂是**正确性**，本文选扛成本。

---

## 四、安全模型怎么落进代码

### 4.1 `PUBLISH`：denylist 不动，另开一道结构闸

`platform-shell.js` 现有的两道守卫**一个字不改**：

```js
var PUBLISH_SELECTORS = ['[data-testid="tweetButton"]',
  '[data-testid="tweetButtonInline"]', 'button[type="submit"]'];
var PUBLISH_TEXT = /(发布|发表|立即发布|确认发布|投稿|post|publish|tweet)/i;
```

`safeClick()` 继续服务「通用点击」（话题联想下拉第一项、`ensureImageTab` 的 tab 兜底）。
它的正则**故意过度拦截**——对一条通用路径来说，误拒的代价只是多点一次，误放的代价是
一次真发布，这个交换比是对的。

控件填入路径**不复用** `safeClick`（`Schedule post` 的 `aria-label` 含 `post`，
必然被拒——`X_DOM_ANALYSIS.md` §3.5.3 末尾已经点明这一点）。新开一个入口
`clickControl(win, el, controlId)`，用它自己的、更窄的三条规则：

1. **按控件选择器作用域**：元素必须由**这个控件自己的** `layers` 命中
   （`CONTROL_FILLERS[controlId].layers`），不是一次通用 `querySelectorAll`。
   选择器漂到发布按钮上是可能的，但那会被 2、3 两条和回读一起抓住。
2. **闭阴影根拒绝**：元素自身或在祖先链上带 `shadowRoot`（且 `mode === 'closed'`）
   → 拒绝。这一条**结构性**保证小红书的发布键永远不可能是控件目标——它在
   `xhs-publish-btn` 的闭阴影里，普通选择器本来也穿不透（`XHS_DOM_ANALYSIS.md` §3.5.5）。
   它同时让「文案守卫」不再是小红书侧的承重墙。
3. **发布动词精确匹配拒绝**：元素的可见文字或 `aria-label` **等于**（不是包含）
   `post` / `tweet` / `发布` / `发表` / `投稿` / `群发` / `submit`（大小写不敏感、
   trim 后）→ 拒绝。
   - `Post`（X 的发布键）→ 拒绝；
   - `定时发布`（小红书发布键变体）→ **不**被这条拒（它该被 1、2 条拒：没有任何
     控件的 layers 会指向它）；
   - `Schedule post` / `Add post` → 通过（它们不是发布动词，只是含 `post` 的标签）。

第 3 条是「把 `post` 从『包含』降级为『等于』」——`isPublishControl` 的过度拦截对
通用路径是特性，对控件路径是缺陷，两边各有各的判据，不再互相将就。

### 4.2 `RISKY` 的二次确认：预览卡上的显式勾选

形态是**预览卡上的一块独立确认区**，不是 `confirm()` 弹窗。弹窗的问题是它是
**一次性的、无痕迹的**——用户点掉之后，面板上看不出这篇稿件带着一个定时设置，
回执里也查不到。而这块确认区会一直在卡片上，直到被消费。

具体形态（`platform-shell.js` 的 `createPanel` 加一个 `pkp-risky` 区）：

```
┌─────────────────────────────┐
│ ⚠️ 这篇稿件带 1 项会让内容     │
│    在未来自动发出的配置：      │
│                             │
│  ☐ 定时发布 → 2026-11-20 20:00│
│     （北京时间；发出后不可撤回） │
│                             │
│  [ 填入这项 ]   [ 跳过 ]      │
└─────────────────────────────┘
```

三道门，各自挡一条路：

| 门 | 位置 | 挡什么 | 能不能被绕 |
|---|---|---|---|
| ① CLI 闸 | `cli.js publish` | Agent 顺手写了 `--set schedule=…` 却没意识到后果 | 能（加个 flag 就行），但那一行的后果说明已经打过了 |
| ② 面板闸 | 预览卡勾选 | **Agent 全自动跑完整个 publish 流程** | **不能**——payload 里没有 `confirm` 字段可写 |
| ③ 拒绝即停 | `applyControl` | 任何想直接调填入函数的路径 | 不能 |

**② 是承重墙，所以 `confirm` 不进 payload**（§2.2）。这不是疏漏，是设计目标：
只要 payload 能表达「已确认」，Agent 就能替用户确认，UI 上的确认框就退化成装饰。
用户的原话是「不能只是 UI 上有个确认框而 CLI 能绕过」——反过来说，只要 CLI
**不能**绕过，UI 那个框就不只是装饰。

**① 的具体形态**：`--confirm-risky <控件id>`（可重复），不带它而 payload 里会出现
RISKY 控件 → **退出码 1**（命令错误，与 `platform 只支持` 同级），消息逐字列出
会触发的控件 id、后果（取自表的 `warn`）和该加什么 flag。它**不写进 payload**——
它全部的工作是「让 Agent 在发出这篇稿件之前，把后果读一遍」。

**③ 的具体形态**：`applyControl` 对 `safety === 'RISKY'` 的条目，只有在该控件的
`confirmState === 'granted'`（面板勾选后由面板写入，不进 storage、不进 payload）
时才执行；否则返回 `{state:'needs_confirm'}`，调用方把它记进 notes 与回执。

**与 `autoInject` 的交互**：带 RISKY 控件的稿件，自动填入分两趟——

- 第一趟（自动）：所有 `CONFIG` 控件，与正文/图片一起；
- 第二趟（门控）：RISKY 控件，等用户勾选。

于是「Agent 一键发布」在最坏情况下能填完正文和配置，**但排不到任何会让内容在未来
自动发出的东西**。这就是要的那条线。

**明确记录本文守不住的部分**：一个蓄意伪造 `controls` 的 Agent 配上愿意预勾选的
用户，本文没有任何机制能拦。协议层的确认门只能把「无意」和「自动化」拦掉，
拦不住「蓄意 + 人配合」——后者本来也不该由插件拦，该由用户在面板上看着。

### 4.3 `Schedule post` 走什么

走 §4.1 的 `clickControl`，**不走 `safeClick`**。但 当前实现阶段它 `impl: false`——
X 的全部 CONFIG 面板「点开后的 DOM 没有证据」（`X_DOM_ANALYSIS.md` §3.5.1 / §3.5.2 每一行的
回读判据都写着「未验」），定时选择器的日期/时间 DOM 根本不在快照里。
所以 当前实现阶段的 X 控件表是**一份声明**：`{safety:'RISKY', impl:false}`，
请求它得到的是「已编目、未接入」的 note，不是一次点击。

### 4.4 小红书的两个特例怎么表达

**「选择群聊」**：文档建议按 RISKY 对待（`XHS_DOM_ANALYSIS.md` §3.5.2 C 的原话：
「语义是把笔记绑定到群聊（改分发面），只读看不出来『绑定』会不会推给群成员」）。
表里落 `{kind:'select', safety:'RISKY', impl:false, warn:'把笔记绑定到群聊可能改变分发面；插件不自动填', evidence:'docs/XHS_DOM_ANALYSIS.md §3.5.2 C'}`。
`safety:'RISKY'` 是为了**将来接上时自动继承门**，不是为了现在能填。

**「添加地点」的 focus 定位副作用**：两件事分开表达。

1. **后果进 `warn`**：`'聚焦时平台会调 navigator.geolocation.getCurrentPosition（3s 超时），插件 focus 它会触发一次定位授权请求'`
   （`XHS_DOM_ANALYSIS.md` §3.5.2 C 的原话）。
2. **规避进机制**：`select` 类控件的写入函数 `setSelectValue()` **不许调 `focus()`**。
   原生 `<select>` 可以用原生 setter 写 `.value` 再派发 `input` / `change`
   （`platform-shell.js` 的 `setInputValue` 已经是这个形状），不需要聚焦。
   **如果某个平台的下拉不聚焦就不注册（未经真机验证不知道），那个控件就保持
   `impl: false`**——这条是硬规则，写进设计而不是留给实现时临场判断。

   `Tag location`（X）在本账号下 `disabled=true / aria-disabled=true` 点不了
   （`X_DOM_ANALYSIS.md` §3.5.1 #6），这不需要特殊表达：`impl:false` + 回读判据
   「选中后显示地名」在 disabled 上天然失败，notes 会给出「平台侧禁用」的诊断。

---

## 五、Skill 侧怎么暴露

### 5.1 通用 `--set key=value`，不做逐控件 flag

```
node cli.js publish out/article.html --platform xhs \
    --set schedule=2026-11-20T20:00:00+08:00 --confirm-risky schedule
node cli.js controls --platform xhs          # 发现：这个平台有哪些控件
```

四个理由，按分量排：

1. **控件会持续增加，flag 不会。** 每加一个逐控件 flag 要动 `VALUE_FLAGS`、
   `usage()`、`parseArgs`、`nextStepHint`、`SKILL.md`、`references/agent-freedom.md`
   六处；`--set` 是一条代码路径用到底。
2. **不同平台支持不同控件，flag 表达不了「这个平台不认」。**
   `--schedule` 在 wechat 上要么静默无效，要么写一个特例分支；`--set` 走统一的
   「平台不支持」路径，错误信息质量还不依赖有没有人记得写那个分支。
3. **拼错 flag 名时的错误信息质量——这条是现状的真实缺陷。**
   `cli.js:35-57` 的 `parseArgs` 对不在 `VALUE_FLAGS` 且不含 `=` 的 `--xxx`
   直接 `args._.push(a)`。于是：
   - `publish --schedual 20:00 out.html` → `fileArg = '--schedual'` → 报「读不到正文文件」；
   - `publish out.html --schedual 20:00` → **`--schedual` 被静默丢弃**，
     稿件照常投出去，用户以为定时设上了。
   
   后者正是「看起来成功」的失败。`--set` 的值按平台的控件表校验，未知键是
   **退出码 1 的硬错误**，并列出该平台全部合法键——顺便把上面这个静默丢弃一起修掉。
4. **`--set` 与 spec JSON 同构**：`--set a=b --set c=d` 就是 `{"controls":{"a":…,"c":…}}`，
   Agent 在两处之间搬意图不用翻译。

**`--confirm-risky` 不并入 `--set`**：确认必须是**另一个动作**。如果
`--set schedule.confirm=true` 能用，Agent 就有可能在设值的同时顺手确认，
那道「读过后果」的门就没了。因此 `--set` 的键空间是控件 id，
`schedule.confirm` 是**非法键**（报错时说明用 `--confirm-risky`）。

**多条 `--set` 与 `--confirm-risky` 的解析**：现在的 `parseArgs` 是「后者覆盖前者」
的字典模型，要加一个 `push` 模型的可重复旗标（`args.setList` / `args.confirmList`）。
这是 `parseArgs` 的一次真实改动，测试要覆盖「同键两次 `--set` 后者赢」
「`--set` 缺 `=`」「`--set` 值里含 `=`」（时间是 `2026-11-20T20:00:00+08:00`，
不含 `=`，但 `text` 类控件的值可能含，所以按**第一个** `=` 切）。

### 5.2 `SKILL.md` 的三平台能力矩阵怎么扩

`skill/pubkit/SKILL.md:39-46` 那张表现在是 7 行（填入方式/标题/正文/图片/话题/发布谁点）。
加两行：

| | 微信公众号 `wechat` | 小红书 `xhs` | X `x` |
|---|---|---|---|
| **辅助控件** | 0 项已接入（11 项候选，全部真机待验） | 0 项已接入（33 项已编目） | 0 项已接入（15 项已编目） |
| **要二次确认的** | 定时发表（候选） | 定时发布、选择群聊 | Schedule post |

外加三处：

- 「命令」节加 `node cli.js controls --platform xhs` 与带 `--set` 的例子；
- 「Agent 自由度（三层）」表加**第 ④ 层 控件级**：`--set` / `--confirm-risky`；
- 「投递后会发生什么」的回执表加一行 `controls` 的含义。

**这一行的数字必须由测试供数，不能手抄**——与 `tests/run-unit.js` 顶部
`ASSERTIONS:` 那行是同一个教训（三份文档的手工合计漂过，
`run-unit.js:14-30` 的注释记着 2026-11-15 实测三份都停在同一个过期值 7190 上、
而实跑比它高，守护 ③ 因为只查三份互相一致所以全绿）。
所以 `t_pubkit_skill.js` 要加一条：**从 `ADAPTERS.PLATFORM_TABLE` 数出每个平台
`impl:true` 的控件数，与 `SKILL.md` 表格里那格逐字比对**。当前实现阶段三个平台都是 0，
这条断言从第一天起就是绿的，并且从第一个控件接入那天起开始承重。

### 5.3 spec JSON

```json
{
  "platform": "xhs",
  "title": "效率工具清单",
  "file": "out/article.html",
  "controls": {
    "schedule":  { "kind": "datetime", "value": "2026-11-20T20:00:00+08:00" },
    "comment_scope": { "kind": "select", "value": "仅粉丝可评论" }
  }
}
```

旗标优先（`--set` 覆盖 spec 的 `controls.<id>.value`，合并而非整体替换——Agent 常常
只想在 spec 基础上改一个）。`references/agent-freedom.md` 的「③ 字段级（raw）」表
加 `controls` 一行，并在硬约束里加「`controls` 的键必须是该平台控件表里的 id，
否则退出码 1」。

### 5.4 发现性子命令（让 `--set` 可用的前提）

```
node cli.js controls --platform xhs [--json]
```

输出该平台全部控件：`id / kind / safety / impl / warn / evidence`。
这是 Agent 在不读六份文档的情况下知道「能设什么、设了会怎样」的唯一入口，
也是 §5.1 第 3 条「错误信息列出全部合法键」的数据来源。

---

## 六、失败路径

### 6.1 控件失败永不升级为稿件失败

`fillSlot` 的主流程（`content-xhs.js:521` / `content-x.js:615`）现在的约定是：
正文框没命中 → `{ok:false}`（整篇失败）；话题没进去 → 只进 `notes`。
控件走**话题那条路**：一律 `notes`，不动 `ok`。

理由与「图片没落稳」完全同构（`content-x.js:687-695`）：控件是**附加配置**，
正文没进去 = 这篇稿废了；定时没设上 = 这篇稿还是能发，只是得用户自己点一下。
把前者按后者处理会让一篇好稿发不出去，把后者按前者处理会让用户以为定时设上了。

### 6.2 六态状态机

插件侧对 payload 里每一个控件条目，按序判一次，落到六个态之一：

| 态 | 触发 | 填不填 | notes 文案（由内容脚本生成） |
|---|---|---|---|
| `unsupported` | id 不在该平台的 `controls` 映射里 | 否 | `控件 <id> 不在<平台>的支持清单里（当前支持：a / b / c）` |
| `refused_unknown` | `safety === 'UNKNOWN'` | **永不** | `控件 <id> 语义未定（<evidence>），插件不自动碰` |
| `not_implemented` | `impl !== true` | 否 | `控件 <id> 已编目但尚未接入（证据：<evidence>）` |
| `needs_confirm` | `safety === 'RISKY'` 且未勾选 | 否（等勾选） | `控件 <id> 会让内容在未来自动发出，需要在预览卡上勾选后才会填入` |
| `applied` | 填入 + 回读通过 | 是 | （成功也进 notes：`控件 <id> 已填入（回读：<判据结果>）`） |
| `failed` | 在表里、尝试了、没成 | 否 | `控件 <id> 没填上：<哪一层没命中 / 平台侧禁用 / 回读不符>（命中层：<layer>）` |

`unsupported` 与 `failed` 就是用户要求区分的两种失败，它们是两个不同的态、
两段不同的文案，且 `unsupported` 在 **CLI 侧就能提前判掉**（CLI 有镜像）：

- CLI：`--set` 的键不在该平台控件表里 → **退出码 1**，消息与插件侧逐字一致；
- 插件：绕过 CLI 直接写 spool JSON（popup 拖入 / `externally_connectable` 都允许）
  的稿件走到 `unsupported`，进 notes。

两边文案逐字相同，所以测试可以锁一个字符串（§7）。

`failed` 的三种子因必须分开说，因为用户的动作完全不同：
- **选择器没命中** → 平台改版了，该去更新 DOM 分析；
- **平台侧禁用**（`disabled` / `aria-disabled`）→ 账号或设置问题，用户自己去开；
- **回读不符** → 填入动作执行了但没落稳，通常是时序或平台内部状态。

这三种在现有代码里都有先例：图片那条路的「上传前 N 张 / 上传后 M 张 /
这一批要传 K 张」（`content-x.js:693-695`）就是为了把「框里本来就有图」和
「真的没传进去」分开而重写过的。控件复用同一套诊断形状。

### 6.3 notes 文案由谁生成

**内容脚本生成，SW 只透传。** 内容脚本是唯一同时知道「命中哪一层」「平台禁没禁」
「回读读到了什么」的一侧；SW 只做 `notes = plan.notes.concat(controlNotes)`
（`service-worker.js:1100` 那个数组已经有了，控件 notes 并进去就行）。

CLI 侧生成的是**预检**结论（`checkControls`，与 `checkLimits` 并列）：
平台不认识控件 id（硬错误）、缺 `--confirm-risky`（硬错误）、`kind` 与值形状不符
（硬错误）。**硬错误在 CLI、软失败在内容脚本**——这个分工与今天的
`checkLimits`（软提示）/ 内容脚本回读（软失败）完全一致。

### 6.4 回执

`{type:'result'}` 帧加一个可选 `controls` 字段：

```json
{ "controls": { "applied": ["comment_scope"], "skipped": [],
                "unsupported": [], "not_implemented": ["schedule"],
                "needs_confirm": [], "failed": [] } }
```

宿主的 `writeReceipt`（`native-host.mjs:289`）是 `Object.assign({}, prev, patch)`，
加一个字段是 `patch` 里多一行，**一次一行改动**，旧回执文件没有这个键也照常读。
`cli.js status` 的 `listReceipts` 因此能回答「那篇定时发布到底设上没」——
今天的回执只能回答「正文进没进」。

---

## 七、测试映射

每条设计决策对应哪个文件该加什么。**全部是追加，不改现有断言**
（唯一例外是 §2.3 那条字段序断言——它按设计逐字不变，所以也不用改）。

| 设计决策 | 测试文件 | 加什么 |
|---|---|---|
| §2.1 顶层 `controls` 映射 | `t_pubkit_skill.js` | 有控件时 `Object.keys(p)` = `…,tags,controls,createdAt`；**无控件时仍是旧序**（现有断言已覆盖） |
| §2.3 `delete` 先例 | `t_pubkit_skill.js` | 无控件时 `'controls' in p === false`；有控件时键在 |
| §2.3 旧稿件兼容 | `t_sw_draft.js` / `t_sw_import.js` | 不带 `controls` 的 v2 稿件路由结果与今天逐字相同（现有用例即覆盖，**新增一条显式的「没有 controls 键」断言防回归**） |
| §2.5 槽字段非空才落 | `t_platform_adapters.js` | `slotForDraft(…, {})` 无 `controls` 键；`{controls:{…}}` 时键在且值原样 |
| §3.1 描述符字段 | `t_platform_adapters.js` | 每个控件条目的 `kind` ∈ 枚举、`safety` ∈ 枚举、`impl` 是布尔 |
| §3.5 初始编目表 | `t_platform_adapters.js` | 表里的控件 id 集合与 `evidence` 指向的章节号都能在文档里找到；**当前实现阶段全表 `impl === false`**（这条是闸门：第一个控件接入时必须有人主动改它，而不是顺手带上一个没验过的） |
| §3.3 无 PUBLISH | `t_platform_adapters.js` | 遍历全表，**没有任何控件 `safety === 'PUBLISH'`** |
| §3.2 evidence 指针可解析 | `t_pubkit_skill.js` | 正则解析 `<文档> <章节>`；文档存在；章节号在文档源码里出现 |
| §3.4 镜像逐字一致 | `t_pubkit_skill.js` | 每平台 `JSON.stringify(controls)` 两侧相等；popup 正则**不**受影响（现有断言继续绿） |
| §4.1 结构闸三条规则 | `t_platform_content.js` | 假页加 `aria-label="Schedule post"` 的按钮 + 发布计数器：控件路径能点它、**发布计数器仍为 0**；变异组把该控件的 layers 改成指向发布按钮 → 被拒且计数器为 0；`aria-label="Post"` 的元素 → 被拒 |
| §4.1 闭阴影根拒绝 | `t_platform_content.js` | 假发布按钮包一层带 `mode:'closed'` shadowRoot 的自定义元素 → 控件路径拒绝它 |
| §4.2 RISKY 三道门 | `t_platform_content.js` | 未勾选 → 控件**未被填入**（假页上的开关 `checked === false`）+ notes 有 `needs_confirm` 文案；勾选后 → 填入 + 回读通过 + notes 有 `applied` |
| §4.2 `autoInject:true` 两趟 | `t_platform_content.js` | 带 RISKY 控件的槽自动填入：CONFIG 控件进了、RISKY 控件没进、面板出现勾选区 |
| §4.4 `setSelectValue` 不 focus | `t_platform_content.js` | 假 `<select>` 的 `focus` 事件计数为 **0**，而 `change` 事件计数 ≥ 1 |
| §5.1 `--set` 解析 | `t_pubkit_skill.js` | 多条 `--set`、值含 `=`、缺 `=`、未知键退 1 并列合法键、`schedule.confirm` 是非法键 |
| §5.1 静默丢弃修复 | `t_pubkit_skill.js` | `publish out.html --schedual 20:00` → **退出码非 0**（今天是 0） |
| §5.1 `--confirm-risky` 闸 | `t_pubkit_skill.js` | 有 RISKY 控件而无 `--confirm-risky` → 退 1，消息含控件 id 与 `warn` 原文；带上 → 退 0 |
| §5.2 SKILL.md 数字由测试供数 | `t_pubkit_skill.js` | 从表数 `impl:true` 的控件数，与 `SKILL.md` 该格逐字比对 |
| §5.4 发现性子命令 | `t_pubkit_skill.js` | `controls --platform xhs` 的 JSON 与表一致；未知平台退 1 |
| §6.2 六态 | `t_platform_content.js` | 六个态各一组用例（假页分别给：未知 id、UNKNOWN 控件、impl:false、RISKY 未勾选、正常、回读不符） |
| §6.2 CLI 预检与插件同文案 | `t_pubkit_skill.js` + `t_platform_content.js` | 两处 `unsupported` 的 notes/错误文案逐字相同（从一个共用的格式函数出，或两边锁同一个字符串常量） |
| §6.4 回执 | `t_sw_draft.js` | result 帧带 `controls`；宿主写回执（`t_native_host.js`）多一个键 |
| 回归面 | `tests/run-unit.js` | 新文件自动进 `t_*.js`  glob；三份文档的「合计 N 断言」按 `ASSERTIONS:` 行更新 |

**明确不新增的测试**：任何「真机点开某个 CONFIG 面板」的断言。那是 后续接入阶段的事，证据不存在之前写了就是假的。

---

## 八、依赖缺失证据的切分

### 8.1 证据缺口清单（设计的输入，不是设计的产出）

| 缺口 | 出处 | 影响面 |
|---|---|---|
| X 的全部 CONFIG 面板「未验」 | `X_DOM_ANALYSIS.md` §3.5.1 / §3.5.2 每行回读判据都写「未验」 | X 的 8 个 CONFIG 控件 + `Schedule post` 的日期/时间 DOM |
| X `Tag location` 本账号禁用 | 同上 #6 | 该控件在本人账号下不可验 |
| 小红书 33 个控件全部 bundle 推断、未上真机 | `XHS_DOM_ANALYSIS.md` §3.5 抬头 | 全部；且**未传媒体时表单不在 DOM**（§3.5.3 ②：四个 tab 全都「先传媒体才出表单」） |
| 小红书 `xhs-publish-btn` 闭阴影 + `submit-text` 属性 | 同上 §3.5.5，标注【bundle】未验 | 定时发布的**最强回读判据**本身未验 |
| 小红书「原创声明 → 来源转载禁用」联动 | 同上 §3.5.3 ③，**只能等用户手动开一次再复跑** | 原创声明与内容类型声明的回读判据 |
| 公众号编目 0（登录态失效，编辑器页没打开） | `WECHAT_DOM_ANALYSIS.md` §四，11 项全标「真机待验」 | 公众号全部；且「发表时间」依赖先展开「发布形式」= 点一次发布类按钮，**与红线冲突**（§六.3） |
| `div.wrapper` 类名歧义 | `XHS_DOM_ANALYSIS.md` §3.5.2 末 | 所有 L1 都必须先用分区容器或文本收窄 |

### 8.2 可安全实现（当前实现阶段）——不依赖任何缺失证据

| 项 | 为什么不依赖证据 |
|---|---|
| 信封 schema + `normalizeControls` | 纯形状；「旧稿件无控件」与「键空则不出现」都用现有测试钉 |
| `PLATFORM_TABLE.controls` 全表声明 | **声明不等于实现**。`impl:false` 的条目不需要任何填入路径，只需要「它存在、危不危险、证据在哪」——而这三样编目已经给了 |
| skill 镜像 + 跨文件锁 + `evidence` 指针断言 | 数据搬运 + 文件存在性检查 |
| CLI `--set` / `--confirm-risky` / `controls` 子命令 | 纯函数 + 退出码；顺带修掉 `--schedual` 静默丢弃 |
| 六态状态机（`unsupported` / `refused_unknown` / `not_implemented` / `needs_confirm` / `applied` / `failed`） | 前四个态**根本不需要碰页面**——查表就能判，jsdom 里全可测 |
| `clickControl` 结构闸三条规则 | 判据是 DOM 结构（阴影根、可访问名、选择器作用域），不依赖任何面板内部 |
| 预览卡勾选区 + 两趟填入 | 面板是插件自己的 DOM，假页可验 |
| 回执 `controls` 字段 | 宿主是 payload 无关的透传 |
| `setSelectValue` 不调 `focus()` 的规则 | 规则本身可测（focus 计数为 0）；**哪个平台的下拉不聚焦就不注册**留给 后续接入阶段判 |

**当前实现阶段结束时：`impl:true` 的控件数量是 0。** 这正是用户批准的「先做通用 schema」——
schema 落地、编目落地、门落地，一个控件都不自动填。

### 8.3 必须等（后续接入阶段）——按证据强度排序接入

| 顺序 | 控件 | 等的证据 | 为什么它排这个位置 |
|---|---|---|---|
| 1 | 小红书 `定时发布` | 真机传一张图 → 表单渲染 → 只读验 `xhs-publish-btn` 的 `submit-text` 属性能不能读、开开关后变不变（`XHS_DOM_ANALYSIS.md` §3.5.6 已写好复判脚本 `xhs-aux-06.mjs`） | 价值最高；回读判据是**宿主属性**而非阴影内 DOM，是全部编目里最硬的一条；且它同时是 RISKY 门的第一个真实用户——门要尽早被真东西压一次 |
| 2 | 小红书 `原创声明` | 用户手动开一次开关 → 复跑探针看 `来源转载` 是不是真被禁用 | `toggle` 形状最简单（回读 = `checked`）；联动效应已知，回读判据要容忍「选项读不到」而不是判失败 |
| 3 | 小红书 `评论权限` / `公开可见` | 同上真机轮 | `select` 形状，回读 = 选中后显示选项文案；`公开可见` 有「被平台锁住」的状态要容忍 |
| 4 | X `Everyone can reply` | 点开后面板的只读快照（本轮没有） | X 侧唯一「语义明确 + 副作用仅限回复范围」的候选；但 `impl:false` 期间它连点击都不该发生 |
| — | 公众号全部 | 用户在 ego 浏览器登录一次 + 跑 `wechat-aux-probe.mjs`（已写好，未跑） | 编目 0；且「发表时间」的展开路径与红线冲突，**可能最终设计成「永不接入」** |
| — | X 的 `Schedule post`、GIF、Poll、Emoji、Content disclosure | 各自面板的只读快照 | 全部「未验」；`Schedule post` 还叠 RISKY |

**「必须等」的判定标准写成规则**（免得实现时临场放宽）：一个控件要变成 `impl:true`，
必须同时满足——

1. 三层选择器在**真机**（不是 bundle、不是合成 DOM）上都命中过；
2. 回读判据在真机上被**反向**验过（填入成功时判据成立、填入失败时判据不成立）；
3. 不需要 focus 一个会触发副作用（定位授权）的元素，除非那个授权已被用户显式给过；
4. 不在闭阴影根里；
5. 平台侧没有已知的「被锁住」状态会把它变成假失败。

### 8.4 明确不做的事

- **不把 UNKNOWN 级控件纳入自动填充**。`addButton` / `unsentButton` / `app-bar-close`
  （X）、`选择群聊` / `关联直播预告` / `暂存离开`（小红书）全部 `safety:'UNKNOWN'`，
  这个域的含义就是「插件不自动碰」。它们进表只是为了**把拒绝说清楚**
  （`refused_unknown` 比「控件不存在」准确得多），不是为了将来顺手接上。
- **不做「控件预览」**（读当前发布页上各控件现值展示给用户）。有价值，但它是另一条
  链（只读探测），与本信封无关，别混进来。
- **不改 `content.js`（公众号正文注入）一行**。控件只走 `content-xhs.js` /
  `content-x.js` + `platform-shell.js`。

---

## 九、最可能被推翻的一个设计决策

**「`controls` 映射放进 `PLATFORM_TABLE`，于是 skill 镜像要背整个控件表。」**

为什么它最可能被推翻：它直接顶着你提出的那个担忧（「镜像怎么同步、跨文件逐字锁定
会不会被打破」）。小红书 33 个控件 × 5 个字段 = 一份 165 行的镜像字面量，
`t_pubkit_skill.js` 里那条 `JSON.stringify` 比对一旦红，报错信息是一大坨 JSON diff，
定位成本不低。一个合理的替代方案是「控件表单独一个文件，`PLATFORM_TABLE` 里只放
指针」，它把镜像体积砍到只剩一份指针表。

我仍然选现在的方案，理由在 §3.6：那会造出**第二份平台契约**，而这份仓库从
`platform-adapters.js:5-8` 到 `skill/pubkit/lib/platforms.js:3-11` 到
`PUBKIT_PROTOCOL.md:93` 反复说的是「契约只有一份」。镜像体积是成本，契约分裂是
正确性。

**需要提前标出改变它的触发条件**：如果 后续接入阶段接入到第 4 个平台（比如视频号），
镜像字面量翻倍且跨文件锁的红开始难读，那就该重开这个决策——那时正确的做法很可能不是
「拆文件」，而是「让 skill 侧不再镜像控件表，改为 `cli.js controls` 在运行时问插件」
（加一个 `chrome.runtime` 消息，或者让 CLI 直接 `require` 插件那份——
`t_platform_content.js:73-76` 已经示范了 node 侧 require `platform-adapters.js`
不会改变插件行为）。到那之前，拆文件是把一个成本换成一个 bug 源。

---

## 十、与提问描述不符的事实

按你的要求，直接说。

1. **`PLATFORM_TABLE` 的镜像比你说的多一份，而且它不受本文影响。**
   你说的是两份（skill + popup），实际代码里有**三处**平台契约副本：
   `plugin/background/platform-adapters.js`（事实源）、
   `skill/pubkit/lib/platforms.js`（镜像）、
   `plugin/popup/popup.js:15-19`（只有 `id/label/short/url` 的残缺镜像）。
   还有**第四处**：`tools/probe-xhs-publish.js:754` 硬编码了一份
   `contractExpected: {url, titleLimit:20, textLimit:1000, imageLimit:18, topicMode:'inline'}`。
   它只出现在探针的 S1 输出里给人对照，**没有任何测试锁它**——这是一处现存的口径
   漂移风险，与本文无关但值得记一笔。

2. **`t_pubkit_skill.js` 对 popup 镜像的锁是正则解析，不是对象比对。**
   `tests/t_pubkit_skill.js:141` 那条正则按 `{id,label,short,url}` 的固定形状匹配。
   这意味着 `controls` 加在平台行的任何位置都不会破坏它——**这是本文选择
   「popup 不带控件表」的主要依据**，也意味着你的担忧「跨文件逐字锁定会不会被
   你的设计打破」的答案是：popup 那一侧不会，skill 那一侧要新增比对但不动现有的。

3. **spool v2 当前没有任何控件相关字段——你描述得对。**
   `PUBKIT_PROTOCOL.md:61-71` 的九个字段（`version/platform/targetBrowser/id/title/
   html/cover/images/tags/createdAt`）就是全部，`buildPublishPayload`
   （`publish.js:194-207`）产出的键与它逐字一致，没有藏着未文档化的控件字段。

4. **安全分级在代码里只有一道实现，没有第二套。**
   `platform-shell.js:54-59` 的 `PUBLISH_SELECTORS` + `PUBLISH_TEXT` 是唯一的代码实现；
   三份 DOM 分析文档里的分级表是**文档**，不是第二套实现。所以「在某处已经有一套
   不同的实现」这个担心不成立——但要补一句：**`PUBLISH_TEXT` 里的 `post` 让
   `isPublishControl` 把 `Schedule post` 和 `Add post` 一并拒了**，这是既有的
   意外收获（`X_DOM_ANALYSIS.md` §3.5.3 末尾记着），本文把它变成显式设计而不是
   继续当意外。

5. **`slotForDraft` 的现有测试查键序——而且它保持绿，靠的正是 §2.5 的 `delete` 模式。**
   `t_platform_adapters.js` 的「产物槽字段完整性」块里有一条 `Object.keys(slot).join(',')`
   断言，把键序逐字钉在 `platform,html,title,autoInject,draft,saveDraft,draftId,
   targetTabId,writtenAt,plan`；旁边那批「缺省逐字一致」才是 9 条单字段断言。
   所以给槽加 `controls` **会**碰那条键序断言——除非 `controls` 空值时整个键不出现
   （§2.5 的 `delete` 先例）。结论不变（仍然按「非空才落」做，理由是存储里旧槽与新槽
   该长得一样），但理由要说对：不是「没有键序断言所以更松」，而是「键序断言保持绿，
   靠的正是设计自己主张的那个模式」——这条模式因此从「惯例」升级成「被断言钉住的契约」。

6. **`cli.js` 的 `parseArgs` 今天会静默丢弃拼错的 flag。**
   `cli.js:35-58`：不在 `VALUE_FLAGS` 且不含 `=` 的 `--xxx` 直接进 `args._`。
   `publish out.html --schedual 20:00` 会成功投递并**忽略** `--schedual`。
   这不是本文要修的 bug，但它是 §5.1 选 `--set` 而不是逐控件 flag 的实证之一——
   逐控件 flag 会把这类静默丢弃复制 N 份。

7. **「暂存离开」按文案规则是 `CONFIG`，但它是真实写入。**
   `XHS_DOM_ANALYSIS.md` §3.5.4 原话：「唯一一个『看起来是配置、其实是真实写入』的控件」。
   本文因此把它归 `UNKNOWN` 而不是 `CONFIG`——这是对文档规则的一处**有意偏离**，
   理由是 `CONFIG` 的定义（「可以填/读，但必须有回读」）套在一个会写草稿箱的按钮上
   会给出错误的许可。若你认为该维持文档的规则原样，这一条是设计里最该先吵的地方。
