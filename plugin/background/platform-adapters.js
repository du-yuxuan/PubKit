// ──────────────────────────────────────────────────────
// 平台适配层——PubKit 多平台计划的**唯一平台契约**
//
// 为什么单独一个文件、为什么全是数据表 + 纯函数：
// 「哪篇稿件送去哪个发布页、标题/正文/图片/话题各按什么上限组装」是唯一一份
// 真相源。service worker（路由）与将来的平台内容脚本（content-xhs.js /
// content-x.js，G4）都只查这里，不各自维护一份平台清单——两份清单必然漂移，
// 而漂移的表现是「标题超限被静默截断」「图片超上限还硬塞」这类用户侧怪事。
//
// 双加载方式（不引入打包步骤，与 fill-rules.js 同一套）：
//   · service worker：importScripts('platform-adapters.js') → 顶层函数/常量
//     进 worker 全局作用域，与 fill-rules.js 的函数同名并存、直接互调；
//   · node / CommonJS：文件末尾的 module.exports（SW 里没有 module，那段被跳过）。
//
// 纯函数约定：不碰 chrome 的 API、不碰 DOM、不读时钟。唯一的时钟读取是
// slotForDraft 的 writtenAt 缺省值（调用方不传时才取当前时间）。
// ──────────────────────────────────────────────────────

// ── 辅助控件信封（controls）────────────────────────────
//
// 设计文档：docs/CONTROLS_ENVELOPE.md（已评审通过）。本文件实现的是 Phase 2a 的
// **第一部分**：信封 schema + PLATFORM_TABLE 全表声明。**可自动填充的控件集合为空**
// ——全表 impl:false，一个控件都不接（设计 §八.2）。
//
// 三条边界（设计 §一，继承既有红线，这里只复述不重立）：
//   ① 只填不发——platform-shell.js 的 denylist 继续生效；
//   ② 不静默——任何填不上都进 notes，不截断、不猜、不假成功；
//   ③ UNKNOWN 级控件不进自动填充范围——语义拿不准的，宁可声明了不接，也不接。
//
// ── 协议面上的形状（设计 §2.1 / §2.2）──
// payload 顶层一个 controls 映射，条目**只有 {kind, value}**：
//   { controls: { schedule: {kind:'datetime', value:'2026-11-20T20:00:00+08:00'} } }
// · 控件 id 是**映射的键**，不在条目里（同一 id 写两处必然漂移）；
// · `safety` **不在 payload 里**：安全级以本表为权威，payload 再放一份只会制造
//   「谁说话算数」的问题；
// · `confirm` **不在 payload 里**：RISKY 的确认门必须是一道人能摸到的闸（预览卡
//   上的显式勾选），任何能把它写进 payload 的通道都会让闸失效（设计 §4.2）。
//
// ── 表里的形状（设计 §3.1）──
// 每个平台行的 controls 映射：id → {kind, safety, impl, warn?, evidence}
//   kind      值类型标签（域见 CONTROL_KINDS）
//   safety    CONFIG / RISKY / UNKNOWN——**这个域里没有 PUBLISH**（设计 §3.3：
//             发布类只归 denylist，于是「无法通过控件通道请求插件点发布」是一条
//             恒真式，而不是一条要靠 if 守住的规则）
//   impl      这个控件有没有可用的填入路径。false = 已编目、未接入
//   warn      人类可读的后果说明；请求该控件时逐字进 notes / 预览卡
//   evidence  回读判据与选择器的**指针**（设计 §3.2）——判据本身不抄进表，
//             抄进来只会造出第二份会过期的文档
//
// safety 与 impl 是两个独立的轴，别合起来：「碰它危不危险」与「现在接不接」
// 是两个问题（小红书「选择群聊」正是只能靠两个轴才能表达的东西）。

// kind 的域（设计 §2.2 / §3.1）。前六个是「有值类型的控件」，与 payload 的 kind
// 同域、**表是权威**（不一致时按表归一并进 notes）；第七个 '—' 是设计 §3.5 表里
// 对「没有值类型的控件」的字面写法（纯动作按钮 / 文件输入：小红书的「暂存离开」、
// X 的 Add post / Drafts / Close、公众号的「封面」）。它的含义是**这个控件永远
// 进不了 payload**，不是第七种值类型——所以 normalizeControls 收它，表里认它。
const CONTROL_KINDS = ['toggle', 'select', 'datetime', 'text', 'number', 'menu', '—'];

// Phase 2a 允许进 payload 的 kind（设计 §2.2：「只允许 toggle / select / datetime
// 进入 payload，其余见 §8」）。text / number / menu 等 Phase 2b 真机证据补齐后再放：
// 表里可以先声明它们（impl:false），但 payload 收不了——这是**故意**的，
// 让「编目」与「可送达」在两处分别可见。
const PAYLOAD_KINDS = ['toggle', 'select', 'datetime'];

// kind → value 的合法 JS 类型（设计 §2.2 的类型列）。
//   toggle → 布尔；select → **选项文案**（不是 option.value）；datetime → 带偏移的 ISO-8601
const CONTROL_VALUE_TYPES = {
  toggle: 'boolean',
  select: 'string',
  datetime: 'string'
};

// safety 的域。**没有 PUBLISH**（设计 §3.3）。
const CONTROL_SAFETIES = ['CONFIG', 'RISKY', 'UNKNOWN'];

// evidence 指针的三种证据强度（设计 §八.1 的缺口清单就是按这个切的）。同一个
// 「已编目」在三种强度下的可信度差得很远，所以强度必须写在指针里、可被测试锁：
//   real-device      真机已登录态下的只读 DOM 快照直接看到的
//   bundle-inferred  从平台自己的 JS bundle 只读扒出来的类名/文案/组件结构，
//                     没在真机 DOM 上复核过（平台随时可能改）
//   unverified       纯候选，一条都没上过真机
// 当前分布：X 的 10 个 = real-device（§3.5 是真机只读编目）；小红书的 29 个 =
// bundle-inferred（§3.5 抬头：未传媒体时表单不在 DOM）；公众号的 10 个 =
// unverified（§四.1 抬头：全部真机待验）。
const EVIDENCE_STRENGTHS = ['real-device', 'bundle-inferred', 'unverified'];

// ── 平台表 ────────────────────────────────────────────
//
// 字段与「平台适配契约」表逐字对应：
//   id          稳定平台 id（payload.platform 归一后的值）
//   label       中文名（用户可见：失败台账、详情文案、badge 提示）
//   url         发布页 URL。wechat 是 null——它的 URL 由 service worker 既有的
//              buildEditorUrl 生成（必须带 token），本文件不复制那份基底
//              （见 WECHAT_EDITOR_URL_BASE 与 routeForPlatform 的说明）
//   urlNeedsToken  开页前是否必须拿到 token（只有 wechat）
//   titleLimit  标题上限（字符数）。0 = 平台没有独立标题字段（X）；null = 无上限
//   bodyMode    'html' = 正文区吃 HTML 原文；'plainText' = 正文区吃纯文本
//   textLimit   正文上限（字符数）；null = 无上限
//   imageLimit  图片上限（张）；null = 无上限
//   topicMode   话题标签形态：'inline' = 正文内 #token；null = 平台不接话题
//   controls    辅助控件声明表（id → {kind, safety, impl, warn?, evidence}），
//               形状与 Phase 2a 的范围见上方「辅助控件信封」一节
//
// 上限都是**平台规则**，不是产品偏好：改任何一个都要有出处（平台文档 / 实测），
// 并在 docs/PUBKIT_PROTOCOL.md 的平台取值表同步。
const PLATFORM_TABLE = [
  {
    id: 'wechat',
    label: '微信公众号',
    url: null,
    urlNeedsToken: true,
    titleLimit: 64,
    bodyMode: 'html',
    textLimit: null,
    imageLimit: null,
    topicMode: null,
    // 辅助控件（设计 §3.5 公众号表，出处 docs/WECHAT_DOM_ANALYSIS.md §四.1）。
    // **11 项候选里只进 10 项**：`发布形式`（#10）是 PUBLISH，归 denylist 不归
    // 注册表（设计 §3.3）。全部真机待验 → evidence 一律 (unverified)。
    controls: {
      digest: {
        kind: 'text',
        safety: 'CONFIG',
        impl: false,
        warn: '自动截取与手动填的优先级未验',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #1 (unverified)'
      },
      cover: {
        // kind 是 '—'：封面是文件输入还是弹层未定（文档 §六.2 标 UNKNOWN），
        // 没有值类型可言。它也不是第二条图片路径——images 通道已经实现那个。
        kind: '—',
        safety: 'CONFIG',
        impl: false,
        warn: '文件输入还是弹层未定（§六.2 标 `UNKNOWN`）',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #2 (unverified)'
      },
      collection: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #3 (unverified)'
      },
      author: {
        kind: 'text',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #4 (unverified)'
      },
      source_url: {
        kind: 'text',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #5 (unverified)'
      },
      original: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        warn: '打开后通常要补原创声明信息，表单未验',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #6 (unverified)'
      },
      reward: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        warn: '大概率依赖「声明原创」先打开',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #7 (unverified)'
      },
      comment: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #8 (unverified)'
      },
      topic: {
        kind: 'text',
        safety: 'CONFIG',
        impl: false,
        warn: '`topicMode: null` 意味着正文里的 `#token` 不会自动进这里',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #9 (unverified)'
      },
      schedule: {
        kind: 'datetime',
        safety: 'RISKY',
        impl: false,
        warn: '依赖先展开「发布形式」弹层，而展开它要点一次发布类按钮 → 与红线冲突'
          + '（`WECHAT_DOM_ANALYSIS.md` §六.3），可能最终设计成「永不接入」',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #11 (unverified)'
      }
    }
  },
  {
    id: 'xhs',
    label: '小红书',
    // 必须带 ?target=image，这是真机实测（2026-11-15）的结论：
    // 裸 /publish/publish 默认落在「上传视频」tab——那一页只有视频上传提示，
    // 标题框/正文区根本不在 DOM 里，五组标题/正文选择器全部落空（探针 S2/S3
    // matchCount 全 0）。只有 ?target=image 会切到「上传图文」tab：文件输入
    // accept 变成 .jpg/.jpeg/.png/.webp 且可多选，标题/正文才随上传渲染出来。
    // 不把 URL 当唯一依赖：content-xhs.js 另有「点 上传图文 tab」兜底（见那里）。
    url: 'https://creator.xiaohongshu.com/publish/publish?target=image',
    urlNeedsToken: false,
    titleLimit: 20,
    bodyMode: 'plainText',
    textLimit: 1000,
    imageLimit: 18,
    topicMode: 'inline',
    // 辅助控件（设计 §3.5 小红书表，出处 docs/XHS_DOM_ANALYSIS.md §3.5.2）。
    // 分组字母 = 文档 §3.5.2 的 A–E 五个分区；**刻意不进注册表的编目项**见设计
    // §3.5 末尾那张表（上传区按钮走 images 通道、话题/@ 不需要点按钮、只读项、
    // PUBLISH 主键归 denylist、tab 栏与折叠是页面导航）。
    // 全表 bundle 推断（§3.5 抬头：未传媒体时表单不在 DOM）→ evidence 一律
    // (bundle-inferred)。
    controls: {
      // ── A. 正文框正下方那一排（div.bottom-wrapper > div.btns）──
      topic_template: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 A (bundle-inferred)'
      },
      emoticons: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '面板 Teleport 到 `body` 下',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 A (bundle-inferred)'
      },
      timestamp: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 A (bundle-inferred)'
      },
      // ── B. 「内容设置」分区 ──
      original: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        warn: '开启会禁用「内容类型声明 → 来源转载」；视频 <10s 时开关本身禁用',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      declaration: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        warn: '选 `自主拍摄` / `来源转载` 会各弹一个模态要补信息',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      collection: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      co_creation: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '会改作者署名',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      chapter: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      short_drama: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      // ── C. 「添加组件」分区 ──
      geo: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        warn: '聚焦会触发 `navigator.geolocation.getCurrentPosition`（3s 超时）→'
          + ' 一次定位授权请求；多 POI 时「暂不支持多POI修改」',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      group: {
        // 文档原文建议按 RISKY 对待（语义是把笔记绑定到群聊 = 改分发面）。
        // safety:'RISKY' 是为了**将来接上时自动继承门**，不是为了现在能填。
        kind: 'select',
        safety: 'RISKY',
        impl: false,
        warn: '把笔记绑定到群聊 = 改分发面，看不出会不会推给群成员',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      vote: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '发布后问题与选项不可改',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      live_preview: {
        kind: 'menu',
        safety: 'UNKNOWN',
        impl: false,
        warn: '关联外部直播计划，看不出会不会通知已预约用户',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      next_live: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      red_circle: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      relate_note: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      relate_podcast: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      route: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '清除路线后才允许添加地点',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      file: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      game: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      marker: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      // ── D. 「更多设置」分区 ──
      schedule: {
        kind: 'datetime',
        safety: 'RISKY',
        impl: false,
        warn: '会让笔记在未来自动发出；北京时间，未来 1 小时～14 天；'
          + '发布键文案会变成「定时发布」',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      allow_copy: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      allow_duet: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      comment_scope: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      visibility: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        warn: '「只给谁看 / 不给谁看」会开 `SelectUserModal`；'
          + '内容合作订单会把它锁成公开',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      pro_review: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      gift: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        warn: '改留言会弹「将更新所有笔记的礼物留言」——跨笔记生效',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      // ── E. 底部操作条与页级控件 ──
      save_draft: {
        // 文档 §3.5.2 E 按文案规则把它落 `CONFIG`，但同一行的备注原话是「插件应当作
        // 『不可点击』处理」。设计 §3.3 裁定它归 UNKNOWN：`CONFIG` 的定义（「可以填/读，
        // 但必须有回读」）套在一个会写草稿箱的按钮上会给出错误的许可。这正是 UNKNOWN
        // 这一级的用途——语义拿不准的不自动碰，哪怕文案规则说它是配置。
        kind: '—',
        safety: 'UNKNOWN',
        impl: false,
        warn: '唯一「看起来是配置、其实是真实写入」的控件：会把当前内容写进草稿箱',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 E (bundle-inferred)'
      }
    }
  },
  {
    id: 'x',
    label: 'X',
    // 这个 URL 是**不带正文**的发布页（popup 的「打开发布页」按钮 + t_pubkit_skill.js
    // 的镜像比对都认它）。带正文的稿件不走它，走 routeForPlatform 现拼的 Web Intent
    // （X_INTENT_BASE）——程序化写入 DraftJS 真机实测全部不可靠，见 X_INTENT_BASE 上方。
    url: 'https://x.com/compose/post',
    urlNeedsToken: false,
    titleLimit: 0,
    bodyMode: 'plainText',
    textLimit: 280,
    imageLimit: 4,
    topicMode: 'inline',
    // 辅助控件（设计 §3.5 X 表，出处 docs/X_DOM_ANALYSIS.md §3.5.1 / §3.5.2，
    // 行号用文档表格里的 #）。**15 项候选里只进 10 项**：`Add photos or video`
    // 与隐藏 fileInput 已经由 images 通道实现（走 controls 会变成第二条图片路径），
    // `Previous`/`Next` 与字数环是只读/只滚动，`Post` 是 PUBLISH 归 denylist
    // （设计 §3.3 与 §3.5 末尾那张「刻意不进注册表」的表）。
    // §3.5 是**真机只读编目**（已登录态下的 DOM 快照）→ evidence 一律 (real-device)。
    // 注意这与「面板未验」不矛盾：控件**存在与其可访问名**是真机看到的，
    // 点开后面板的 DOM 一条都没有（文档 §3.5.5 的未验清单）——所以全部 impl:false。
    controls: {
      // ── §3.5.1 工具栏内 ──
      'x.gif': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #2 (real-device)'
      },
      'x.poll': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #3 (real-device)'
      },
      'x.emoji': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #4 (real-device)'
      },
      'x.schedule': {
        kind: 'datetime',
        safety: 'RISKY',
        impl: false,
        warn: '会让帖子在未来自动发出',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #5 (real-device)'
      },
      'x.geo': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '本账号下 `disabled=true / aria-disabled=true`，点不了',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #6 (real-device)'
      },
      'x.disclosure': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '定性是推断的（文档标「CONFIG（推断）」）',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #7 (real-device)'
      },
      // ── §3.5.2 工具栏外 / 条件控件 ──
      'x.reply_scope': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.2 #9 (real-device)'
      },
      'x.add_post': {
        // 文档 #10：不是填入目标，点了会改变 composer 数量和发布结构，后果未验。
        kind: '—',
        safety: 'UNKNOWN',
        impl: false,
        warn: '点了会改 composer 数量与发布结构',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.2 #10 (real-device)'
      },
      'x.drafts': {
        kind: '—',
        safety: 'UNKNOWN',
        impl: false,
        warn: '点开可能加载/切换草稿、替换当前 composer 内容',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.2 #11 (real-device)'
      },
      'x.close': {
        kind: '—',
        safety: 'UNKNOWN',
        impl: false,
        warn: '关闭 composer，可能丢弃内容',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.2 #12 (real-device)'
      }
    }
  }
];

// 平台别名：用户/Agent 侧怎么写都能归一到稳定 id。
// 键统一小写后匹配（'X' / 'XHS' 都认）；中文别名原样。
// 未知值不在表里 → normalizePlatform 返回 null（**不抛错**：路由层要用它做
// 明确拒绝，抛错会让宿主那一侧变成一个未捕获异常而不是一条可读失败）。
const PLATFORM_ALIASES = {
  wechat: 'wechat',
  mp: 'wechat',
  xhs: 'xhs',
  xiaohongshu: 'xhs',
  rednote: 'xhs',
  '小红书': 'xhs',
  x: 'x',
  twitter: 'x',
  tweet: 'x',
  'x.com': 'x'
};

// 微信编辑器 URL 的基底。与 service-worker.js 的 EDITOR_URL_BASE 必须逐字一致：
// type=10 是真机实测值（type=77 的新建文章页报「系统错误(200004)」，正文区根本
// 不渲染）。t_platform_adapters.js 有一条跨文件断言锁这个相等。
const WECHAT_EDITOR_URL_BASE =
  'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10';

// X 的官方 Web Intent 基底。
//
// 为什么 X 的发布页 URL 有**两个**形态（2026-11-15 真机返工的结论，详见
// docs/X_DOM_ANALYSIS.md §四 的「2026-11-15 更正」）：
//   · 表里那个 `https://x.com/compose/post` 是**不带正文**的发布页。popup 的
//     「打开发布页」按钮用它（那边手上只有平台 id，没有稿件正文），t_pubkit_skill.js
//     的镜像比对也认它——所以表里的值一个字不动。
//   · 带正文的稿件必须走 `https://x.com/intent/post?text=…&hashtags=…`：文字由
//     **X 自己的代码**填进发布框，内部状态天然正确。程序化写入 DraftJS 在真机上
//     全部不可靠（DOM 读回正确，而 X 点发布时用的是另一份内部状态）。
// 所以 intent URL 不进表，在这里按调用方给的正文现拼——表是静态契约，URL 是路由结果。
const X_INTENT_BASE = 'https://x.com/intent/post';

// no_token 的用户文案。与 service-worker.js handleImport 里的那一份逐字一致
// （抽成常量只为一份来源；SW 改成引用它，字符串本身一个字节都没动）。
const NO_TOKEN_DETAIL = '没有找到公众号后台的登录凭据，无法打开编辑器。'
  + '请先在同一个浏览器里登录并打开一次 mp.weixin.qq.com（让地址栏出现 token=），再回来点导入。';

// ── fill-rules 的引用（复用，不复制一份）────────────────
//
// 标题推导、正文纯文本剥取、话题标签提取的规则都在 fill-rules.js 里，本文件只
// 调用不重写。三种加载方式下取同一份实现：
//   · node/CommonJS：require 同一个文件（fill-rules.js 末尾有对应的出口）；
//   · SW：importScripts('fill-rules.js') 之后它的顶层函数就在同一全局作用域；
//   · 与本文件一起被 eval 进同一个作用域（单测的沙箱）：同样按名可取。
//
// **惰性解析**（首次用时才取）：加载期不碰规则函数，本文件被装进一个 fill-rules
// 尚未在场的上下文时不会在加载期炸。探测用 typeof（对未声明标识符不抛
// ReferenceError），取不到就给一句可读的报错——调用方（handleDraft 的 try/catch）
// 会把它变成明确的失败，而不是一堆栈。
let __pubkitRules = null;
function pubkitRules() {
  if (__pubkitRules) return __pubkitRules;
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
    try {
      const r = require('./fill-rules.js');
      if (r && typeof r.htmlToPlainText === 'function') { __pubkitRules = r; return __pubkitRules; }
    } catch (e) { /* 落到下面的按名探测 */ }
  }
  if (typeof htmlToPlainText === 'function') {
    __pubkitRules = {
      firstTitleFromHtml: firstTitleFromHtml,
      firstSentence: firstSentence,
      startsWithLine: startsWithLine,
      htmlToPlainText: htmlToPlainText,
      extractTags: extractTags
    };
    return __pubkitRules;
  }
  throw new Error('fill-rules 不在场：platform-adapters 复用不到标题推导/纯文本规则'
    + '（SW 里检查 importScripts(\'fill-rules.js\') 是否成功）');
}

// 深拷贝 + 逐层冻结：调用方拿到的副本改不动表。改表会让所有平台的上限静默
// 漂移，而这种漂移在用户侧的表现是「填入的内容莫名其妙被改过」。
function frozenCopy(v) {
  if (Array.isArray(v)) return Object.freeze(v.map(frozenCopy));
  if (v && typeof v === 'object') {
    const o = {};
    Object.keys(v).forEach((k) => { o[k] = frozenCopy(v[k]); });
    return Object.freeze(o);
  }
  return v;
}

// 平台归一。返回稳定 id（'wechat' / 'xhs' / 'x'）或 null（未知）。
// 不抛错——见 PLATFORM_ALIASES 上方的说明。
function normalizePlatform(value) {
  if (value == null) return null;
  const key = String(value).trim().toLowerCase();
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(PLATFORM_ALIASES, key)
    ? PLATFORM_ALIASES[key]
    : null;
}

// 取平台表副本（冻结）。未知 id 返回 null。
function getPlatform(id) {
  const key = normalizePlatform(id);
  if (!key) return null;
  for (let i = 0; i < PLATFORM_TABLE.length; i++) {
    if (PLATFORM_TABLE[i].id === key) return frozenCopy(PLATFORM_TABLE[i]);
  }
  return null;
}

// 已接入平台的 id 列表（失败文案里列给用户看）。
function supportedPlatformIds() {
  return PLATFORM_TABLE.map((p) => p.id);
}

// 把用户传进来的平台值描述成一句人话（失败台账要能看出「传了个什么」）。
function describePlatformValue(value) {
  if (value == null) return '(未指定)';
  const s = String(value).trim();
  return s ? s : '(空)';
}

// 控件信封归一（插件侧，Phase 2a 唯一的入口校验）。
//
// 输入：payload.controls，形如 { [控件id]: {kind, value} }。
// 输出：{ [控件id]: {id, kind, value} }——**把映射的键填进条目**（设计 §2.2：
// 「线上最小、内部自描述」）。条目被拷贝出映射之后（进产物槽、进面板、进 notes）
// 会丢失自己的身份，所以内部形态必须自描述；线上仍然只有 kind + value 两个字段。
//
// **非法输入抛错，不静默丢**。静默丢的表现是「用户以为定时设上了，而插件从来没
// 收到过它」——这正是仓库红线里最难发现的那类失败。三种非法各给一句可读的话：
//   ① 形状不对（不是映射 / 条目不是对象）；
//   ② 条目带了 kind / value 之外的字段——`safety` 与 `confirm` 是重点，见下方；
//   ③ kind 不在 Phase 2a 的 payload 域里，或 value 的 JS 类型与 kind 不匹配。
//
// 注意本函数**不校验控件 id**：id 合不合法是「这个平台认不认」的平台表查询
// （controlsOf / controlIds），由调用方按设计 §6.2 的 `unsupported` 态处理——
// 在 CLI 侧还是退出码 1 的硬错误（§6.3）。归一层只管形状，不管平台。
function normalizeControls(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('controls 必须是 { 控件id: {kind, value} } 的映射（收到 '
      + (Array.isArray(raw) ? '数组' : typeof raw) + '）');
  }
  const out = {};
  const ids = Object.keys(raw);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const entry = raw[id];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('控件 ' + id + ' 的条目必须是 {kind, value} 对象（收到 '
        + (Array.isArray(entry) ? '数组' : typeof entry) + '）');
    }
    const keys = Object.keys(entry);
    for (let k = 0; k < keys.length; k++) {
      if (keys[k] !== 'kind' && keys[k] !== 'value') {
        throw new Error('控件 ' + id + ' 的条目只允许 kind / value 两个字段（收到 '
          + keys[k] + '）。safety 以 PLATFORM_TABLE 为权威、confirm 是预览卡上的'
          + '显式勾选，两者都不进 payload（docs/CONTROLS_ENVELOPE.md §2.2 / §4.2）');
      }
    }
    if (!Object.prototype.hasOwnProperty.call(entry, 'kind')) {
      throw new Error('控件 ' + id + ' 缺 kind 字段（合法值：'
        + PAYLOAD_KINDS.join(' / ') + '）');
    }
    if (!Object.prototype.hasOwnProperty.call(entry, 'value')) {
      throw new Error('控件 ' + id + ' 缺 value 字段');
    }
    const kind = entry.kind;
    if (PAYLOAD_KINDS.indexOf(kind) < 0) {
      throw new Error('控件 ' + id + ' 的 kind 不合法：' + String(kind)
        + '（Phase 2a 只允许 ' + PAYLOAD_KINDS.join(' / ')
        + ' 进入 payload，见 docs/CONTROLS_ENVELOPE.md §2.2）');
    }
    const want = CONTROL_VALUE_TYPES[kind];
    const got = Array.isArray(entry.value) ? 'array' : typeof entry.value;
    if (got !== want) {
      throw new Error('控件 ' + id + ' 的 value 类型与 kind 不符：kind 是 ' + kind
        + '，value 必须是 ' + want + '（收到 ' + got + '）');
    }
    out[id] = { id: id, kind: kind, value: entry.value };
  }
  return out;
}

// 取某个平台的控件表副本（冻结；随 getPlatform 的整份拷贝一起冻）。
// 未知平台 / 该平台没有 controls → {}（调用方按设计 §6.2 的 `unsupported` 处理）。
function controlsOf(platform) {
  const spec = getPlatform(platform);
  return (spec && spec.controls) ? spec.controls : {};
}

// 某个平台的控件 id 列表（失败文案里列给用户看；CLI 的「合法键」也走它）。
function controlIds(platform) {
  return Object.keys(controlsOf(platform));
}

// 标题回退链——与 fill-rules.js resolveFillPlan 内部同一套（逐字一致）：
//   payload.title → HTML 首个 h1/h2 → 正文首句
// t_platform_adapters.js 有一条断言锁「本函数与 resolveFillPlan 给出的标题
// 一致」，链条任一侧改动都会被抓住。
// 注意返回的是**未截断**的标题：截不截断由 composeText 按平台表决定，且超限
// 只上报不截断（见 composeText 的超限语义）。
function deriveTitle(payload) {
  const p = payload || {};
  const R = pubkitRules();
  const explicit = (typeof p.title === 'string') ? p.title.trim() : '';
  const html = p.html || '';
  return explicit || R.firstTitleFromHtml(html) || R.firstSentence(R.htmlToPlainText(html));
}

// 按平台组装要填进发布页的标题与正文。
//
// 复用 fill-rules 的标题推导与正文纯文本剥取（上面两个函数），不在这里写第二套
// 规则。X 的话题标签走 extractTags（与 fill-rules 同一实现）。
//
// **超限语义（本文件最重要的一条）**：超限时**绝不静默截断**。原样返回全文 +
// overLimit:true + 字符计数，由上层（预览卡 / 内容脚本）提示用户手改。
// 静默截断的代价是用户以为全文发出去了、平台只收到前 N 字——这类「看起来
// 成功」的失败最难发现，所以宁可在预览卡上红一条。
//
// 返回（字段序即文档序）：
//   platform       归一后的平台 id（未知/缺省按 wechat，与 fill-rules 一致）
//   title          填进标题框的内容；平台没有标题字段（titleLimit===0）→ ''
//   text           填进正文区的内容：bodyMode 'html' 给 HTML 原文，
//                  'plainText' 给剥好的纯文本；X 额外把**显式标题**折叠进正文
//                  首行（title + '\n\n' + text，无标题时不加空行）
//   tags           话题标签（payload.tags → 正文 #token，出现序去重）
//   charCount      text 的字符数（.length，与 fill-rules 的截断口径一致）
//   limit          正文上限（null = 无上限）
//   overLimit      正文是否超限
//   titleCharCount title 的字符数
//   titleLimit     标题上限（null = 无上限；0 = 平台没有标题字段）
//   titleOverLimit 标题是否超限
function composeText(platform, payload) {
  const p = payload || {};
  const id = normalizePlatform(platform) || 'wechat';
  const spec = getPlatform(id);
  const R = pubkitRules();

  const title = deriveTitle(p);
  const plain = R.htmlToPlainText(p.html || '');
  const tags = (Array.isArray(p.tags) && p.tags.length)
    ? p.tags.slice()
    : R.extractTags(plain);

  let text;
  if (spec.bodyMode === 'plainText') {
    if (spec.titleLimit === 0) {
      // X：平台没有独立标题字段，**作者显式给的标题**折进正文首行
      // （title + '\n\n' + text；无标题时不加空行）。
      // 只认 payload.title、不走标题推导链：推导出来的标题就是正文首句，
      // 折进去等于把第一段在原位重复一遍。
      const lead = (typeof p.title === 'string') ? p.title.trim() : '';
      // 正文首行**已经**是这个标题时不前插（2026-11-17 真机实测）：作者的 HTML
      // 常把标题写成正文第一个 <h1>，那时 plain 的第一块就是标题，再前插一遍
      // 发布框里就有两遍标题（真机「标题出现 3 次」的两个来源之一；另一个是
      // <head><title> 漏进纯文本，已在 fill-rules.js 的 htmlToPlainText 里修掉）。
      text = (lead && !R.startsWithLine(plain, lead)) ? lead + '\n\n' + plain : plain;
    } else {
      text = plain;
    }
  } else {
    text = String(p.html || '');
  }
  // 平台没有标题字段 → 不返回标题（内容脚本不会去找一个不存在的输入框）
  const outTitle = spec.titleLimit === 0 ? '' : title;

  const limit = spec.textLimit == null ? null : spec.textLimit;
  const titleLimit = spec.titleLimit == null ? null : spec.titleLimit;
  return {
    platform: id,
    title: outTitle,
    text: text,
    tags: tags,
    charCount: text.length,
    limit: limit,
    overLimit: limit != null && text.length > limit,
    titleCharCount: outTitle.length,
    titleLimit: titleLimit,
    titleOverLimit: titleLimit != null && outTitle.length > titleLimit
  };
}

// 微信编辑器 URL：优先用调用方传进来的（service worker 的 buildEditorUrl 结果，
// 它带 token 缓存回退），否则按 token 现拼一个。都没有 → 空串（无 token）。
function wechatEditorUrl(opts) {
  const o = opts || {};
  if (typeof o.url === 'string' && o.url) return o.url;
  const token = o.token == null ? '' : String(o.token);
  return token
    ? WECHAT_EDITOR_URL_BASE + '&token=' + encodeURIComponent(token) + '&lang=zh_CN'
    : '';
}

// X 的 hashtags 参数要传的**裸词**列表（不带 '#'，逗号分隔由 xIntentUrl 加）。
//
// 语义与 content-x.js 的 dedupeTags / hasTopic 逐条对齐，但**不能直接共用那份实现**：
// content-x.js 是 content script，只在页面上下文里加载；适配层要同时在 service worker
// （importScripts）和 node（require）里跑，两边都拿不到页面里的函数。共用的唯一办法是
// 把这两个函数搬进 platform-shell.js 再让适配层 require 它——那会给后台脚本引入一整份
// DOM/面板依赖。所以这里写一个等价的小函数，规则保持一致：
//   · 去空白、去前导 '#'；
//   · 出现序去重（重复话题只传一次）；
//   · **正文里已有的 '#话题' 不传**——X 会把 hashtags 参数展开成正文末尾的
//     '#科技 #AI '，作者已经在正文里写过的话题再传一遍就是重复话题。
function xHashtagParam(text, tags) {
  const body = text == null ? '' : String(text);
  const list = Array.isArray(tags) ? tags : (tags == null ? [] : [tags]);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    let t = list[i] == null ? '' : String(list[i]);
    t = t.replace(/^\s+|\s+$/g, '');
    if (t.charAt(0) === '#') t = t.slice(1);
    t = t.replace(/^\s+|\s+$/g, '');
    if (!t) continue;
    if (out.indexOf(t) >= 0) continue;
    // 正文里已经有这个话题了（作者手写的 #token）——再传一次 X 会追加第二份。
    if (body.indexOf('#' + t) >= 0) continue;
    out.push(t);
  }
  return out;
}

// X 的 Web Intent URL：text 用 encodeURIComponent 原样编码，hashtags 只在有话题时加。
//
// **超限不在这里截断**（280 字上限，仓库红线：截断必须写进 notes）。两个理由：
//   ① 静默截断的代价是用户以为全文发出去了、X 只收到前 N 字——这类「看起来成功」
//      的失败最难发现。超限上报走 composeText 的 overLimit → SW 的 notes → 面板红条，
//      那条链已经在，且字数是**完整的**；
//   ② 这里更不能截：截了之后 X 预填进框里的是截断版，内容脚本的回读校验
//      （sameText(读回, 稿件正文)）必然失配，于是面板报「没有预填成功」——
//      一个与实情不符的失败，比超限提示难排查得多。原样放至少让回读、面板字数、
//      X 自己的字数环三者对得上。
function xIntentUrl(text, tags) {
  const body = text == null ? '' : String(text);
  let url = X_INTENT_BASE + '?text=' + encodeURIComponent(body);
  const words = xHashtagParam(body, tags);
  if (words.length) url += '&hashtags=' + encodeURIComponent(words.join(','));
  return url;
}

// 路由决策：这个平台能不能送、送到哪个 URL。
//
// 返回 {ok:true, platform, label, url} 或 {ok:false, platform, reason, detail}。
// **不抛错**：未知平台 → ok:false + reason 'unsupported_platform'（reason 保持
// 不变——旧测试、popup 失败台账、用户文案都认它），由调用方明确拒绝。
//
// token 只对 wechat 有意义：编辑器 URL 不带 token，微信会跳「请重新登录」、
// 正文区永远不渲染（真机实测），所以拿不到就不开页。xhs/x 不要求 token——
// 它们的登录态由内容脚本检测（发布页自己会跳登录），SW 不猜。
function routeForPlatform(platform, opts) {
  const o = opts || {};
  const id = normalizePlatform(platform);
  if (!id) {
    return {
      ok: false,
      platform: null,
      reason: 'unsupported_platform',
      detail: '尚未接入的平台：' + describePlatformValue(platform)
        + '（当前支持 ' + supportedPlatformIds().join(' / ') + '）'
    };
  }
  const spec = getPlatform(id);
  if (spec.urlNeedsToken) {
    const url = wechatEditorUrl(o);
    if (!/[?&]token=/.test(url)) {
      return { ok: false, platform: id, reason: 'no_token', detail: NO_TOKEN_DETAIL };
    }
    return { ok: true, platform: id, label: spec.label, url: url };
  }
  // X：调用方带了正文、且这一档要自动填入 → 走官方 Web Intent，让 X 自己预填。
  //
  // 为什么值得单独一个分支：程序化写入 DraftJS 的每一条路在真机上都是坏的
  // （2026-11-15 多次实测，见 docs/X_DOM_ANALYSIS.md §四「2026-11-15 更正」）——
  // 用 DOM 读回当判据条条「成功」，用 X 自己的字数环当判据条条失败。Web Intent
  // 把填框这件事交给 X 的代码，内部状态天然正确，是真机上唯一可用的路径。
  //
  // 两个「不带正文」的退路，都退回表里的 compose/post：
  //   · 调用方没给正文（popup 的「打开发布页」按钮：它手上只有平台 id）；
  //   · autoInject === false / 'manual'（手动模式）。那一档的语义是「只画预览卡、
  //     等用户点一键填入」，把正文塞进 URL 会让用户还没点就看到发布框里有字。
  if (id === 'x') {
    const body = o.text == null ? '' : String(o.text);
    const auto = !(o.autoInject === false || o.autoInject === 'manual');
    if (body && auto) {
      return { ok: true, platform: id, label: spec.label, url: xIntentUrl(body, o.tags) };
    }
  }
  return { ok: true, platform: id, label: spec.label, url: spec.url };
}

// 组装要写进 storage 的产物槽。
//
// 字段顺序与缺省**与 service worker handleImport 原有的写槽逐字一致**，只多一个
// platform（xhs/x 的内容脚本靠它识别；读取侧把缺省当 wechat，兼容旧槽）。
// writtenAt 是 pruneStaleSlots 的清理依据，不能丢——调用方不传时取当前时间
// （单测里显式传，保证纯函数可断言）。
//
// controls（设计 §2.5）：与 plan **平级**，不做 plan.controls——plan 由 fill-rules
// 的 resolveFillPlan 产出，那是「标题/封面/标签/图片」的纯函数推导层，让它知道
// 「定时发布」会污染它的职责。**非空才落**：没有控件时这个键不出现，旧内容脚本
// 读到的槽与今天逐字节相同（与 targetBrowser 同一个先例）。
function slotForDraft(payload, opts) {
  const p = payload || {};
  const o = opts || {};
  const platform = normalizePlatform(o.platform) || normalizePlatform(p.platform) || 'wechat';
  const controls = normalizeControls(o.controls);
  const hasControls = Object.keys(controls).length > 0;
  const slot = {
    platform: platform,
    html: p.html,
    title: p.title || '',
    // autoInject 三态（与 handleImport 原有的解释逐字一致）：
    //   'manual'    —— 只画预览卡，等用户点「一键填入」
    //   false       —— 旧 SW 写进槽的值，content 侧要能与 'manual' 区分开
    //   缺省/其它   —— 按 true 处理（自动注入正文）
    autoInject: o.autoInject === 'manual' ? 'manual' : (o.autoInject !== false),
    draft: o.draft === true,
    // saveDraft：只有 === true 才置位（缺省 / undefined / 'true' / '1' 都是 false）
    saveDraft: o.saveDraft === true,
    draftId: o.draftId == null ? null : o.draftId,
    targetTabId: o.targetTabId == null ? null : o.targetTabId,
    writtenAt: o.writtenAt == null ? Date.now() : o.writtenAt,
    plan: o.plan || null,
    // 归一后的控件信封（键已填进条目）。空值时整个键不出现——与 targetBrowser
    // 在 publish.js 里的先例同一个形状：先占 undefined，落盘前 delete。
    controls: hasControls ? controls : undefined
  };
  if (!hasControls) delete slot.controls;
  return slot;
}

// CommonJS 出口（node 单测 / 工具链用）。SW 里没有 module，整段被跳过——
// 顶层函数经 importScripts 直接进全局，行为与加上这段之前完全一致。
// 表与别名表同样给冻结副本：连「直接拿出口改」这条缝也堵上。
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PLATFORM_TABLE: frozenCopy(PLATFORM_TABLE),
    PLATFORM_ALIASES: frozenCopy(PLATFORM_ALIASES),
    WECHAT_EDITOR_URL_BASE: WECHAT_EDITOR_URL_BASE,
    NO_TOKEN_DETAIL: NO_TOKEN_DETAIL,
    X_INTENT_BASE: X_INTENT_BASE,
    xHashtagParam: xHashtagParam,
    xIntentUrl: xIntentUrl,
    normalizePlatform: normalizePlatform,
    getPlatform: getPlatform,
    supportedPlatformIds: supportedPlatformIds,
    composeText: composeText,
    routeForPlatform: routeForPlatform,
    slotForDraft: slotForDraft,
    deriveTitle: deriveTitle,
    // 辅助控件信封（Phase 2a）
    CONTROL_KINDS: CONTROL_KINDS,
    PAYLOAD_KINDS: PAYLOAD_KINDS,
    CONTROL_VALUE_TYPES: CONTROL_VALUE_TYPES,
    CONTROL_SAFETIES: CONTROL_SAFETIES,
    EVIDENCE_STRENGTHS: EVIDENCE_STRENGTHS,
    normalizeControls: normalizeControls,
    controlsOf: controlsOf,
    controlIds: controlIds
  };
}
