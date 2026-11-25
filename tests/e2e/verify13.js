// verify13 — 「只在编辑器页注入面板」这条守卫的真实 Chrome 验收。
//
// 这个 suite 存在的理由：content.js 的守卫判据是「页面上存在**可见的可编辑
// 正文区**」，可见性靠 getClientRects() 与祖先链的 computed style 判定。
// 而 jsdom 没有布局引擎，getClientRects() 恒为空——tests/t_boot.js 验证的
// 是**代码分支**，不是**真实浏览器里的可见性行为**。真机上才可能出现
// 「祖先 display:none 的正文区被当成编辑器」这类只在布局引擎里才暴露的错判。
//
// 所以这里用真实 Chrome 复现真实后台实测到的 DOM 结构，逐个场景验证：
//   ① 编辑器页 → 挂载
//   ② 后台主页 → 不挂载
//   ③ 已发布文章页 → 不挂载（最关键：正文容器**也叫** .rich_media_content，
//      但页面上没有可编辑元素，contenteditable="true" 只出现在 CSS 字符串里）
//   ④ 只有标题区 ProseMirror → 不挂载（标题也是 ProseMirror，不能当成正文）
//   ⑤ 隐藏的正文区 → 不挂载（验证祖先链可见性判断：只查元素自身会漏）
//   ⑥ 容器改名但有可编辑正文区 → 仍挂载（微信会改类名，判据不能绑死类名）
//   ⑦ 编辑器迟到 → 延迟挂载（SPA 站内跳转，content script 不重跑）
//   ⑧ 非编辑器页上消息链路仍然活着（不能无响应，调用方不能永久悬着）
//   ⑨ 30 秒等待窗口之后的两条保证：编辑器迟到仍会挂载、超时后发消息立刻回执
//     （这一组要真等 30 秒的超时阈值，是本 suite 里最慢的一段）
//
// 一个必须知道的实现细节：content script 跑在扩展的 **isolated world**，
// 而 puppeteer 的 page.evaluate 跑在**主世界**。所以主世界里
// window.__mpInjector 恒为 undefined——它只存在于扩展的隔离世界里。
// 本 suite 用 CDP 切到扩展那个 execution context 去求值，才能真正断言
// 「调试 API 在 / 不在」。DOM 则是两个世界共享的，主世界直接查即可。
const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");
const os = require("os");

const EXT = path.join(__dirname, "..", "..", "plugin");
const CERT_DIR = path.join(__dirname, "certs");
const HOST = "mp.weixin.qq.com";

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── 页面素材 ──────────────────────────────────────────────
// 真实后台实测：编辑器页有 .editor-v-root / .appmsg_edit_item /
// .title-editor-overlay / .title-editor__input / .editor-toolbarbox-placeholder
// / .rich_media_content，标题与正文各有一个 ProseMirror。
//
// 注意：这里的 .editor-toolbarbox-placeholder 是**旧版类名**——真实后台在
// 2026-10 之后已经改成 ul.tpl_list 那一套结构了（见下面 REAL_TOOLBAR_HTML）。
// 这一组 fixture 故意保留旧版类名，验的是**兜底路径**：微信哪天把类名又换回去，
// 插件仍能找到工具条挂上去。真实的工具条结构与它引起的那个 bug 由 ⑩ 组覆盖。
const EDITOR_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>editor</title>",
  "<style>",
  "  body { margin:0; font-family: system-ui, sans-serif; background:#f3f4f6; }",
  "  .editor-v-root { max-width: 900px; margin: 0 auto; padding: 12px; }",
  "  .appmsg_edit_item { background:#fff; border:1px solid #e5e7eb; border-radius:6px; padding:16px; }",
  "  .editor-toolbarbox-placeholder { height:40px; border-bottom:1px solid #eee; margin-bottom:12px;",
  "    display:flex; align-items:center; gap:2px; color:#666; font-size:13px; }",
  "  .rich_media_content { min-height: 300px; }",
  "  .rich_media_content .ProseMirror { min-height:300px; outline:none; }",
  "  .title-editor__input .ProseMirror { min-height: 28px; outline:none; font-size:20px; }",
  "  #title { visibility: hidden; height: 0; }",
  "</style></head><body>",
  "<div class=editor-v-root>",
  "  <div class='js_title_main appmsg_edit_item title'>",
  "    <div class=title-editor-overlay>",
  "      <div class=title-editor__input>",
  "        <div class=ProseMirror contenteditable=true><br class=ProseMirror-trailingBreak></div>",
  "      </div>",
  "    </div>",
  "    <textarea id=title class='frm_input js_title'></textarea>",
  "  </div>",
  "  <div class=appmsg_edit_item>",
  "    <div class=editor-toolbarbox-placeholder>",
  "      <button class=tb-btn>图片</button><button class=tb-btn>视频</button>",
  "      <button class=tb-btn>音频</button><button class=tb-btn>视频号</button>",
  "      <button class=tb-btn>账号名片</button><button class=tb-btn>超链接</button>",
  "      <button class=tb-btn>小程序</button><button class=tb-btn>收藏</button>",
  "    </div>",
  "    <div class=rich_media_content>",
  "      <div class=ProseMirror contenteditable=true><section><span leaf><br class=ProseMirror-trailingBreak></span></section></div>",
  "    </div>",
  "  </div>",
  "</div>",
  "</body></html>"
].join("\n");

// 真实后台实测：主页 116 个 button、0 个 ProseMirror、没有工具条。
// 导航 + 统计卡片 + 一大堆按钮，形状上足够「像一个后台首页」。
const HOME_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>home</title>",
  "<style>body{margin:0;font-family:system-ui,sans-serif;background:#f5f6f8}</style>",
  "</head><body>",
  "<div class=weui-desktop-layout__main>",
  "  <div class=weui-desktop-layout__sidebar>",
  "    <a href='/cgi-bin/home'>首页</a><a href='/cgi-bin/appmsg'>草稿箱</a>",
  "    <a href='/cgi-bin/data'>数据分析</a><a href='/cgi-bin/setting'>设置</a>",
  "  </div>",
  "  <div class=weui-desktop-layout__content>",
  "    <div class=weui-desktop-layout__content-body>",
  "      <div class=weui-desktop-layout__col><h2>今日群发</h2><p>3 篇</p></div>",
  "      <div class=weui-desktop-layout__col><h2>阅读来源</h2><p>会话 42%</p></div>",
  "      <div class=weui-desktop-layout__col><h2>用户增长</h2><p>+128</p></div>",
  "    </div>",
  "  </div>",
  "</div>",
  "<div class=btn-group>",
  Array.from({ length: 116 }, (_, i) => "<button class='weui-btn'>操作" + i + "</button>").join(""),
  "</div>",
  "</body></html>"
].join("\n");

// 真实后台实测：已发布文章页的正文容器**也叫** .rich_media_content，
// 但页面上没有任何可编辑元素；它的 contenteditable="true" 只出现在
// CSS 选择器字符串里（*:not([contenteditable="true"])）。这一页是整个守卫
// 最容易出错的地方——只看类名就会误判成编辑器。
const PUBLISHED_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>published</title>",
  "<style>",
  "  body { margin:0; font-family: system-ui, sans-serif; background:#fff; }",
  "  #activity-name { font-size:22px; text-align:center; margin:20px 0; }",
  "  .rich_media_content { max-width: 677px; margin: 0 auto; padding: 0 16px; }",
  "  .rich_media_content p { margin: 0 0 16px; line-height: 1.75; }",
  "  /* 已发布页用它禁止误编辑——注意 contenteditable=\"true\" 只作为**字符串**出现 */",
  "  .rich_media_content *:not([contenteditable=\"true\"]) { -webkit-user-select: none; user-select: none; }",
  "</style></head><body>",
  "<h1 id=activity-name>一篇已经发布了的文章</h1>",
  "<div class=rich_media_content>",
  "  <p>这是文章的正文段落，已发布页只有渲染结果，没有编辑区。</p>",
  "  <section><p>再来一段。</p></section>",
  "</div>",
  "</body></html>"
].join("\n");

// 只有标题区有 ProseMirror，没有正文区。标题也是 ProseMirror，
// 若守卫不排除标题区，就会把面板挂到标题上。
const TITLE_ONLY_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>title-only</title>",
  "<style>body{margin:0}.title-editor__input .ProseMirror{font-size:20px;outline:none}</style>",
  "</head><body>",
  "<div class=editor-v-root>",
  "  <div class='js_title_main appmsg_edit_item title'>",
  "    <div class=title-editor-overlay>",
  "      <div class=title-editor__input>",
  "        <div class=ProseMirror contenteditable=true><br class=ProseMirror-trailingBreak></div>",
  "      </div>",
  "    </div>",
  "    <textarea id=title class='frm_input js_title'></textarea>",
  "  </div>",
  "</div>",
  "</body></html>"
].join("\n");

// 正文区存在，但被 display:none 的祖先包着。这条专门验证**祖先链**可见性：
// 只查元素自身的话，这个 ProseMirror 的 computed display 仍是 block，
// 会被误判成可见编辑器。
const HIDDEN_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>hidden</title>",
  "<style>",
  "  body{margin:0}",
  "  .editor-toolbarbox-placeholder{height:40px;display:flex;align-items:center}",
  "  .rich_media_content{min-height:300px}",
  "</style></head><body>",
  "<div class=editor-v-root>",
  "  <div class=appmsg_edit_item>",
  "    <div class=editor-toolbarbox-placeholder>",
  "      <button>图片</button><button>视频</button><button>音频</button>",
  "    </div>",
  "    <div class=rich_media_content>",
  "      <div style='display:none'>",
  "        <div class=ProseMirror contenteditable=true><p>看不见的编辑区</p></div>",
  "      </div>",
  "    </div>",
  "  </div>",
  "</div>",
  "</body></html>"
].join("\n");

// 微信改版会把 .rich_media_content 换掉。守卫判据若绑死类名就废了——
// 只要有一个**可见的、不在标题区里的**可编辑元素，就该挂载。
const RENAMED_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>renamed</title>",
  "<style>",
  "  body{margin:0}",
  "  .editor-toolbarbox-placeholder{height:40px;display:flex;align-items:center}",
  "  .article_body_2026{min-height:300px}",
  "</style></head><body>",
  "<div class=editor-v-root>",
  "  <div class=appmsg_edit_item>",
  "    <div class=editor-toolbarbox-placeholder>",
  "      <button>图片</button><button>视频</button><button>音频</button>",
  "    </div>",
  "    <div class=article_body_2026>",
  "      <div class=ProseMirror contenteditable=true><p>改名后的正文区</p></div>",
  "    </div>",
  "  </div>",
  "</div>",
  "</body></html>"
].join("\n");

// 编辑器迟到：content script 跑起来时页面上还没有编辑器，页面脚本在
// **root 出现之后 2 秒**插入编辑器 DOM。
//
// 之所以用「root 出现之后」而不是「页面加载之后 2 秒」：document_idle 在
// 慢机器上可能明显晚于 2 秒，用墙钟计时会让「初始是 waiting」这条断言
// 变成竞态。改成等 root 出现再计时，就成了确定性的顺序关系。
const LATE_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>late</title>",
  "<style>",
  "  body{margin:0}",
  "  .editor-toolbarbox-placeholder{height:40px;display:flex;align-items:center}",
  "  .rich_media_content{min-height:300px}",
  "</style></head><body>",
  "<div id=host></div>",
  "<script>",
  "window.__mpiLateMarks = { rootSeenAt: null, insertedAt: null };",
  "(function poll() {",
  "  var m = window.__mpiLateMarks;",
  "  if (m.rootSeenAt === null && document.getElementById('mp-injector-root')) {",
  "    m.rootSeenAt = performance.now();",
  "    setTimeout(function () {",
  "      m.insertedAt = performance.now();",
  "      document.getElementById('host').innerHTML =",
  "        '<div class=appmsg_edit_item>' +",
  "          '<div class=editor-toolbarbox-placeholder>' +",
  "            '<button>图片</button><button>视频</button><button>音频</button>' +",
  "          '</div>' +",
  "          '<div class=rich_media_content>' +",
  "            '<div class=ProseMirror contenteditable=true><p>迟到的正文区</p></div>' +",
  "          '</div>' +",
  "        '</div>';",
  "    }, 2000);",
  "    return;",
  "  }",
  "  if (m.rootSeenAt === null) setTimeout(poll, 30);",
  "})();",
  "</script>",
  "</body></html>"
].join("\n");

// 永远不会有编辑器的页面：用来触发「等编辑器」的 30 秒超时窗口。
// 超时之后 content.js 会转入低频轮询（编辑器随时可能出现），并且
// 之后进来的消息要立刻回执而不是无限排队——这两条都在 ⑨ 里断言。
const NO_EDITOR_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>no-editor</title>",
  "<style>body{margin:0;font-family:system-ui,sans-serif}</style>",
  "</head><body>",
  "<div class=weui-desktop-layout__main>",
  "  <div class=weui-desktop-layout__sidebar>",
  "    <a href='/cgi-bin/home'>首页</a><a href='/cgi-bin/appmsg'>草稿箱</a>",
  "  </div>",
  "  <div class=weui-desktop-layout__content><p>没有编辑器的后台页</p></div>",
  "</div>",
  // 隐藏的标题数据层：真实微信编辑器里 textarea#title 是隐藏的，
  // setTitle() 会写它。放进来才能断言「产物连标题一起落地了」。
  "<textarea id=title class='frm_input js_title'></textarea>",
  "<div id=editor-slot></div>",
  "</body></html>"
].join("\n");

// ── 真实后台工具条结构（2026-10-24，Arc 实测）────────────────────
//
// 这一段 fixture 是照抄真实后台抓下来的 DOM，结构一个字节都不改：
//
//   .media_header_wrap js_header_wrap      ← 工具条容器（实测 1082×45）
//   ├── .media_header_placeholder          ← 左侧空占位
//   ├── .media_list_box                    ← display:block + position:relative
//   │   └── .media_list_box_inner
//   │       ├── ul.tpl_list                ← 3 项（图片 / 视频 / 音频）
//   │       ├── ul.tpl_list                ← 9 项（插入类按钮主体）
//   │       └── .media_list_box_mask
//   └── .media_header_account js_header_account
//       ├── ul.media_extra_list
//       │   └── .media_extra_inner
//       │       └── li.media_extra_item.import_file
//       ├── ul.tpl_list                    ← **第 3 个同名列表**，只有 1 项
//       └── .weui-desktop-layout__extra.tpl_header_extra
//
// **三个**同名 ul.tpl_list（3 项 / 9 项 / 1 项）——所以「取 li 最多的那个」
// 这条选择逻辑是必需的：querySelector('ul.tpl_list') 只会取到第 1 个（3 项）。
//
// 挂载点（2026-10-24 第二次调整）：按钮挂到 **.media_extra_inner**
// （官方「导入文档」那个 li 的父容器），data-mpi-mount="extra"。
// 理由有两条，都是真实后台实测出来的：
//   ① 语义：「导入文档」和「排版注入」是同一类动作（把外部内容拿进来）。
//   ② 视觉：ul.tpl_list 自身带 rgba(0,0,0,0.03) 底色，而 .media_extra_list /
//      .media_extra_inner 都是**透明**的。按钮也有同色底时，挂在 ul.tpl_list
//      上会叠成两层灰（rgb(240)），挂在透明组上只有一层（rgb(247)），
//      和官方完全一致。
//
// 为什么必须照抄：旧版 fixture（① 组）用的是 .editor-toolbarbox-placeholder，
// 而且把 <button> 直接塞在那个 div 里。这个形状把真实后台的三个坑都抹掉了：
//
//   坑 1：.editor-toolbarbox-placeholder 是**旧版类名**。新版里它是个
//         position:fixed 的空占位 div。挂到它身上 = 挂到视口最左边
//         （实测按钮 left=2），展开的面板跟着跑到屏幕外（实测 left=-270）。
//   坑 2：.media_list_box **不是** flex（display:block）。按钮挂到
//         .media_list_box 这一层会掉到下一行，不跟原生按钮同行。
//   坑 3：真实后台有**三个**同名 ul.tpl_list，老 fixture 里只有一个。
//
// 旧 fixture 里那个「工具条 div 里直接放一排 button」的形状，正好把三个坑都
// 遮住了——所以真实后台挂错位置时，92 条断言一条都没响。
//
// CSS 要点（全部按实测 computed style 写）：
//   · ul.tpl_list 是 display:inline-block（**不是** flex）
//   · .media_list_box 是 display:block + position:relative + overflow:visible
//   · .media_header_wrap 是 display:flex + align-items:center
//   · li.tpl_item 是 52×36
//   · li.media_extra_item.import_file 是 56×36 + rgba(0,0,0,0.03) 底
//   · 祖先链上所有元素的 overflow 都是 visible
//
// 关于 .media_extra_inner 的宽度：它要装下**两个**按钮——官方 56px +
// 我们的 86px + 12px 间距 = 154px。真实后台 ul.media_extra_list 实测 156px
// 刚好够（余量 2px！），fixture 里给它留到 200px——余量不够的话
// .media_extra_inner 装不下两个 inline-block，root 会被挤到**第二行**
// （实测 top 从 9 跳到 45），「同一行」这条断言就废了。
//
// 注意 ul.tpl_list **不写** list-style:none —— 现有断言「按钮有没有项目符号」
// 依赖 ul 的默认 disc（子元素会继承它）；写成 none 的话那条断言就永远成立、
// 测不出 content.js 那行 inline list-style 的作用。
const REAL_TOOLBAR_HTML = [
  "<!DOCTYPE html><html><head><meta charset=utf-8><title>real-toolbar</title>",
  "<style>",
  "  body { margin:0; font-family: system-ui, sans-serif; background:#f3f4f6; }",
  "  .editor-v-root { max-width: 1082px; margin: 0 auto; padding: 12px; }",
  "  .appmsg_edit_item { background:#fff; border:1px solid #e6e8eb; border-radius:6px; padding:16px; }",
  "  /* 工具条容器：整行（实测 1082×45） */",
  "  .media_header_wrap { display:flex; align-items:center; gap:8px; height:45px;",
  "    border-bottom:1px solid #eee; margin-bottom:12px; }",
  "  /* 左侧空占位：真实后台里它是空的 */",
  "  .media_header_placeholder { width:80px; flex:none; }",
  "  /* .media_list_box —— 三条都是实测值：",
  "       · display:block（**不是** flex）→ 挂到这一层会掉到下一行；",
  "       · position:relative → 它是面板 position:absolute 的包含块候选；",
  "       · overflow:visible → 面板不会被祖先裁掉。",
  "     宽度按「导入文档」那一组变宽重新配平（见下面的 .media_header_account）。 */",
  "  .media_list_box { display:block; position:relative; overflow:visible;",
  "    flex:0 0 680px; width:680px; }",
  "  .media_list_box_inner { }",
  "  /* 原生按钮所在的那一层：display:inline-block（实测值，**不是** flex）。",
  "     两个列表的宽度实测分别是 165 和 563（这里按比例收窄，给「导入文档」",
  "     那一组腾出位置；li.tpl_item 的 52×36 与列表项数都不变）。",
  "     list-style-type 保持默认 disc（**不**写 none）——「按钮有没有项目符号」",
  "     这条断言的前提就是它；写成 none 子元素会继承 none，断言永远成立。",
  "     底色 rgba(0,0,0,0.03) 是**实测值**：真实后台 ul.tpl_list 自带这层灰。",
  "     这正是挂载点要选「导入文档」那一组的原因——那边是透明的，只有**一层**灰。 */",
  "  ul.tpl_list { display:inline-block; margin:0; padding:0; vertical-align:middle;",
  "    white-space:nowrap; list-style-type:disc; background:rgba(0,0,0,0.03); }",
  "  .media_list_box_inner > ul.tpl_list:nth-of-type(1) { width:160px; }",
  "  .media_list_box_inner > ul.tpl_list:nth-of-type(2) { width:500px; }",
  "  /* li.tpl_item 实测 52×36。真实后台里图标走背景图/伪元素、几乎没有文字，",
  "     所以这里用 data-idx 区分，断言才能确认按钮排在原生按钮**之后**。 */",
  "  .media_list_box_inner ul.tpl_list > li.tpl_item { display:inline-block;",
  "    vertical-align:middle; box-sizing:border-box; width:52px; height:36px;",
  "    background:#fff; border:1px solid #e6e8eb; border-radius:4px; }",
  "  /* 第 3 个 ul.tpl_list 在 .media_header_account 里（只有 1 项 legalCheck）。",
  "     它同样叫 ul.tpl_list —— 「取 li 最多的那个」这条规则必须能把它们分开。 */",
  "  /* 「导入文档」那一组：这一组的宽度要**够放下两个按钮**。",
  "     官方「导入文档」56px + 12px 间距 + 我们的按钮 86px = 154px。",
  "     真实后台 ul.media_extra_list 实测 156px —— 刚好够，余量只有 2px。",
  "     fixture 里给它留到 180px：显式写死宽度（不靠 shrink-to-fit），",
  "     免得以后按钮宽度一变、宽度就跟着漂；余量也够，不会换行。 */",
  "  .media_header_account { width:200px; flex:none; margin-left:auto; }",
  "  .media_header_account ul.tpl_list { width:auto; }",
  "  .media_header_account ul.tpl_list > li.tpl_item { display:block; width:20px;",
  "    height:20px; }",
  "  /* ul.media_extra_list 是 inline-block，第一个子节点是 block 的",
  "     .media_extra_inner；两个 inline-block 挨着只有 2px 的空白字符间隔。 */",
  "  .media_extra_list { margin:0; padding:0; display:inline-block; vertical-align:middle; }",
  "  /* 官方那个 li「导入文档」：56×36，灰底 rgba(0,0,0,0.03)，字色 rgb(53,53,53)。 */",
  "  .media_extra_inner { display:block; white-space:nowrap; width:180px; }",
  "  .media_extra_item { display:inline-block; box-sizing:border-box; width:56px;",
  "    height:36px; vertical-align:middle; background:rgba(0,0,0,0.03);",
  "    color:rgb(53,53,53); font-size:0; }",
  "  .weui-desktop-layout__extra { height:0; overflow:hidden; }",
  "  /* 旧版类名：新版后台里它是个 position:fixed 的空占位 div，",
  "     落在视口左上角（真实后台实测：旧代码挂上去时按钮 left=2、",
  "     面板 left=-270 —— 360 宽的面板右对齐到按钮右边缘 90 上）。",
  "     它是「不该被选中」的诱饵。 */",
  "  .editor-toolbarbox-placeholder { position:fixed; left:0; top:0; }",
  "  .rich_media_content { min-height: 300px; }",
  "  .rich_media_content .ProseMirror { min-height:300px; outline:none; }",
  "  .title-editor__input .ProseMirror { min-height: 28px; outline:none; font-size:20px; }",
  "  #title { visibility: hidden; height: 0; }",
  "</style></head><body>",
  "<div class=editor-v-root>",
  "  <div class='js_title_main appmsg_edit_item title'>",
  "    <div class=title-editor-overlay>",
  "      <div class=title-editor__input>",
  "        <div class=ProseMirror contenteditable=true><br class=ProseMirror-trailingBreak></div>",
  "      </div>",
  "    </div>",
  "    <textarea id=title class='frm_input js_title'></textarea>",
  "  </div>",
  "  <div class=appmsg_edit_item>",
  "    <!-- 旧版类名还在，但已经是**空占位**了（新版后台里就是这样）：",
  "         position:fixed 的空 div。插件的按钮一旦挂上去，就会落到视口最左边，",
  "         面板跟着跑到屏幕外（实测 left=-270） -->",
  "    <div class=editor-toolbarbox-placeholder></div>",
  "    <div class=media_header_wrap js_header_wrap>",
  "      <div class=media_header_placeholder></div>",
  "      <div class=media_list_box>",
  "        <div class=media_list_box_inner>",
  // 真实后台有**三个**同名 ul.tpl_list：
  //   第 1 个（3 项）：图片 / 视频 / 音频
  //   第 2 个（9 项）：插入类按钮的主体 —— 插件要挂的就是这个
  //   第 3 个（1 项）：在 .media_header_account 里（legalCheck）
  // querySelector('ul.tpl_list') 只会取到第 1 个（3 项）——所以必须取 li 最多的。
  "          <ul class=tpl_list>",
  "            <li class='tpl_item tpl_item_dropdown jsInsertIcon img' data-idx='1'></li>",
  "            <li class='tpl_item jsInsertIcon video' data-idx='2'>视频</li>",
  "            <li class='tpl_item tpl_item_dropdown jsInsertIcon audio' data-idx='3'></li>",
  "          </ul>",
  "          <ul class=tpl_list>",
  "            <li class='tpl_item' data-idx='4'></li>",
  "            <li class='tpl_item' data-idx='5'></li>",
  "            <li class='tpl_item' data-idx='6'></li>",
  "            <li class='tpl_item tpl_item_dropdown jsInsertIcon' data-idx='7'></li>",
  "            <li class='tpl_item' data-idx='8'></li>",
  "            <li class='tpl_item' data-idx='9'></li>",
  "            <li class='tpl_item' data-idx='10'></li>",
  "            <li class='tpl_item' data-idx='11'></li>",
  "            <li class='tpl_item tpl_item_dropdown jsInsertIcon more' data-idx='12'></li>",
  "          </ul>",
  "          <div class='media_list_box_mask js_media_list_box_mask'></div>",
  "        </div>",
  "      </div>",
  "      <div class='media_header_account js_header_account'>",
  "        <ul class=media_extra_list>",
  "          <div class=media_extra_inner>",
  // 官方那个「导入文档」按钮：56×36，灰底 rgba(0,0,0,0.03)，字色 rgb(53,53,53)。
  // 插件的按钮要挂在它**同一个父容器**里、且排在它**之后**。
  "            <li class='media_extra_item import_file'>导入</li>",
  "          </div>",
  "        </ul>",
  "        <ul class=tpl_list>",
  "          <li class='tpl_item legalCheck' data-idx='13'></li>",
  "        </ul>",
  "        <div class='weui-desktop-layout__extra tpl_header_extra'>",
  "          <div class=weui-desktop-account>",
  "            <div class='weui-desktop-operation-group weui-desktop-account__opr'></div>",
  "          </div>",
  "        </div>",
  "      </div>",
  "    </div>",
  "    <div class=rich_media_content>",
  "      <div class=ProseMirror contenteditable=true><section><span leaf><br class=ProseMirror-trailingBreak></span></section></div>",
  "    </div>",
  "  </div>",
  "</div>",
  "</body></html>"
].join("\n");

const PAGES = {
  "/case/editor": EDITOR_HTML,
  "/case/home": HOME_HTML,
  "/case/published": PUBLISHED_HTML,
  "/case/title-only": TITLE_ONLY_HTML,
  "/case/hidden": HIDDEN_HTML,
  "/case/renamed": RENAMED_HTML,
  "/case/late": LATE_HTML,
  "/case/no-editor": NO_EDITOR_HTML,
  "/case/real-toolbar": REAL_TOOLBAR_HTML
};


// ── 隔离世界求值 ──────────────────────────────────────────
// content script 在扩展的 isolated world 里跑；主世界看不到它的
// window.__mpInjector。这里用 CDP 找出 origin 为 chrome-extension:// 且
// 属于主 frame 的那个 isolated context，在它里面求值。
async function attachRealm(page) {
  const cdp = await page.createCDPSession();
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  const contexts = new Map();
  cdp.on("Runtime.executionContextCreated", e => contexts.set(e.context.id, e.context));
  cdp.on("Runtime.executionContextDestroyed", e => contexts.delete(e.executionContextId));
  cdp.on("Runtime.executionContextsCleared", () => contexts.clear());

  const tree = await cdp.send("Page.getFrameTree");
  const mainFrameId = tree.frameTree.frame.id;

  function extContextId() {
    for (const [id, c] of contexts) {
      if (c.origin && c.origin.indexOf("chrome-extension://") === 0 &&
          c.auxData && c.auxData.type === "isolated" &&
          c.auxData.frameId === mainFrameId) return id;
    }
    return null;
  }

  // content script 是 document_idle 才跑的，它的隔离世界在那时才出现，
  // 所以要等一小会儿。
  async function extEval(expression, timeoutMs) {
    const limit = Date.now() + (timeoutMs || 8000);
    let ctxId = extContextId();
    while (ctxId === null && Date.now() < limit) {
      await sleep(50);
      ctxId = extContextId();
    }
    if (ctxId === null) return { __noRealm: true };
    const r = await cdp.send("Runtime.evaluate", {
      expression: expression,
      contextId: ctxId,
      returnByValue: true,
      awaitPromise: true
    });
    if (r.exceptionDetails) {
      return { __error: r.exceptionDetails.text + " " + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || "") };
    }
    return r.result.value;
  }

  // 从**隔离世界**直接写 chrome.storage.local。
  //
  // 为什么不用 service worker 写：MV3 的 SW 会被 Chrome 在 ~30 秒空闲后回收，
  // 而「等编辑器超时」恰好要等 30 秒——等到要写产物时 SW 往往已经没了。
  // content script 的隔离世界一直活着（它就挂在那个标签页上），
  // 而且写入 storage 会触发同一个扩展上下文里的 onChanged 监听器，
  // 走的正是「产物 → 队列 → 超时转 pendingFromStorage → 编辑器出现后捡回」
  // 这条真实路径。
  async function extWritePending(html, title) {
    const expr =
      "new Promise(function(res){try{" +
      "chrome.storage.local.set({mp_injector_pending:{html:" + JSON.stringify(html) +
      ",title:" + JSON.stringify(title || "") + ",autoInject:true}},function(){res('ok')})" +
      "}catch(e){res('threw:'+e.message)}})";
    return await extEval(expr);
  }

  return { cdp, extEval, extWritePending };
}

// 「非编辑器页」的一组公共断言。三个场景（②后台主页 / ③已发布文章页 /
// ④只有标题 / ⑤隐藏正文）共享同一套期望：不挂载、不注入样式、不暴露调试 API。
//
// 注意判据的措辞：不是「页面里没有 style 元素」——③ 里页面**自己**就有一个
// <style>。真正的判据是「没有注入**属于面板的** style」，即没有哪个 style
// 的内容里含 #mp-injector-root。
async function assertNotMounted(page, realm, label) {
  const dom = await page.evaluate(() => {
    const root = document.getElementById("mp-injector-root");
    const styles = Array.from(document.querySelectorAll("style"));
    return {
      hasRoot: !!root,
      mounted: root ? root.getAttribute("data-mpi-mounted") : null,
      state: root ? root.getAttribute("data-mpi-state") : null,
      innerLen: root ? root.innerHTML.length : -1,
      mpiStyleCount: styles.filter(s => (s.textContent || "").indexOf("#mp-injector-root") !== -1).length,
      totalStyles: styles.length,
      panelCount: document.querySelectorAll(".mpi-panel").length,
      mpiIds: document.querySelectorAll("[id^='mpi-']").length
    };
  });
  const api = await realm.extEval("typeof window.__mpInjector");

  check(label + "：占位 root 已建", dom.hasRoot);
  check(label + "：data-mpi-mounted=false", dom.mounted === "false", dom.mounted);
  check(label + "：data-mpi-state=waiting", dom.state === "waiting", dom.state);
  check(label + "：root 内容为空（没有一坨没样式的原始 HTML）", dom.innerLen === 0, String(dom.innerLen));
  check(label + "：没有注入面板样式", dom.mpiStyleCount === 0, String(dom.mpiStyleCount));
  check(label + "：页面里没有面板节点", dom.panelCount === 0, String(dom.panelCount));
  check(label + "：没有暴露调试 API", api === "undefined", String(api));
  return dom;
}

async function main() {
  const srv = https.createServer({
    key: fs.readFileSync(CERT_DIR + "/key.pem"),
    cert: fs.readFileSync(CERT_DIR + "/cert.pem")
  }, (req, res) => {
    const url = (req.url || "/").split("?")[0];
    const body = PAGES[url];
    if (!body) {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!DOCTYPE html><html><body>404</body></html>");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(body);
  }).listen(0);
  await new Promise(r => srv.once("listening", r));
  const port = srv.address().port;

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox", "--disable-setuid-sandbox", "--no-proxy-server",
      "--disable-extensions-except=" + EXT, "--load-extension=" + EXT,
      "--ignore-certificate-errors",
      "--host-resolver-rules=MAP " + HOST + " 127.0.0.1:" + port
    ],
    protocolTimeout: 180000
  });

  const errs = [];
  // 每个场景一个独立页面：隔离 world 的 execution context 互不干扰，
  // 而且 ② 的「state=waiting」必须在 30 秒超时前断言（超时后会变成 timeout）。
  async function openCase(pathname) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    page.on("pageerror", e => errs.push(pathname + ": " + e.message));
    const realm = await attachRealm(page);
    await page.goto("https://" + HOST + pathname, { waitUntil: "load" });
    return { page, realm };
  }

  // ══════════════════════════════════════════════════════
  // ① 编辑器页 → 面板挂载
  // ══════════════════════════════════════════════════════
  console.log("--- ① 编辑器页 → 面板挂载 ---");
  {
    const { page, realm } = await openCase("/case/editor");
    await sleep(2500);

    const dom = await page.evaluate(() => {
      const root = document.getElementById("mp-injector-root");
      const tb = document.querySelector(".editor-toolbarbox-placeholder");
      const styles = Array.from(document.querySelectorAll("style"));
      return {
        hasRoot: !!root,
        state: root ? root.getAttribute("data-mpi-state") : null,
        mounted: root ? root.getAttribute("data-mpi-mounted") : null,
        mount: root ? root.getAttribute("data-mpi-mount") : null,
        inToolbar: !!(tb && root && tb.contains(root)),
        hasHtmlInput: !!document.getElementById("mpi-html-input"),
        hasPanel: !!document.querySelector(".mpi-panel"),
        headStyleWithMpi: styles.filter(s =>
          (s.textContent || "").indexOf("#mp-injector-root") !== -1 &&
          s.parentNode === document.head).length
      };
    });
    const api = await realm.extEval("typeof window.__mpInjector");

    check("①：root 存在", dom.hasRoot);
    check("①：data-mpi-state=mounted", dom.state === "mounted", dom.state);
    check("①：data-mpi-mounted=true", dom.mounted === "true", dom.mounted);
    check("①：data-mpi-mount=toolbar", dom.mount === "toolbar", dom.mount);
    check("①：root 在 .editor-toolbarbox-placeholder 内", dom.inToolbar);
    check("①：面板 HTML 已注入（#mpi-html-input）", dom.hasHtmlInput);
    check("①：面板节点存在（.mpi-panel）", dom.hasPanel);
    check("①：调试 API 已暴露（隔离世界）", api === "object", String(api));
    check("①：样式已注入 head", dom.headStyleWithMpi > 0, String(dom.headStyleWithMpi));

    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ② 后台主页 → 不挂载
  // ══════════════════════════════════════════════════════
  console.log("--- ② 后台主页 → 不挂载 ---");
  {
    const { page, realm } = await openCase("/case/home");
    await sleep(2500);
    const dom = await assertNotMounted(page, realm, "②");
    // 主页上确实一个 ProseMirror 都没有——否则「不挂载」可能是因为别的巧合。
    const shape = await page.evaluate(() => ({
      buttons: document.querySelectorAll("button").length,
      pm: document.querySelectorAll(".ProseMirror").length,
      ce: document.querySelectorAll("[contenteditable='true']").length
    }));
    check("②：页面确实是后台主页形状（116 个 button、0 个 ProseMirror）",
      shape.buttons === 116 && shape.pm === 0 && shape.ce === 0, JSON.stringify(shape));
    // 主页自己带了一个 <style>，所以判据不是「没有 style」而是「style 数量
    // 等于页面自带的那个」——多出来的才是扩展注入的。
    check("②：style 数量等于页面自带的 1 个（扩展没加）", dom.totalStyles === 1, String(dom.totalStyles));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ③ 已发布文章页 → 不挂载（最关键）
  // ══════════════════════════════════════════════════════
  console.log("--- ③ 已发布文章页 → 不挂载 ---");
  {
    const { page, realm } = await openCase("/case/published");
    await sleep(2500);
    const dom = await assertNotMounted(page, realm, "③");
    // 陷阱本身必须真的在页面上，否则这条断言没有意义。
    const trap = await page.evaluate(() => {
      const styles = Array.from(document.querySelectorAll("style"));
      return {
        hasRichMedia: !!document.querySelector(".rich_media_content"),
        contenteditableInCss: styles.some(s =>
          (s.textContent || "").indexOf('contenteditable="true"') !== -1),
        realEditable: document.querySelectorAll("[contenteditable='true']").length,
        ownStyles: styles.length
      };
    });
    check("③：陷阱成立——正文容器也叫 .rich_media_content", trap.hasRichMedia);
    check("③：陷阱成立——contenteditable=\"true\" 只出现在 CSS 字符串里", trap.contenteditableInCss);
    check("③：页面上没有真实可编辑元素", trap.realEditable === 0, String(trap.realEditable));
    check("③：页面自带的 style 仍在（未被删改）", trap.ownStyles === 1, String(trap.ownStyles));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ④ 只有标题区 ProseMirror → 不挂载
  // ══════════════════════════════════════════════════════
  console.log("--- ④ 只有标题区 ProseMirror → 不挂载 ---");
  {
    const { page, realm } = await openCase("/case/title-only");
    await sleep(2500);
    const shape = await page.evaluate(() => ({
      pm: document.querySelectorAll(".ProseMirror").length,
      inTitle: document.querySelectorAll(".title-editor__input .ProseMirror").length
    }));
    check("④：页面确实只有标题区一个 ProseMirror",
      shape.pm === 1 && shape.inTitle === 1, JSON.stringify(shape));
    await assertNotMounted(page, realm, "④");
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑤ 隐藏的正文区 → 不挂载（祖先链可见性）
  // ══════════════════════════════════════════════════════
  console.log("--- ⑤ 隐藏的正文区 → 不挂载 ---");
  {
    const { page, realm } = await openCase("/case/hidden");
    await sleep(2500);
    // 确认这个 ProseMirror 自身看起来是 block（只看元素自身会误判为可见），
    // 但祖先是 display:none —— 守卫必须看祖先链。
    const vis = await page.evaluate(() => {
      const pm = document.querySelector(".rich_media_content .ProseMirror");
      if (!pm) return null;
      return {
        ownDisplay: getComputedStyle(pm).display,
        parentDisplay: pm.parentElement ? getComputedStyle(pm.parentElement).display : null,
        rects: pm.getClientRects().length
      };
    });
    check("⑤：隐藏正文区存在", !!vis, "找不到 .rich_media_content .ProseMirror");
    check("⑤：元素自身 display 不是 none（只看自身会漏）",
      vis && vis.ownDisplay !== "none", vis && vis.ownDisplay);
    check("⑤：祖先 display=none", vis && vis.parentDisplay === "none", vis && vis.parentDisplay);
    check("⑤：真实浏览器里 getClientRects() 为空（jsdom 恒空，测不出这个）",
      vis && vis.rects === 0, vis && String(vis.rects));
    await assertNotMounted(page, realm, "⑤");
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑥ 容器改名但有可编辑正文区 → 仍挂载
  // ══════════════════════════════════════════════════════
  console.log("--- ⑥ 容器改名但有可编辑正文区 → 仍挂载 ---");
  {
    const { page, realm } = await openCase("/case/renamed");
    await sleep(2500);
    const dom = await page.evaluate(() => {
      const root = document.getElementById("mp-injector-root");
      const tb = document.querySelector(".editor-toolbarbox-placeholder");
      return {
        hasRichMedia: !!document.querySelector(".rich_media_content"),
        state: root ? root.getAttribute("data-mpi-state") : null,
        mounted: root ? root.getAttribute("data-mpi-mounted") : null,
        mount: root ? root.getAttribute("data-mpi-mount") : null,
        inToolbar: !!(tb && root && tb.contains(root)),
        hasHtmlInput: !!document.getElementById("mpi-html-input")
      };
    });
    const api = await realm.extEval("typeof window.__mpInjector");
    check("⑥：页面里确实没有 .rich_media_content", dom.hasRichMedia === false);
    check("⑥：仍然挂载（data-mpi-state=mounted）", dom.state === "mounted", dom.state);
    check("⑥：data-mpi-mounted=true", dom.mounted === "true", dom.mounted);
    check("⑥：挂到工具条", dom.mount === "toolbar", dom.mount);
    check("⑥：root 在工具条内", dom.inToolbar);
    check("⑥：面板 HTML 已注入", dom.hasHtmlInput);
    check("⑥：调试 API 已暴露", api === "object", String(api));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑦ 编辑器迟到 → 延迟挂载
  // ══════════════════════════════════════════════════════
  console.log("--- ⑦ 编辑器迟到 → 延迟挂载 ---");
  {
    const { page, realm } = await openCase("/case/late");
    // 等占位 root 出现（content script 跑起来了），此刻编辑器还没插入。
    await page.waitForFunction(
      () => !!document.getElementById("mp-injector-root"),
      { timeout: 15000 }
    );
    const initial = await page.evaluate(() => {
      const root = document.getElementById("mp-injector-root");
      return {
        state: root.getAttribute("data-mpi-state"),
        mounted: root.getAttribute("data-mpi-mounted"),
        innerLen: root.innerHTML.length,
        pm: document.querySelectorAll(".ProseMirror").length
      };
    });
    check("⑦：初始 state=waiting", initial.state === "waiting", initial.state);
    check("⑦：初始 mounted=false", initial.mounted === "false", initial.mounted);
    check("⑦：初始 root 为空（还没塞面板）", initial.innerLen === 0, String(initial.innerLen));
    check("⑦：初始页面上还没有编辑器", initial.pm === 0, String(initial.pm));

    // 等编辑器插入后被守卫发现并挂载。
    await page.waitForFunction(
      () => {
        const r = document.getElementById("mp-injector-root");
        return r && r.getAttribute("data-mpi-state") === "mounted";
      },
      { timeout: 15000 }
    );
    const later = await page.evaluate(() => {
      const root = document.getElementById("mp-injector-root");
      const marks = window.__mpiLateMarks || {};
      return {
        state: root.getAttribute("data-mpi-state"),
        mounted: root.getAttribute("data-mpi-mounted"),
        mount: root.getAttribute("data-mpi-mount"),
        hasHtmlInput: !!document.getElementById("mpi-html-input"),
        pm: document.querySelectorAll(".ProseMirror").length,
        rootSeenAt: marks.rootSeenAt,
        insertedAt: marks.insertedAt
      };
    });
    check("⑦：编辑器迟到后 state 变成 mounted", later.state === "mounted", later.state);
    check("⑦：编辑器迟到后 mounted=true", later.mounted === "true", later.mounted);
    check("⑦：延迟挂载后面板出现", later.hasHtmlInput);
    check("⑦：编辑器确实晚于 content script 出现",
      later.rootSeenAt !== null && later.insertedAt !== null && later.rootSeenAt < later.insertedAt,
      JSON.stringify({ rootSeenAt: later.rootSeenAt, insertedAt: later.insertedAt }));
    const api = await realm.extEval("typeof window.__mpInjector");
    check("⑦：延迟挂载后调试 API 已暴露", api === "object", String(api));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑧ 非编辑器页上，消息链路仍然活着
  // ══════════════════════════════════════════════════════
  console.log("--- ⑧ 非编辑器页上消息链路仍然活着 ---");
  const swTarget = await (async () => {
    for (let i = 0; i < 60; i++) {
      const t = browser.targets().find(t =>
        t.url().startsWith("chrome-extension://") && t.url().endsWith("service-worker.js"));
      if (t) return t;
      await sleep(250);
    }
    return null;
  })();
  if (!swTarget) throw new Error("找不到 service worker target");
  const sw = await swTarget.worker();

  // MV3 的 service worker 会被 Chrome 在约 30 秒空闲后终止——而 ⑨ 恰好要等
  // 「等编辑器」的 30 秒超时窗口，那一刻 SW 往往已经被回收掉了，
  // browser.targets() 会找不到它（swTarget.worker() 直接抛 undefined）。
  //
  // 唤醒办法：从 content script 的隔离世界发一条 service worker **不认识**
  // 的消息。SW 的 onMessage 监听器只处理 fetchImage / uploadImage /
  // openPopup / mpImport 四种 type，别的 type 会被忽略——但这条消息本身
  // 足以让 Chrome 重新把 SW 拉起来。实测 1.5 秒内 target 就回来了。
  async function wakeServiceWorker(realm) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const alive = browser.targets().some(t =>
        t.url().startsWith("chrome-extension://") && t.url().endsWith("service-worker.js"));
      if (alive) return true;
      await realm.extEval(
        "new Promise(function(r){try{chrome.runtime.sendMessage({type:'__mpi_wake__'},function(){r(1)})}catch(e){r(0)}})");
      await sleep(1500);
    }
    return browser.targets().some(t =>
      t.url().startsWith("chrome-extension://") && t.url().endsWith("service-worker.js"));
  }

  async function sendInjectNow(urlPart, html) {
    const tabId = await sw.evaluate(async (part) => {
      const tabs = await chrome.tabs.query({ url: "https://mp.weixin.qq.com/*" });
      const t = tabs.find(x => (x.url || "").indexOf(part) !== -1);
      return t ? t.id : null;
    }, urlPart);
    if (tabId === null || tabId === undefined) return { noTab: true };
    const t0 = Date.now();
    const out = await sw.evaluate(async (id, h) => {
      try {
        const r = await chrome.tabs.sendMessage(id, { action: "injectNow", html: h });
        return { got: true, response: r };
      } catch (e) {
        return { got: false, error: String((e && e.message) || e) };
      }
    }, tabId, html);
    out.elapsedMs = Date.now() - t0;
    return out;
  }

  // ⑧-a：永远不会有编辑器的后台主页 → 必须拿到**明确回执**，不能无响应。
  {
    const { page } = await openCase("/case/home?for=msg");
    await sleep(2500);
    const out = await sendInjectNow("/case/home?for=msg", "<p>守卫回执测试</p>");
    console.log("  " + JSON.stringify(out));
    check("⑧-a：拿到了回执对象（不是无响应）", !!out && out.got === true, JSON.stringify(out));
    check("⑧-a：回执里有 success 字段", !!out && out.response && typeof out.response.success === "boolean",
      out && JSON.stringify(out.response));
    check("⑧-a：回执明确报告编辑器未就绪",
      !!out && out.response && out.response.success === false && /编辑器未就绪/.test(String(out.response.error || "")),
      out && JSON.stringify(out.response));
    check("⑧-a：回执在超时窗口内返回（没有永久悬着）",
      !!out && out.elapsedMs < 60000, out && String(out.elapsedMs));
    // 消息不该在后台主页上留下任何面板 DOM。
    const leftovers = await page.evaluate(() => ({
      panel: document.querySelectorAll(".mpi-panel").length,
      bodyText: (document.body.innerText || "").indexOf("守卫回执测试") !== -1
    }));
    check("⑧-a：后台主页上没有被注入内容", leftovers.bodyText === false);
    check("⑧-a：后台主页上仍然没有面板", leftovers.panel === 0, String(leftovers.panel));
    await page.close();
  }

  // ⑧-b：编辑器迟到时消息不能丢——先发消息，编辑器后出现，
  // 内容最终必须落进正文区。
  {
    const { page } = await openCase("/case/late?for=msg");
    await page.waitForFunction(
      () => !!document.getElementById("mp-injector-root"),
      { timeout: 15000 }
    );
    const out = await sendInjectNow("/case/late?for=msg", "<p>迟到也要收到</p>");
    console.log("  " + JSON.stringify(out));
    check("⑧-b：消息被接收（不是无响应）", !!out && out.got === true, JSON.stringify(out));
    // 等编辑器出现 + 队列消化 + 注入完成。
    let landed = false;
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      landed = await page.evaluate(() => {
        const pm = document.querySelector(".rich_media_content .ProseMirror");
        return !!(pm && (pm.innerHTML || "").indexOf("迟到也要收到") !== -1);
      });
      if (landed) break;
    }
    check("⑧-b：内容最终落进正文区", landed);
    const state = await page.evaluate(() => {
      const r = document.getElementById("mp-injector-root");
      return { state: r ? r.getAttribute("data-mpi-state") : null };
    });
    check("⑧-b：页面已挂载（编辑器出现后）", state.state === "mounted", state.state);
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑨ 30 秒等待窗口之后的两条保证
  // ══════════════════════════════════════════════════════
  // 这一组覆盖三个**曾经存在、现在已修**的实现缺陷。修好之前：
  //   缺陷 A：30 秒窗口一过，编辑器再出现也永远不挂载
  //           （超时后 clearInterval 停掉轮询，之后再无任何检查机制）
  //   缺陷 B：超时窗口之后再发消息，调用方永远收不到回执
  //           （消息只入队，queueReady 仍为 false，pump() 直接 return）
  //   缺陷 C：超时恢复路径上，5 秒去重窗口会把「刚好到达的产物」吞掉
  //           （超时分支把产物记进 pendingFromStorage，却没重置 lastPending；
  //            编辑器随后在 5 秒内出现时，pickUpPendingFromStorage() 被
  //            isDuplicatePending() 判成重复而丢弃——面板挂上了、内容没进去）
  //
  // 现在 content.js 的行为是：超时后轮询**不停**，只是降到 4 秒一次的低频
  // （EDITOR_WAIT_IDLE_INTERVAL_MS）；超时后进来的消息**立刻**回执
  // {success:false, error:'编辑器未就绪'}（enqueueOrReject）；超时分支会重置
  // lastPending，且恢复路径 pickUpPendingFromStorage() 不再走去重。
  //
  // 这一组必须**真等 30 秒**：超时阈值是 content.js 内部的常量，测试改不了。
  //
  // 三个缺陷必须放在**同一个标签页**里，不能拆成并行标签页：
  // 产物存放在 chrome.storage.local 的 mp_injector_pending 这一个**全局键**上，
  // 多个微信标签页会互相抢——实测先挂载的那个标签页会把产物消费掉
  // （并把 storage 里的键 remove），后挂载的那个拿到的是空正文。
  // 那是 content.js 的既有设计（产物本来就是一个全局待办槽），不是缺陷；
  // 但它意味着「一个产物 → 一个标签页」，所以这里只能单页串行。
  const caseX = await openCase("/case/no-editor?for=timeout");
  const waitForTimeout = (page) => page.waitForFunction(
    () => {
      const r = document.getElementById("mp-injector-root");
      return r && r.getAttribute("data-mpi-state") === "timeout";
    },
    { timeout: 60000, polling: 200 }
  );

  // ── 缺陷 C 的准备：产物要在「超时窗口」附近到达 ──
  // 产物必须先于超时到达（这样它才会被超时分支从队列里挪进 pendingFromStorage），
  // 而编辑器要在超时之后、产物到达后的 5 秒去重窗口**之内**出现——
  // 这正是修复前会丢产物的那个窗口。
  //
  // 写入走 content script 的隔离世界（realm.extWritePending），不走 service
  // worker：SW 会被 Chrome 在 30 秒空闲后回收，而这里恰好要等 30 秒。
  const payloadMarker = "PAYLOAD-" + Math.random().toString(36).slice(2, 10);
  const payloadHtml = "<p>" + payloadMarker + "</p>";
  // 时间基准用「占位 root 出现的时刻」——它与 waitForEditorThenMount() 的起点
  // 几乎同时（content script 里 root 是同步挂上、紧接着开始轮询的），
  // 所以超时点 ≈ root 出现 + 30 秒。固定 sleep 会随机器快慢漂移，
  // 用 root 出现当基准才能保证「产物→超时」的间隔稳定落在 5 秒窗口内。
  await caseX.page.waitForFunction(
    () => !!document.getElementById("mp-injector-root"),
    { timeout: 15000 }
  );
  const rootAt = Date.now();
  // 等到距超时约 1.5 秒再写产物 → 产物与超时的间隔 ≈ 1.5 秒，
  // 编辑器在超时后立刻出现，稳稳落在 5 秒去重窗口内（且不会因为
  // 编辑器插入耗时而滑出窗口）。
  await sleep(Math.max(0, rootAt + 28500 - Date.now()));
  const wrote = await caseX.realm.extWritePending(payloadHtml, "去重视察");
  const payloadAt = Date.now();
  check("⑨-C：产物已写入 storage（隔离世界直写）", wrote === "ok", String(wrote));

  // 等超时
  await waitForTimeout(caseX.page);
  const timeoutAt = Date.now();
  console.log("  产物→超时 间隔 " + (timeoutAt - payloadAt) + "ms");

  const atTimeout = await caseX.page.evaluate(() => {
    const r = document.getElementById("mp-injector-root");
    return {
      state: r.getAttribute("data-mpi-state"),
      mounted: r.getAttribute("data-mpi-mounted"),
      innerLen: r.innerHTML.length
    };
  });
  check("⑨：等待窗口耗尽后 state=timeout", atTimeout.state === "timeout", atTimeout.state);
  check("⑨：超时后仍未挂载", atTimeout.mounted === "false", atTimeout.mounted);
  check("⑨：超时后 root 仍是空的", atTimeout.innerLen === 0, String(atTimeout.innerLen));

  // ══════════════════════════════════════════════════════
  // 缺陷 B：超时之后发消息，必须立刻拿到回执
  // ══════════════════════════════════════════════════════
  // 修复前这里 45 秒都等不到任何响应，调用方永久悬挂。
  // SW 此刻多半已被 Chrome 回收（30 秒空闲），先把它唤醒。
  //
  // 这一步必须在**缺陷 C 的编辑器插入之前**做完：缺陷 C 的判据依赖
  // 「产物→编辑器」的间隔落在 5 秒去重窗口内，而唤醒 SW + 发消息 + 等回执
  // 会花掉好几秒，会把间隔顶出窗口。
  {
    const woke = await wakeServiceWorker(caseX.realm);
    check("⑨：service worker 可被唤醒（30 秒空闲后 Chrome 会回收它）", woke);
    let swLive = browser.targets().find(t =>
      t.url().startsWith("chrome-extension://") && t.url().endsWith("service-worker.js"));
    const sw2 = swLive ? await swLive.worker() : null;

    let bOut = { noSw: true };
    if (sw2) {
      const tabId = await sw2.evaluate(async () => {
        const tabs = await chrome.tabs.query({ url: "https://mp.weixin.qq.com/*" });
        const t = tabs.find(x => (x.url || "").indexOf("/case/no-editor?for=timeout") !== -1);
        return t ? t.id : null;
      });
      if (tabId !== null && tabId !== undefined) {
        const t0 = Date.now();
        bOut = await sw2.evaluate(async (id) => {
          // 10 秒内必须有回执——修复前是「永远没有」。
          const r = await Promise.race([
            chrome.tabs.sendMessage(id, { action: "injectNow", html: "<p>超时后发的消息</p>" })
              .then(v => ({ got: true, response: v }), e => ({ got: false, error: String((e && e.message) || e) })),
            new Promise(res => setTimeout(() => res({ got: null, hung: true }), 10000))
          ]);
          return r;
        }, tabId);
        bOut.elapsedMs = Date.now() - t0;
      }
    }
    console.log("  " + JSON.stringify(bOut));
    check("⑨：超时后发消息拿到了回执（不是永久无响应）", bOut.got === true, JSON.stringify(bOut));
    check("⑨：超时后回执里有 success 字段",
      bOut.response && typeof bOut.response.success === "boolean", JSON.stringify(bOut.response));
    check("⑨：超时后回执明确报告编辑器未就绪",
      bOut.response && bOut.response.success === false &&
      /编辑器未就绪/.test(String(bOut.response.error || "")), JSON.stringify(bOut.response));
    check("⑨：超时后回执在 10 秒内返回（没有永久悬着）",
      bOut.elapsedMs !== undefined && bOut.elapsedMs < 10000, String(bOut.elapsedMs));
  }

  // ── 缺陷 C 的编辑器必须**立刻**插入 ──
  // 这一步是时间敏感的：产物→编辑器的间隔必须落在 5 秒去重窗口内，
  // 否则就测不到缺陷 C 了。所以先插入、先记时间戳，再去做别的断言——
  // 任何别的耗时操作都不能排在它前面。
  await caseX.page.evaluate(() => {
    document.getElementById("editor-slot").innerHTML =
      '<div class="editor-v-root"><div class="appmsg_edit_item">' +
        '<div class="editor-toolbarbox-placeholder">' +
          '<button>图片</button><button>视频</button><button>音频</button>' +
        '</div>' +
        '<div class="rich_media_content">' +
          '<div class="ProseMirror" contenteditable="true"><p>正文</p></div>' +
        '</div>' +
      '</div></div>';
  });
  const editorAt = Date.now();
  console.log("  产物→编辑器 间隔 " + (editorAt - payloadAt) + "ms（去重窗口 5000ms）");
  // 这一条是本组断言的**前提**：只有间隔确实落在 5 秒去重窗口内，
  // 「产物被吞掉」这个失效模式才会被触发；间隔太长就测不到缺陷 C 了。
  check("⑨-C：产物→编辑器的间隔落在 5 秒去重窗口内（前提条件）",
    (editorAt - payloadAt) < 5000, String(editorAt - payloadAt) + "ms");

  // ══════════════════════════════════════════════════════
  // 缺陷 A：超时之后编辑器才出现，仍要挂载
  // ══════════════════════════════════════════════════════
  // 修复前轮询已停，state 会永远停在 timeout，面板再也挂不上。
  {
    let mounted = true;
    try {
      await caseX.page.waitForFunction(
        () => {
          const r = document.getElementById("mp-injector-root");
          return r && r.getAttribute("data-mpi-state") === "mounted";
        },
        { timeout: 20000, polling: 200 }
      );
    } catch (e) { mounted = false; }
    const afterEditor = await caseX.page.evaluate(() => {
      const r = document.getElementById("mp-injector-root");
      const tb = document.querySelector(".editor-toolbarbox-placeholder");
      return {
        state: r.getAttribute("data-mpi-state"),
        mounted: r.getAttribute("data-mpi-mounted"),
        mount: r.getAttribute("data-mpi-mount"),
        inToolbar: !!(tb && tb.contains(r)),
        hasHtmlInput: !!document.getElementById("mpi-html-input")
      };
    });
    check("⑨：超时后编辑器出现，最终挂载了", mounted && afterEditor.state === "mounted",
      JSON.stringify(afterEditor));
    check("⑨：超时后 mounted=true", afterEditor.mounted === "true", afterEditor.mounted);
    check("⑨：超时后挂到工具条", afterEditor.mount === "toolbar", afterEditor.mount);
    check("⑨：超时后 root 在工具条内", afterEditor.inToolbar);
    check("⑨：超时后面板 HTML 出现", afterEditor.hasHtmlInput);
    const apiAfter = await caseX.realm.extEval("typeof window.__mpInjector");
    check("⑨：超时后调试 API 已暴露", apiAfter === "object", String(apiAfter));
  }

  // ══════════════════════════════════════════════════════
  // 缺陷 C：产物在去重窗口内到达 + 编辑器随后出现 → 产物必须落地
  // ══════════════════════════════════════════════════════
  // 修复前：超时分支把产物挪进 pendingFromStorage 却没重置 lastPending，
  // 编辑器在 5 秒去重窗口内出现时，pickUpPendingFromStorage() 被判成重复
  // 而丢弃 —— 面板挂上了、正文却是空的，用户只能刷新页面。
  {
    // 等产物的注入管线跑完（processHtmlInput 是异步的）
    let injected = false;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      injected = await caseX.page.evaluate((m) => {
        const pm = document.querySelector(".rich_media_content .ProseMirror");
        return !!(pm && (pm.innerHTML || "").indexOf(m) >= 0);
      }, payloadMarker);
      if (injected) break;
    }
    check("⑨-C：产物确实注入正文（没被 5 秒去重窗口吞掉）", injected);
    // 标题的去向：setTitle() 写的是**可见标题区**（.title-editor__input 里的
    // ProseMirror）或隐藏的 textarea#title——不是面板的输入框。
    // 这个假页面没有标题区，只有 textarea#title，所以查它。
    const titleIn = await caseX.page.evaluate(() => {
      const ta = document.getElementById("title");
      const te = document.querySelector(".title-editor__input .ProseMirror");
      return { ta: ta ? ta.value : null, te: te ? te.textContent : null };
    });
    check("⑨-C：产物的标题也写进了标题区", titleIn.ta === "去重视察", JSON.stringify(titleIn));
    await caseX.page.close();
  }

// ══════════════════════════════════════════════════════
  // ⑩ 真实后台工具条结构 → 按钮必须挂在「导入文档」那一组
  // ══════════════════════════════════════════════════════
  //
  // 这一组针对的是**真实后台实测出来的挂载点**（2026-10-24 第二次调整）。
  //
  // 真实后台（2026-10-24，Arc）的工具条结构是：
  //
  //   .media_header_wrap js_header_wrap      ← 工具条容器（实测 1082×45）
  //   ├── .media_header_placeholder          ← 左侧空占位
  //   ├── .media_list_box (display:block, position:relative)
  //   │   └── .media_list_box_inner
  //   │       ├── ul.tpl_list  ①             ← 3 项（图片 / 视频 / 音频）
  //   │       ├── ul.tpl_list  ②             ← 9 项（插入类按钮主体）
  //   │       └── .media_list_box_mask
  //   └── .media_header_account js_header_account
  //       ├── ul.media_extra_list
  //       │   └── .media_extra_inner         ← ★ 按钮挂在这里
  //       │       └── li.media_extra_item.import_file  ← 官方「导入文档」
  //       ├── ul.tpl_list  ③                 ← 1 项（legalCheck）
  //       └── .weui-desktop-layout__extra.tpl_header_extra
  //
  // 挂载点为什么是 .media_extra_inner（而不是「li 最多的那个 ul.tpl_list」）：
  //
  //   ① 语义——「导入文档」和「排版注入」是同一类动作（把外部内容拿进来），
  //      放一起一眼就知道是干什么的；混在插入类按钮里反而找不到。
  //   ② 视觉——ul.tpl_list 自身带 rgba(0,0,0,0.03) 底色，而 .media_extra_list /
  //      .media_extra_inner 都是**透明**的。按钮也有同色底时，挂在 ul.tpl_list
  //      上会叠成两层灰（rgb(240)），挂在透明组上只有一层（rgb(247)），
  //      和官方完全一致。
  //
  // 挂到**哪一层**也很讲究：ul.media_extra_list 是 inline-block，它的第一个
  // 子节点是 block 的 .media_extra_inner。把 root 挂到 ul 上会成为 ul 的第二个
  // 子节点——inline-flex 的 root 排在 block 的 inner 之后，直接**换行掉到
  // 第二行**（实测 top 从 9 变成 45，ul 高度从 36 变成 72）。
  // 所以要挂到 .media_extra_inner 里面，与官方那个 li 同级。
  //
  // 旧代码把按钮 append 到 .editor-toolbarbox-placeholder（**旧版类名**，新版里
  // 它是个 position:fixed 的空占位 div）→ 按钮跑到视口**最左边**（实测 left=2），
  // 展开的面板跟着跑到屏幕外（实测 left=-270）。
  //
  // 为什么 ①②③④⑤⑥⑦⑧⑨ 都没抓到：它们用的 fixture 是「旧版类名 + div 里直接
  // 放一排 <button>」，那个形状把真实后台的三个坑都遮住了——
  //   ① .editor-toolbarbox-placeholder 在真实新版里是空的、在 fixture 里是满的；
  //   ② .media_list_box 不是 flex，fixture 里根本没有这一层；
  //   ③ 真实后台有**三个**同名 ul.tpl_list，fixture 里只有一个。
  console.log("--- ⑩ 真实工具条结构 → 按钮挂在「导入文档」那一组 ---");
  {
    const { page, realm } = await openCase("/case/real-toolbar");
    await sleep(2500);

    const dom = await page.evaluate(() => {
      const root = document.getElementById("mp-injector-root");
      const btn = document.getElementById("mpi-toggle-btn");
      // 官方那个「导入文档」按钮
      const official = document.querySelector("li.media_extra_item.import_file");
      const extraInner = document.querySelector(".media_extra_inner");
      const extraList = document.querySelector("ul.media_extra_list");
      const account = document.querySelector(".media_header_account");
      const placeholder = document.querySelector(".editor-toolbarbox-placeholder");
      const headerPlaceholder = document.querySelector(".media_header_placeholder");
      const listBox = document.querySelector(".media_list_box");

      // 真实后台有**三个** ul.tpl_list（3 项 / 9 项 / 1 项）。
      const uls = Array.from(document.querySelectorAll("ul.tpl_list"));
      const ul = uls.length
        ? uls.reduce((a, b) => (b.children.length > a.children.length ? b : a))
        : null;
      const ulItemCounts = uls.map(u => u.children.length);
      // li 计数（不含插件挂上去的 root）：这才是「这个列表有几个原生按钮」。
      const ulLiCounts = uls.map(u =>
        Array.from(u.children).filter(c => c.tagName === "LI").length);
      // 页面上的原生 li 一共 13 个（3 + 9 + 1）。
      const allItems = document.querySelectorAll("ul.tpl_list > li.tpl_item");

      const rootCs = root ? getComputedStyle(root) : null;
      const btnCs = btn ? getComputedStyle(btn) : null;
      const officialCs = official ? getComputedStyle(official) : null;
      const btnRect = btn ? btn.getBoundingClientRect() : null;
      const officialRect = official ? official.getBoundingClientRect() : null;
      const panel = document.querySelector(".mpi-panel");
      const panelRect = panel ? panel.getBoundingClientRect() : null;

      // 祖先链上有没有 overflow 会把面板裁掉。真实后台实测全是 visible，
      // 但这条断言要能在将来微信加了 overflow:hidden 时立刻响。
      let clippedBy = null;
      if (panel) {
        let el = panel.parentElement;
        while (el && el !== document.documentElement) {
          const ov = getComputedStyle(el).overflow;
          if (ov && ov !== "visible") { clippedBy = el.tagName + "." + el.className + " overflow:" + ov; break; }
          el = el.parentElement;
        }
      }

      // 面板的**包含块**：面板是 position:absolute，它挂在 root 里，
      // 而 root 自己就是 position:relative（content.js 的样式），所以包含块
      // 是 root —— right:0 对齐到 root 的右边缘，正好等于按钮的右边缘。
      const listBoxPosition = listBox ? getComputedStyle(listBox).position : null;
      const panelOffsetParent = panel
        ? (panel.offsetParent
            ? (panel.offsetParent.id ? "#" + panel.offsetParent.id
                                     : panel.offsetParent.tagName + "." + panel.offsetParent.className)
            : null)
        : null;

      // 「可见可点」：面板中心点上 elementFromPoint 必须命中面板内部的元素。
      // 这一条同时验了两件事：面板没被祖先裁掉，且没被别的浮层盖住。
      let hitPanel = false;
      let hitTag = null;
      if (panel && panelRect && panelRect.width > 0 && panelRect.height > 0) {
        const px = panelRect.left + panelRect.width / 2;
        const py = panelRect.top + panelRect.height / 2;
        const hit = document.elementFromPoint(px, py);
        hitPanel = !!(hit && panel.contains(hit));
        hitTag = hit ? hit.tagName + "." + hit.className : null;
      }

      // 按钮中心点上 elementFromPoint 必须命中按钮自己（按钮没被盖住）。
      let hitBtn = false;
      if (btn && btnRect && btnRect.width > 0) {
        const hit = document.elementFromPoint(
          btnRect.left + btnRect.width / 2,
          btnRect.top + btnRect.height / 2);
        hitBtn = !!(hit && (hit === btn || btn.contains(hit)));
      }

      // 我们的图标现在走**背景图**（不再有 <svg> 元素），所以「图标所在的
      // 那一层」就是按钮本身。祖先链从按钮往上走。
      const btnSvg = btn ? btn.querySelector("svg") : null;

      // 面板默认就是展开的（data-open="true"），所以它此刻已经在文档流里，
      // 可以直接量位置——不需要先点按钮（点了反而会收起）。
      return {
        hasRoot: !!root,
        state: root ? root.getAttribute("data-mpi-state") : null,
        mounted: root ? root.getAttribute("data-mpi-mounted") : null,
        mount: root ? root.getAttribute("data-mpi-mount") : null,

        // ── 官方「导入文档」按钮 ──
        officialExists: !!official,
        officialWidth: officialRect ? officialRect.width : null,
        officialBg: officialCs ? officialCs.backgroundColor : null,
        officialColor: officialCs ? officialCs.color : null,

        // ── 挂载点 ──
        // root 的直接父级就是 .media_extra_inner（与官方那个 li 同级）
        rootParentIsExtraInner: !!(root && extraInner && root.parentElement === extraInner),
        rootParentTag: root && root.parentElement ? root.parentElement.tagName : null,
        rootParentClass: root && root.parentElement ? root.parentElement.className : null,
        // root **不是** ul.media_extra_list 的**直接子节点**。
        //
        // 这里必须用 parentElement 而不是 contains()：root 挂到
        // .media_extra_inner 里，它**在** ul.media_extra_list 的子树内是
        // 必然的（contains() 为 true）。真正要排除的是「root 直接挂在 ul 上」——
        // 那样它就成了 ul 的第二个子节点，inline-flex 排在 block 的 inner
        // 之后，直接换行掉到第二行（实测 top 从 9 跳到 45）。
        rootParentIsExtraList: !!(root && extraList && root.parentElement === extraList),
        // root 在 ul.media_extra_list 的子树内（信息项，断言用上面的直接父级）
        rootInExtraListSubtree: !!(extraList && root && extraList.contains(root)),
        // root **不**在任何 ul.tpl_list 里
        rootInAnyTplList: uls.some(u => u.contains(root)),
        btnInAnyTplList: uls.some(u => u.contains(btn)),
        // root **在** .media_header_account 里（官方按钮所在的那一组）
        rootInAccount: !!(account && root && account.contains(root)),
        btnInAccount: !!(account && btn && account.contains(btn)),
        // root 在官方那个 li **之后**（DOM 顺序）
        //
        // 位语义（容易搞反）：official.compareDocumentPosition(root) 里的
        // other 是 root、reference 是 official。DOCUMENT_POSITION_FOLLOWING
        // 表示「other 在 reference **之后**」——正好就是我们要的。
        afterOfficial: !!(official && root &&
          (official.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0),
        // root 的左边距（与官方按钮之间的留白）
        rootMarginLeft: rootCs ? rootCs.marginLeft : null,
        // 实际用的间距（25 / 12 / 0，按可用宽度选）
        rootGap: root ? root.getAttribute("data-mpi-gap") : null,
        rootDisplay: rootCs ? rootCs.display : null,
        // 按钮**不在**旧版空占位里
        btnInPlaceholder: !!(placeholder && btn && placeholder.contains(btn)),
        rootInPlaceholder: !!(placeholder && root && placeholder.contains(root)),
        // 按钮**不在**左侧空占位里
        btnInHeaderPlaceholder: !!(headerPlaceholder && btn && headerPlaceholder.contains(btn)),
        rootInHeaderPlaceholder: !!(headerPlaceholder && root && headerPlaceholder.contains(root)),
        // 按钮不在非 flex 的 .media_list_box 里（挂那层会掉行）
        // 注意：不能查 listBox.contains(root) —— 挂到 ul.tpl_list 就在它里面，
        // 挂在 .media_extra_inner 时它更不在里面；真正要排除的是
        // 「root 的直接父级是 .media_list_box」。
        rootParentIsListBox: !!(root && root.parentElement === listBox),

        // ── fixture 的三个同名列表（前提）──
        ulItemCounts: ulItemCounts,
        ulLiCounts: ulLiCounts,
        pickedUlLiCount: ulLiCounts.length ? Math.max.apply(null, ulLiCounts) : 0,
        pickedUlIndex: ul ? uls.indexOf(ul) : -1,
        itemCount: allItems.length,

        // ── 排版 ──
        // 同一行：与官方按钮的 top 差
        sameRowDelta: (btnRect && officialRect)
          ? Math.abs(btnRect.top - officialRect.top) : null,
        // 不重叠：我们的按钮左边缘必须在官方按钮右边缘之后
        noOverlap: (btnRect && officialRect)
          ? (btnRect.left >= officialRect.right) : null,
        overlapGap: (btnRect && officialRect)
          ? (btnRect.left - officialRect.right) : null,
        // **图标**之间的间距——用户真正看到的是这个，不是方块边缘的距离。
        // 官方那个 li 的图标居中在 56px 方块里（两侧各留 16px），
        // 我们也一样。所以图标间距 = 方块间距 + 32 - 32 = 方块间距 + 0？
        // 不对：官方图标右边缘 = li.left + 40，我们图标左边缘 = btn.left + 16，
        // 所以图标间距 = btn.left + 16 - (li.left + 40) = 方块间距 - 8。
        iconGap: (btnRect && officialRect)
          ? ((btnRect.left + 16) - (officialRect.left + 40)) : null,
        btnWidth: btnRect ? btnRect.width : null,
        btnHeight: btnRect ? btnRect.height : null,
        btnLeft: btnRect ? btnRect.left : null,
        btnRight: btnRect ? btnRect.right : null,
        btnBottom: btnRect ? btnRect.bottom : null,
        officialRight: officialRect ? officialRect.right : null,
        // 「导入文档」那一组有没有换行（换行后 ul 高度会从 36 变成 72）
        extraListHeight: extraList ? extraList.getBoundingClientRect().height : null,
        // 够不够放下两个按钮（官方 56 + 间距 12 + 我们 86 = 154）
        extraInnerWidth: extraInner ? extraInner.getBoundingClientRect().width : null,

        // ── 视觉：图标底色与官方按钮底色一致（都是一层灰）──
        //
        // 关键：面板默认是**展开**的，展开态的图标底色是淡绿
        // （--mpi-accent-weak），不是灰的。灰色的规格要在**收起态**量——
        // ⑫-B 组已经量了，这里关心的是「**祖先链上有没有第二层灰**」。
        //
        // 祖先链：从**按钮**往上走到 .media_header_account，路上每一个元素的
        // background-color。凡是 rgba(0,0,0,0.03) 的都是「一层灰」。
        // 挂在透明组上 → 链上 0 层额外灰；挂在 ul.tpl_list 上 → 链上有 1 层，
        // 合成后变成 rgb(240)（比官方的单层 rgb(247) 明显更暗更脏）。
        //
        // 注意起点是**按钮**而不是图标：图标已经改成 background-image，
        // 按钮里不再有 <svg> 元素了。
        ancestorGrayLayers: (function () {
          if (!btn) return null;
          const layers = [];
          let el = btn.parentElement;
          while (el && el !== document.body) {
            const bg = getComputedStyle(el).backgroundColor;
            if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
              layers.push(el.tagName + "." + el.className + " => " + bg);
            }
            el = el.parentElement;
          }
          return layers;
        })(),
        // ul.tpl_list 自身的底色（实测值：带 rgba(0,0,0,0.03) 的灰）
        tplListBg: ul ? getComputedStyle(ul).backgroundColor : null,
        // 「导入文档」那一组的容器是**透明**的（这正是选它当挂载点的理由）
        extraListBg: extraList ? getComputedStyle(extraList).backgroundColor : null,
        extraInnerBg: extraInner ? getComputedStyle(extraInner).backgroundColor : null,
        btnSvgBg: btnSvg ? getComputedStyle(btnSvg).backgroundColor : null,

        // ── 面板位置 ──
        panelExists: !!panel,
        panelOpen: root ? root.getAttribute("data-open") : null,
        panelWidth: panelRect ? panelRect.width : null,
        panelLeft: panelRect ? panelRect.left : null,
        panelRight: panelRect ? panelRect.right : null,
        panelTop: panelRect ? panelRect.top : null,
        viewportWidth: window.innerWidth,
        // 可见性
        clippedBy: clippedBy,
        listBoxPosition: listBoxPosition,
        panelOffsetParent: panelOffsetParent,
        hitPanel: hitPanel,
        hitTag: hitTag,
        hitBtn: hitBtn,
        // 面板自己的背景（用于确认面板是独立的浮层，不参与工具条底色叠加）
        panelBg: panel ? getComputedStyle(panel).backgroundColor : null
      };
    });

    // 先确认 fixture 本身成立——否则后面的断言可能因为 fixture 写错而
    // 「因为错误的原因通过」。
    check("⑩：fixture 成立——官方「导入文档」按钮存在（li.media_extra_item.import_file）",
      dom.officialExists);
    check("⑩：fixture 成立——官方按钮是 56×36（实测值）",
      dom.officialWidth !== null && Math.abs(dom.officialWidth - 56) <= 1,
      String(dom.officialWidth));
    check("⑩：fixture 成立——官方按钮底色是 rgba(0, 0, 0, 0.03)",
      dom.officialBg === "rgba(0, 0, 0, 0.03)", String(dom.officialBg));
    check("⑩：fixture 成立——三个 ul.tpl_list",
      dom.ulItemCounts.length === 3, JSON.stringify(dom.ulItemCounts));
    check("⑩：fixture 成立——原生 li 数是 3 / 9 / 1",
      dom.ulLiCounts[0] === 3 && dom.ulLiCounts[1] === 9 && dom.ulLiCounts[2] === 1,
      JSON.stringify(dom.ulLiCounts));
    check("⑩：fixture 成立——工具条里有 13 个原生 li",
      dom.itemCount === 13, String(dom.itemCount));
    // 余量不够的话两个按钮装不下 → root 被挤到第二行 → 「同一行」断言就废了。
    // 154px 是下限（官方 56 + 间距 12 + 我们 86）；fixture 给的是 180px。
    check("⑩：fixture 成立——.media_extra_inner 够放下两个按钮（>= 154px）",
      dom.extraInnerWidth !== null && dom.extraInnerWidth >= 154,
      String(dom.extraInnerWidth));
    check("⑩：页面已挂载", dom.mounted === "true", dom.mounted);

    // ── 挂载位置 ──
    check("⑩：挂到「导入文档」那一组（data-mpi-mount=extra）",
      dom.mount === "extra", dom.mount);
    check("⑩：root 的直接父级是 .media_extra_inner（与官方那个 li 同级）",
      dom.rootParentIsExtraInner === true,
      "parent=" + dom.rootParentTag + "." + dom.rootParentClass);
    check("⑩：root 不是 ul.media_extra_list 的直接子节点（挂那层会换行掉到第二行）",
      dom.rootParentIsExtraList === false, String(dom.rootParentIsExtraList));
    check("⑩：root 在 ul.media_extra_list 的子树内（确实挂在那组里）",
      dom.rootInExtraListSubtree === true, String(dom.rootInExtraListSubtree));
    check("⑩：root 不在任何 ul.tpl_list 里",
      dom.rootInAnyTplList === false && dom.btnInAnyTplList === false,
      "root=" + dom.rootInAnyTplList + " btn=" + dom.btnInAnyTplList);
    check("⑩：root 在 .media_header_account 里（官方按钮所在的那一组）",
      dom.rootInAccount === true, String(dom.rootInAccount));
    check("⑩：root 在官方 li.media_extra_item.import_file 之后（DOM 顺序）",
      dom.afterOfficial === true, String(dom.afterOfficial));
    check("⑩：root 的 margin-left 是 6px（对齐微信「⋯图标 → 导入文档图标」的 38px 节奏）",
      dom.rootMarginLeft === "6px", String(dom.rootMarginLeft));
    check("⑩：data-mpi-gap 记录了实际用的间距（6 / 2 / 0，按可用宽度选）",
      ["6px", "2px", "0px"].indexOf(dom.rootGap) >= 0, String(dom.rootGap));
    check("⑩：按钮不在旧版 .editor-toolbarbox-placeholder 里",
      dom.btnInPlaceholder === false && dom.rootInPlaceholder === false,
      "btn=" + dom.btnInPlaceholder + " root=" + dom.rootInPlaceholder);
    check("⑩：按钮不在 .media_header_placeholder 里",
      dom.btnInHeaderPlaceholder === false && dom.rootInHeaderPlaceholder === false,
      "btn=" + dom.btnInHeaderPlaceholder + " root=" + dom.rootInHeaderPlaceholder);
    check("⑩：按钮的直接父级不是非 flex 的 .media_list_box（挂那层会掉行）",
      dom.rootParentIsListBox === false,
      "parent=" + dom.rootParentTag + "." + dom.rootParentClass);

    // ── 排版 ──
    // 同一行：与官方按钮的 top 差小于 12px
    check("⑩：与官方「导入文档」按钮同一行（top 差 < 12px）",
      dom.sameRowDelta !== null && dom.sameRowDelta < 12,
      "delta=" + dom.sameRowDelta);
    check("⑩：与官方按钮不重叠（btn.left >= official.right）",
      dom.noOverlap === true, "gap=" + dom.overlapGap);
    // margin-left 12px 要**真的变成视觉间距**：两个 inline-block 挨着只有
    // 2px 的空白字符间隔，所以实际间隙 = 12 + 2 ≈ 14px。留 1px 容差。
    check("⑩：margin-left 真的变成了视觉间距（方块 gap >= 6px）",
      dom.overlapGap !== null && dom.overlapGap >= 6,
      "gap=" + dom.overlapGap);
    // **图标**间距：微信自己的「⋯图标 → 导入文档图标」实测是 38px
    //（「超链接图标 → 小程序图标」是 24px）。我们要跟紧邻的官方按钮对齐，
    // 所以图标间距也该是 38px —— 这才是用户眼睛看到的那个距离。
    check("⑩：图标之间的间距是 38px（对齐微信「⋯→导入文档」的图标节奏）",
      dom.iconGap !== null && Math.abs(dom.iconGap - 38) <= 1,
      "iconGap=" + dom.iconGap);
    check("⑩：官方按钮没有被插件挤动（仍是 56px 宽）",
      dom.officialWidth !== null && Math.abs(dom.officialWidth - 56) <= 1,
      String(dom.officialWidth));
    // 换行的话 ul 高度会从 36 变成 72（root 掉到第二行）
    check("⑩：「导入文档」那一组没有换行（ul 高度 = 36px，一行放得下）",
      dom.extraListHeight !== null && Math.abs(dom.extraListHeight - 36) <= 1,
      String(dom.extraListHeight));
    check("⑩：按钮宽度合理（> 40 且 < 200）",
      dom.btnWidth !== null && dom.btnWidth > 40 && dom.btnWidth < 200,
      String(dom.btnWidth));
    check("⑩：按钮高度 36px（官方同款）",
      dom.btnHeight !== null && Math.abs(dom.btnHeight - 36) <= 1,
      String(dom.btnHeight));

    // ── 项目符号 ──
    // 挂到 .media_extra_inner（div）里时 root 不是列表项，浏览器不会给它
    // 渲染出项目符号——判据是 computed display 不是 list-item。
    //
    // 注意 content.js 里那行 `if (toolbar.tagName === 'UL') root.style.listStyle
    // = 'none'` 在这条路径上**不执行**（toolbar 是 DIV）：它是为「挂在
    // ul.tpl_list 上」准备的兜底。所以这里不能断言 list-style === 'none'。
    check("⑩：按钮没有项目符号（root 的 display 不是 list-item）",
      dom.rootDisplay !== "list-item", String(dom.rootDisplay));

    // ── 视觉：只有一层灰 ──
    //
    // 挂在透明组上，我们的图标底色与官方按钮底色**完全相同**（一层灰）。
    // 挂在 ul.tpl_list（自带 rgba(0,0,0,0.03) 底色）上时，两层灰会叠成
    // rgb(240)，比官方的单层 rgb(247) 明显更暗更脏。
    //
    // 这里不能直接比图标的 computed backgroundColor：面板默认是**展开**的，
    // 展开态图标底色是淡绿（--mpi-accent-weak）。收起态的灰色规格由 ⑫-B
    // 组断言。这一组要验的是**祖先链上有没有第二层灰**——那才是挂载点
    // 选「导入文档」这一组的真正理由。
    check("⑩：「导入文档」那一组的容器是透明的（不是灰底）",
      dom.extraListBg === "rgba(0, 0, 0, 0)" &&
      dom.extraInnerBg === "rgba(0, 0, 0, 0)",
      "ul=" + dom.extraListBg + " inner=" + dom.extraInnerBg);
    check("⑩：ul.tpl_list 自身带 rgba(0,0,0,0.03) 底色（实测值，正是要避开的）",
      dom.tplListBg === "rgba(0, 0, 0, 0.03)", String(dom.tplListBg));
    // 祖先链上**没有**任何一层额外的 rgba(0,0,0,0.03) 灰底。
    // （链上只允许有 .appmsg_edit_item 的 #fff 这类白底。）
    check("⑩：图标祖先链上没有第二层灰（挂透明组 → 只有一层灰）",
      dom.ancestorGrayLayers !== null &&
      !dom.ancestorGrayLayers.some(l => l.indexOf("rgba(0, 0, 0, 0.03)") !== -1),
      JSON.stringify(dom.ancestorGrayLayers));
    check("⑩：官方按钮底色是 rgba(0, 0, 0, 0.03)（我们的图标要跟它一样）",
      dom.officialBg === "rgba(0, 0, 0, 0.03)",
      String(dom.officialBg));

    // ── 面板位置 ──
    // 面板是 position:absolute; right:0; top:calc(100% + 6px)，
    // 所以它应该落在按钮**正下方**并**右对齐**按钮右边缘。
    check("⑩：面板存在且是展开态", dom.panelExists && dom.panelOpen === "true",
      "exists=" + dom.panelExists + " open=" + dom.panelOpen);
    check("⑩：面板宽度 360px 左右（340~380）",
      dom.panelWidth !== null && dom.panelWidth >= 340 && dom.panelWidth <= 380,
      String(dom.panelWidth));
    check("⑩：面板右对齐按钮右边缘（|panel.right - btn.right| <= 6）",
      dom.panelRight !== null && dom.btnRight !== null &&
      Math.abs(dom.panelRight - dom.btnRight) <= 6,
      "panel.right=" + dom.panelRight + " btn.right=" + dom.btnRight);
    check("⑩：面板落在按钮正下方（panel.top >= btn.bottom）",
      dom.panelTop !== null && dom.btnBottom !== null && dom.panelTop >= dom.btnBottom,
      "panel.top=" + dom.panelTop + " btn.bottom=" + dom.btnBottom);
    // 这条正是旧 bug 会踩的：挂到旧版空占位上时，实测 panel.left = -270（跑到屏幕外）
    check("⑩：面板不超出视口左边界（panel.left >= 0）",
      dom.panelLeft !== null && dom.panelLeft >= 0, String(dom.panelLeft));
    check("⑩：面板不超出视口右边界",
      dom.panelRight !== null && dom.panelRight <= dom.viewportWidth,
      "panel.right=" + dom.panelRight + " vw=" + dom.viewportWidth);

    // ── 面板没被祖先裁掉 ──
    //
    // 四条一起看：
    //   ① 祖先链上没有 overflow != visible 的元素 —— 否则面板会被裁掉
    //      （真实后台实测这条链上全是 visible）；
    //   ② .media_list_box 的 position 仍是 relative（实测值）——
    //      一旦变成 static，包含块就会上溯，面板会左移一大截；
    //   ③ 面板的 offsetParent 是 root 本身（root 是 position:relative）——
    //      这决定 right:0 对齐到哪；
    //   ④ elementFromPoint 命中面板内部 —— 「看得见 + 点得到」的最终判据。
    check("⑩：面板没被任何祖先的 overflow 裁掉",
      dom.clippedBy === null, String(dom.clippedBy));
    check("⑩：.media_list_box 仍是 position:relative（实测值）",
      dom.listBoxPosition === "relative", String(dom.listBoxPosition));
    check("⑩：面板的包含块是 root 本身（#mp-injector-root）",
      dom.panelOffsetParent === "#mp-injector-root",
      String(dom.panelOffsetParent));
    check("⑩：面板可见可点（elementFromPoint 命中面板内部）",
      dom.hitPanel === true, "hit=" + dom.hitTag);
    check("⑩：按钮可见可点（elementFromPoint 命中按钮）",
      dom.hitBtn === true);

    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑪ 窄视口钳制 → 展开的面板必须留在视口内
  // ══════════════════════════════════════════════════════
  //
  // 背景（这是一个真实存在的 bug）：面板是 position:absolute; right:0，
  // 它的包含块是最近的 position:relative 祖先（真实后台里是 .media_list_box），
  // **不是视口**。max-width: calc(100vw - 24px) 只限制**宽度**，管不住**位置**。
  //
  // 窗口调窄到工具条本身比视口还宽时，root 的右边缘已经跑到视口外，
  // 面板跟着跑出去——右半截看不见、也点不到。
  // 实测（改视口宽度，修复前）：1280 正常；900 溢出 +81.9px；
  // 700 溢出 +281.9px；500 溢出 +481.9px。
  //
  // 修复：clampPanelToViewport() 量出超出的距离写进 CSS 变量 --mpi-shift-x，
  // 由 `transform: translateX(var(--mpi-shift-x, 0px))` 吃掉。
  //
  // 这一组要验的是**钳制真的生效**，不是「恰好没溢出」——
  // 所以每个宽度都先断言「按钮自己确实在视口外」这个前提。
  //
  // 注意：窄视口下工具条本身比视口宽，原生按钮会被挤出视口/挤到第二行
  // ——那是另一个已知问题，本组**不涉及**「同一行」的判断，
  // 只测面板的位置与可见性。
  console.log("--- ⑪ 窄视口钳制 → 面板留在视口内 ---");
  {
    const { page } = await openCase("/case/real-toolbar");
    await sleep(2500);

    // 量一组面板 / 按钮 / root 的几何数据。
    //
    // hitInside 要求 elementFromPoint 命中的是面板**内部**的元素，
    // 且不是 panel 自身、不是 root、不是按钮——避免「命中一层空壳」也算过。
    async function measure() {
      return await page.evaluate(() => {
        const panel = document.querySelector(".mpi-panel");
        const btn = document.getElementById("mpi-toggle-btn");
        const root = document.getElementById("mp-injector-root");
        if (!panel || !btn || !root) return null;
        const r = panel.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        const rr = root.getBoundingClientRect();
        const cs = getComputedStyle(panel);
        const shiftRaw = cs.getPropertyValue("--mpi-shift-x").trim();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 20);
        return {
          vw: window.innerWidth,
          panelLeft: r.left,
          panelRight: r.right,
          panelTop: r.top,
          panelWidth: r.width,
          btnLeft: br.left,
          btnRight: br.right,
          rootLeft: rr.left,
          rootRight: rr.right,
          shift: shiftRaw,
          shiftPx: parseFloat(shiftRaw) || 0,
          transform: cs.transform,
          open: root.getAttribute("data-open"),
          hitInside: !!(hit && panel.contains(hit) &&
                        hit !== panel && hit !== root && hit !== btn),
          hitTag: hit ? hit.tagName + "." + hit.className : null
        };
      });
    }

    // 等钳制跑过：--mpi-shift-x 一旦被 clampPanelToViewport() 写过就非空
    // （值本身可能是 0px，所以判据是「非空」而不是「非 0」）。
    //
    // 超时**不抛**——钳制被关掉时这里会超时，但那样的话应该由后面的断言
    // 如实报 FAIL，而不是让整个 suite 以 FATAL 崩掉（崩掉看不出是哪条坏了）。
    async function waitClamped() {
      try {
        await page.waitForFunction(() => {
          const p = document.querySelector(".mpi-panel");
          return !!(p && getComputedStyle(p).getPropertyValue("--mpi-shift-x").trim() !== "");
        }, { timeout: 5000, polling: 100 });
        return true;
      } catch (e) { return false; }
    }

    for (const w of [900, 700, 500]) {
      await page.setViewport({ width: w, height: 900 });
      await sleep(300);
      await waitClamped();
      await sleep(200);
      const m = await measure();
      console.log("  vw=" + w + " " + JSON.stringify({
        panelLeft: m && m.panelLeft, panelRight: m && m.panelRight,
        btnRight: m && m.btnRight, rootRight: m && m.rootRight,
        shift: m && m.shift, hit: m && m.hitTag
      }));

      // ── 前提：按钮自己确实在视口外 ──
      // 不确认这一点的话，「shift != 0」就可能只是碰巧（比如按钮还在视口内，
      // 只是面板本来就该在那儿），测不到钳制逻辑。
      check("⑪-" + w + "：前提成立——按钮自身已在视口外（btn.right > vw）",
        m && m.btnRight > m.vw, "btn.right=" + (m && m.btnRight) + " vw=" + (m && m.vw));

      // ── ① 不超出右边界 ──
      // 面板右边缘要留在视口内，并留出 12px 的安全边距（clamp 用的就是 12）。
      // 这里留 1px 容差给亚像素。
      check("⑪-" + w + "：面板不超出视口右边界（right <= vw - 12 + 1）",
        m && m.panelRight <= m.vw - 12 + 1,
        "panel.right=" + (m && m.panelRight) + " vw=" + (m && m.vw));

      // ── ② 不超出左边界 ──
      check("⑪-" + w + "：面板不超出视口左边界（left >= 12 - 1）",
        m && m.panelLeft >= 12 - 1,
        "panel.left=" + (m && m.panelLeft));

      // ── ③ 钳制变量确实被写上了 ──
      // 这条排除「碰巧没溢出所以不用钳」的假阳性。
      check("⑪-" + w + "：钳制变量被写上了（--mpi-shift-x 不是 0px）",
        m && m.shift !== "" && m.shift !== "0px" && m.shiftPx < 0,
        "shift=" + (m && m.shift));

      // ── ④ 面板仍然贴着按钮 ──
      //
      // 「贴着」的可达上界有个几何前提：面板要留在视口内，
      // 它能到的最右位置是 vw - 12。所以：
      //   · 按钮在视口内时，理想锚点就是按钮右边缘（dist = 0）；
      //   · 按钮自己在视口外时，理想锚点是 vw - 12，此时 dist 的**最小值**
      //     = btn.right - (vw - 12) —— 这是几何上消不掉的。
      // 任务给的上界是 400：900/700 下几何最小值（93.9 / 293.9）都远小于 400；
      // 500 下几何最小值是 493.9 —— 此时 400 是不可能满足的
      //（面板要留在视口内，就只能离按钮 493.9px），所以上界取
      // max(400, 几何最小值)。同时用一条更严的「锚点精确性」断言兜住：
      // 面板必须精确落在可达锚点上，而不是随便找个位置。
      const dist = m ? Math.abs(m.panelRight - m.btnRight) : Infinity;
      const geomMin = m ? Math.max(0, m.btnRight - (m.vw - 12)) : Infinity;
      const distLimit = Math.max(400, geomMin + 2);
      const anchor = m ? Math.min(m.btnRight, m.vw - 12) : NaN;
      check("⑪-" + w + "：面板仍贴着按钮（|panel.right - btn.right| <= " +
        Math.round(distLimit) + "）",
        m && dist <= distLimit,
        "dist=" + (m ? dist.toFixed(1) : "?") + " 几何最小值=" +
        (m ? geomMin.toFixed(1) : "?") + " 按钮右边缘=" + (m && m.btnRight));
      check("⑪-" + w + "：面板精确落在可达锚点上（右对齐按钮，或顶到视口右边界）",
        m && Math.abs(m.panelRight - anchor) <= 6,
        "panel.right=" + (m && m.panelRight) + " anchor=" +
        (m ? anchor.toFixed(1) : "?"));
      // 拉回量必须**恰好**等于按钮自身的溢出量：多拉是浪费（面板离按钮更远），
      // 少拉就是没钳住。
      check("⑪-" + w + "：拉回量正好等于按钮自身的溢出量（不多拉不少拉）",
        m && Math.abs(Math.abs(m.shiftPx) - geomMin) <= 2,
        "shift=" + (m && m.shift) + " 溢出量=" + (m ? geomMin.toFixed(1) : "?"));

      // ── ⑤ 面板仍然可见可点 ──
      check("⑪-" + w + "：面板仍然可见可点（elementFromPoint 命中面板内部）",
        m && m.hitInside === true, "hit=" + (m && m.hitTag));
    }

    // ── ⑥ 拉宽视口 → 钳制自动解除 ──
    // resize 监听器会重新跑一次 clampPanelToViewport()，偏移量应归零，
    // 面板重新贴回按钮右边缘。
    await page.setViewport({ width: 1280, height: 900 });
    await sleep(300);
    try {
      await page.waitForFunction(() => {
        const p = document.querySelector(".mpi-panel");
        return !!(p && getComputedStyle(p).getPropertyValue("--mpi-shift-x").trim() === "0px");
      }, { timeout: 5000, polling: 100 });
    } catch (e) { /* 归零没发生 → 由下面的断言报 FAIL */ }
    await sleep(200);
    const back = await measure();
    console.log("  回到 1280 " + JSON.stringify({
      panelLeft: back && back.panelLeft, panelRight: back && back.panelRight,
      btnRight: back && back.btnRight, shift: back && back.shift
    }));
    check("⑪：拉宽视口后 --mpi-shift-x 归零",
      back && back.shift === "0px", back && back.shift);
    check("⑪：拉宽视口后面板重新右对齐按钮（|panel.right - btn.right| <= 6）",
      back && Math.abs(back.panelRight - back.btnRight) <= 6,
      "panel.right=" + (back && back.panelRight) + " btn.right=" + (back && back.btnRight));
    check("⑪：拉宽视口后面板仍在视口内（right <= vw - 12 + 1）",
      back && back.panelRight <= back.vw - 12 + 1,
      "panel.right=" + (back && back.panelRight) + " vw=" + (back && back.vw));

    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑫ 「导入 HTML」入口 + 入口按钮的微信官方规格
  // ══════════════════════════════════════════════════════
  //
  // ⑫ 覆盖两个新加的功能：
  //
  //   ⑫-A「导入 HTML」：点标签行里那个按钮 → 选一个 .html 文件 → 内容读进
  //        面板 → 走**完全相同**的处理管线（CSS 转 inline style、SVG 净化、
  //        图片分类）。这一组的难点在「怎么把文件喂给那个 file input」：
  //
  //        content.js 里那个 input 是**动态创建**的——
  //        document.createElement('input') → .click()，全程不在 DOM 里。
  //        puppeteer 的 uploadFile() 需要一个 ElementHandle，所以拿不到它。
  //
  //        实测过三条路：
  //
  //        A1：在**主世界** hook document.createElement，把 input 挂到 body 上
  //            → **无效**。content script 跑在扩展的 isolated world，主世界
  //            的 hook 拦不到它的 createElement（实测抓到 0 个 input）。
  //
  //        A2：在**隔离世界**里 hook HTMLInputElement.prototype.click 拿到
  //            element → Runtime.evaluate 取 objectId → CDP
  //            DOM.setFileInputFiles({files, objectId}) → **可行**。
  //            坑：DOM.requestNode 对这个元素返回 nodeId 0（falsy），
  //            必须直接用 objectId。
  //
  //        B1（**本组采用**）：page.click('#mpi-import-html-btn') 是**真实
  //            用户手势**（有 user activation），puppeteer 的 waitForFileChooser
  //            直接拿到 FileChooser，accept([path]) 内部走的就是
  //            DOM.setFileInputFiles。
  //
  //        为什么选 B1：它**一行页面代码都不用改**——A1/A2 都得往页面/隔离
  //        世界里注入 hook，那是测试自己造的机制；而 B1 走的是浏览器原生的
  //        「用户点了按钮 → 弹出文件选择器 → 选了文件」这条完整链路，
  //        连「input.click() 在 headless 下会不会真触发文件对话框」这个
  //        疑问都不用回答——puppeteer 拦的就是那个对话框。
  //
  //   ⑫-B 入口按钮的官方规格：#mpi-toggle-btn 要跟微信官方「导入文档」
  //        （#js_import_file）同一套视觉：高 36px、无边框、圆角 0、
  //        字色 rgb(53,53,53)、字号 14px、**按钮本身透明**、内边距 0；
  //        图标是 18×18 的**纯描边**图标、**底下没有灰底方块**
  //        （background: transparent）、描边跟随字色（stroke: currentColor）；
  //        展开态只有文字和图标变绿 rgb(7,193,96)，图标**仍然没有底色**。
  //
  //        2026-10-24 第三次调整：之前给图标单独垫了一块 24×24 的灰底方块，
  //        现在**整块灰底都去掉了**。理由是官方那个按钮整块灰底是因为它是
  //        **纯图标**按钮（font-size:0，文字在 tooltip 里），56px 宽里 24px
  //        是图标、四周全是灰底留白；我们带「排版注入」四个字，给图标单独垫
  //        一块灰底就变成一个突兀的小方块。
  //
  //        量的时候必须**分开量**：
  //        · 基础规格（图标底色、字色）在**收起态**量；
  //        · 展开态字色在**展开态**量。
  //        面板默认就是展开的（data-open="true"），所以初始就是展开态，
  //        要量收起态得先点一下按钮。
  console.log("--- ⑫ 导入 HTML + 入口按钮官方规格 ---");
  {
    const { page, realm } = await openCase("/case/real-toolbar");
    await sleep(2500);

    // 面板必须先是**展开**的：「导入 HTML」按钮在面板里面，面板收起来就
    // 点不到它（page.click 会直接抛「element is not visible」）。
    //
    // 面板的展开状态是**持久化**的（mp_injector_panel_open 存在
    // chrome.storage.local 里），所以不能假设它默认就开着——显式点开。
    // 这一步也让下面的「展开态 / 收起态」两组测量有个确定的前置条件。
    async function ensurePanelOpen() {
      for (let i = 0; i < 3; i++) {
        const open = await page.evaluate(() => {
          const b = document.getElementById("mpi-toggle-btn");
          return b ? b.getAttribute("aria-expanded") : null;
        });
        if (open === "true") return true;
        await page.click("#mpi-toggle-btn");
        await sleep(400);
      }
      return false;
    }
    const openedOk = await ensurePanelOpen();
    check("⑫：面板是展开的（导入按钮点得到）", openedOk);

    // ── 待导入的文件素材 ──
    //
    // 必须带 <style> 与 <svg>：只有这样才能验「走的是同一条处理管线」
    // ——<style> 被转成 inline style、<svg> 被净化，才是管线的输出。
    //
    // 图片只放**一张微信图床的图**（mmbiz.qpic.cn）：插件的分类器把它归到
    // skip（微信的图已经在图床上了，不用再传一遍），于是**不会**触发任何
    // 网络请求——放普通的远程图就得真去下载+上传，断言会变成竞态。
    // 这张图同时把「图片分类真的跑了」这条断言钉死。
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mpmm-verify13-"));
    const importPath = path.join(tmpDir, "article.html");
    const IMPORT_SOURCE = [
      "<!DOCTYPE html><html><head><meta charset=utf-8><title>导入的文章</title>",
      "<style>",
      "  .hero { color: #123456; font-weight: 700; }",
      "  .card { padding: 12px; border-radius: 8px; }",
      "</style></head><body>",
      "<section class=hero><div class=card>这是从文件导入的正文</div>",
      // 一张微信图床的图：插件的分类器把它归到 skip（不用再传一遍），
      // 于是**不会**触发任何网络请求 —— 断言不会变成竞态。
      "<img src='https://mmbiz.qpic.cn/mmbiz_png/import-test/640?wx_fmt=png' alt='示意图'>",
      "<svg viewBox='0 0 100 50' width='100' height='50'>",
      "  <circle cx='50' cy='25' r='20' fill='#07c160'></circle>",
      "  <animate attributeName='opacity' values='0;1' dur='2s'></animate>",
      "</svg></section>",
      "</body></html>"
    ].join("\n");
    fs.writeFileSync(importPath, IMPORT_SOURCE, "utf8");

    // 带 BOM 的同名内容：BOM 不剥掉的话，正文最前面会多一个 U+FEFF，
    // 在微信里显示成一行空白。
    const bomPath = path.join(tmpDir, "bom.html");
    const BOM_SOURCE = "<p>BOM-MARKER-测试</p>";
    fs.writeFileSync(bomPath,
      Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(BOM_SOURCE, "utf8")]));

    // 纯空白文件：不该把面板清空。
    const emptyPath = path.join(tmpDir, "empty.html");
    fs.writeFileSync(emptyPath, "   \n  \t ", "utf8");

    // 「真实点击 → 文件对话框 → 选文件」这条链路。
    //
    // waitForFileChooser 必须在 click **之前**挂上，否则对话框弹出的
    // 瞬间就过去了。accept() 走 puppeteer 内部的 DOM.setFileInputFiles，
    // 会触发 input 的 change 事件 —— content.js 的 onchange 就靠这个。
    async function pickFile(filePath) {
      const chooserPromise = page.waitForFileChooser({ timeout: 10000 })
        .catch(() => null);
      await page.click("#mpi-import-html-btn");
      const chooser = await chooserPromise;
      if (!chooser) return false;
      await chooser.accept([filePath]);
      // onchange 是 async：读文件 → processHtmlInput（还要等 CSS 内联化
      // 与 SVG 净化）。给足时间，让管线跑完。
      await sleep(2500);
      return true;
    }

    // ── ⑫-A-0 按钮本身 ──
    const btnDom = await page.evaluate(() => {
      const b = document.getElementById("mpi-import-html-btn");
      const row = b ? b.closest(".mpi-label-row") : null;
      const label = row ? row.querySelector("label[for='mpi-html-input']") : null;
      return {
        exists: !!b,
        inLabelRow: !!row,
        hasSvg: !!(b && b.querySelector("svg")),
        svgIsFirst: !!(b && b.firstElementChild && b.firstElementChild.tagName.toLowerCase() === "svg"),
        type: b ? b.getAttribute("type") : null,
        title: b ? b.getAttribute("title") : null,
        text: b ? (b.textContent || "").replace(/\s+/g, " ").trim() : null,
        // 按钮必须在「HTML 内容」那一行里：同一行的 label 的 for 指向 textarea
        labelFor: label ? label.getAttribute("for") : null,
        labelText: label ? (label.textContent || "").replace(/\s+/g, " ").trim() : null,
        // 按钮要真的在屏幕里（点得到），不是被挤到屏幕外。
        // getBoundingClientRect() 返回的是 DOMRect —— 它的属性在原型上，
        // JSON.stringify 出来是 {}，所以要显式摊成普通对象。
        rect: b ? (function (r) {
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom,
                   width: r.width, height: r.height };
        })(b.getBoundingClientRect()) : null,
        vw: window.innerWidth
      };
    });
    check("⑫-A：导入 HTML 按钮存在", btnDom.exists);
    check("⑫-A：按钮在「HTML 内容」标签行内", btnDom.inLabelRow);
    check("⑫-A：这一行的标签确实是「HTML 内容」",
      /HTML\s*内容/.test(btnDom.labelText || ""), String(btnDom.labelText));
    check("⑫-A：同一行的 label 指向 #mpi-html-input", btnDom.labelFor === "mpi-html-input",
      String(btnDom.labelFor));
    check("⑫-A：按钮有图标（svg）", btnDom.hasSvg);
    check("⑫-A：图标是按钮的第一个子元素（视觉上在文字前面）", btnDom.svgIsFirst);
    check("⑫-A：按钮 type=button（不会误触发表单提交）", btnDom.type === "button", String(btnDom.type));
    check("⑫-A：按钮文字是「导入 HTML」", /导入\s*HTML/.test(btnDom.text || ""), String(btnDom.text));
    check("⑫-A：按钮有 title 提示", /HTML/.test(btnDom.title || ""), String(btnDom.title));
    check("⑫-A：按钮在视口内、点得到",
      btnDom.rect && btnDom.rect.width > 0 && btnDom.rect.left >= 0 &&
      btnDom.rect.right <= btnDom.vw,
      btnDom.rect ? JSON.stringify(btnDom.rect) : null);

    // ── ⑫-A-1 选一个带 <style> 与 <svg> 的文件 ──
    const picked = await pickFile(importPath);
    check("⑫-A：点按钮后弹出了文件选择器（真实点击链路通）", picked);

    const afterImport = await realm.extEval(`(function(){
      var ta = document.getElementById('mpi-html-input');
      var st = window.__mpInjector.getState();
      var btn = document.getElementById('mpi-inject-btn');
      return {
        value: ta.value,
        firstCharCode: ta.value.charCodeAt(0),
        rawLen: st.rawHtml ? st.rawHtml.length : 0,
        processedLen: st.processedHtmlLength,
        processed: st.processedHtml || '',
        classified: st.classified,
        injectDisabled: btn.disabled,
        toastText: (document.getElementById('mpi-toast')||{}).textContent || ''
      };
    })()`);

    check("⑫-A：#mpi-html-input 的 value 等于文件原文",
      afterImport.value === IMPORT_SOURCE,
      "len=" + (afterImport.value || "").length + " 期望=" + IMPORT_SOURCE.length);
    check("⑫-A：rawHtml 已记录（管线拿到了原文）",
      afterImport.rawLen === IMPORT_SOURCE.length, String(afterImport.rawLen));
    check("⑫-A：processedHtmlLength > 0（走过了处理管线）",
      afterImport.processedLen > 0, String(afterImport.processedLen));
    check("⑫-A：处理后的 HTML 里 <style> 已被转成 inline style",
      !/<style/i.test(afterImport.processed) && /style=/.test(afterImport.processed),
      "processed=" + String(afterImport.processed).slice(0, 160));
    check("⑫-A：CSS 规则真的内联成了 style 属性（color:#123456 落到了元素上）",
      /color:\s*#123456/i.test(afterImport.processed),
      String(afterImport.processed).slice(0, 200));
    check("⑫-A：<style> 标签本身已被移除",
      !/<style/i.test(afterImport.processed));
    check("⑫-A：SVG 还在（净化不等于删除）",
      /<svg/i.test(afterImport.processed), String(afterImport.processed).slice(0, 200));
    check("⑫-A：图片分类跑过了（classified 有结果）",
      !!(afterImport.classified && Array.isArray(afterImport.classified.skip)),
      JSON.stringify(afterImport.classified));
    // 分类要**真的分出来**：夹具里的图片是 mmbiz.qpic.cn 域名，插件把它
    // 归到 skip（微信图床的图不用再传一遍）。分类器没跑的话 skip 是空的。
    check("⑫-A：图片被正确分类（mmbiz 图床图归入 skip）",
      afterImport.classified && afterImport.classified.skip.length === 1,
      JSON.stringify(afterImport.classified && afterImport.classified.skip));
    check("⑫-A：注入按钮已可用（不再是 disabled）",
      afterImport.injectDisabled === false, String(afterImport.injectDisabled));
    check("⑫-A：toast 报告了导入成功",
      /已导入/.test(afterImport.toastText), String(afterImport.toastText));

    // ── ⑫-A-2 BOM ──
    //
    // 这一条断言的是**用户能观测到的结果**：正文最前面不能有 U+FEFF。
    //
    // 但要说清楚**它到底在保护什么**：实测 Chrome 的 FileReader.readAsText
    // 在读 UTF-8 with BOM 的文件时，**自己就会**剥掉 BOM（实测：11 个字节
    // 的 BOM 文件读出来是 10 个字符，首字符是 '<' 不是 U+FEFF）。所以
    // content.js 里 readFileAsText() 那行 `charCodeAt(0) === 0xFEFF` 的
    // 判断，在真实浏览器里**根本不会触发**——把那一行删掉，这条断言照样绿。
    //
    // 也就是说：这条断言守住的是「用户看不到多余空白行」这个**结果**，
    // 而不是「那行去 BOM 代码还在」。后者是纯冗余防御（万一将来走的是
    // 别的读取路径，比如 Blob.text()，它就不剥）。
    //
    // 之所以还要留这条断言：它是**端到端的结果判据**。哪天读取路径换了
    // （比如有人改成 fetch(blobURL).text()），BOM 就会漏进来，这条会立刻响。
    const pickedBom = await pickFile(bomPath);
    check("⑫-A：带 BOM 的文件也能被选进来", pickedBom);
    const afterBom = await realm.extEval(`(function(){
      var ta = document.getElementById('mpi-html-input');
      return { value: ta.value, firstCharCode: ta.value.charCodeAt(0) };
    })()`);
    check("⑫-A：BOM 被剥掉了（首字符不是 U+FEFF）",
      afterBom.firstCharCode !== 0xFEFF, "0x" + afterBom.firstCharCode.toString(16));
    check("⑫-A：BOM 文件的内容确实读进来了",
      afterBom.value.indexOf("BOM-MARKER-测试") !== -1, String(afterBom.value));
    // 顺带钉住「value 里一个 U+FEFF 都没有」——只看首字符的话，
    // 中间混进来的 BOM 会漏过去。
    check("⑫-A：BOM 文件读进来的内容里不含任何 U+FEFF",
      afterBom.value.indexOf("﻿") === -1,
      "value=" + JSON.stringify(String(afterBom.value).slice(0, 60)));

    // ── ⑫-A-3 空白文件不覆盖已有内容 ──
    const beforeEmpty = await realm.extEval(`document.getElementById('mpi-html-input').value`);
    const pickedEmpty = await pickFile(emptyPath);
    check("⑫-A：空白文件也能被选进来（不报错）", pickedEmpty);
    const afterEmpty = await realm.extEval(`(function(){
      var ta = document.getElementById('mpi-html-input');
      var toast = document.getElementById('mpi-toast');
      return {
        value: ta.value,
        toastText: (toast||{}).textContent || '',
        toastClass: (toast||{}).className || ''
      };
    })()`);
    check("⑫-A：空白文件不覆盖已有内容",
      afterEmpty.value === beforeEmpty,
      "导入前=" + JSON.stringify(String(beforeEmpty).slice(0, 40)) +
      " 导入后=" + JSON.stringify(String(afterEmpty.value).slice(0, 40)));
    check("⑫-A：空白文件给出「文件是空的」提示",
      /文件是空的/.test(afterEmpty.toastText), String(afterEmpty.toastText));
    check("⑫-A：空白文件的 toast 是错误态",
      /\berror\b/.test(afterEmpty.toastClass), String(afterEmpty.toastClass));

    // ── ⑫-B 入口按钮的微信官方「导入文档」规格 ──
    //
    // 量 computed style（不是读样式表里的字面量）：真实浏览器会把
    // 简写（padding: 0）展开成长写、把相对值算成像素，
    // 而且只有 computed style 才算得上门控与层叠的结果。
    //
    // **这一版的规格变了**（2026-10-25 第四次调整）：不再跟官方反着来，
    // 而是**逐项照抄**官方「导入文档」（#js_import_file / .media_extra_item）：
    //
    //   · 尺寸 56×36、display:inline-block
    //   · 底色 rgba(0,0,0,0.03)（hover rgba(0,0,0,0.07)）
    //   · 无边框、圆角 0、字色 rgb(53,53,53)
    //   · font-size:0（纯图标，文字在 tooltip 里）
    //   · 图标是 **background-image**（24×24 data URI，fill 固定 #4a4a51），
    //     **不是** <svg> 元素 —— 所以颜色不跟字色走
    //   · tooltip 是 <a class="weui-desktop-tooltip">：深灰底 rgb(85,85,86)、
    //     白字、12px、24px 高、圆角 2px、在按钮下方 top:36px、hover 才出现
    //
    // 为什么改回来：上一版「按钮透明 + 18px 描边图标」的判断是错的——
    // 官方用 font-size:0 把文字藏进 tooltip，整块灰底托的是一个孤零零的
    // 图标，并不显灰；而我们文字外露，同样一块灰底就变成「灰底 + 灰字」。
    // 按官方规格复刻后两边才终于对齐（真实后台实测完全一致）。
    //
    // 量的时候必须**分开量**：
    //   · 基础规格（底色、字色）在**收起态**量；
    //   · 展开态底色在**展开态**量。
    // 面板默认就是展开的（data-open="true"），所以初始就是展开态，
    // 要量收起态得先点一下按钮。
    async function measureToolbarBtn() {
      return await page.evaluate(() => {
        const btn = document.getElementById("mpi-toggle-btn");
        const root = document.getElementById("mp-injector-root");
        if (!btn) return null;
        const cs = getComputedStyle(btn);
        const label = btn.querySelector(".mpi-toolbar-label");
        const labelCs = label ? getComputedStyle(label) : null;
        const tip = btn.querySelector(".mpi-tooltip");
        const tipCs = tip ? getComputedStyle(tip) : null;
        // --mpi-accent-weak 是 CSS 变量，得解析成真实颜色才能断言。
        // 办法：在 root 上挂一个探针元素，让它用那个变量当背景色，
        // 再读它的 computed background-color —— 这条路径会走完整的
        // 变量替换 + 颜色解析，跟浏览器实际渲染出来的是同一个值。
        let accentWeak = null;
        if (root) {
          const probe = document.createElement("span");
          probe.style.position = "absolute";
          probe.style.visibility = "hidden";
          probe.style.background = "var(--mpi-accent-weak)";
          root.appendChild(probe);
          accentWeak = getComputedStyle(probe).backgroundColor;
          root.removeChild(probe);
        }
        // 图标现在是**背景图**，没有 <svg> 元素了：
        // · backgroundImage 里应含 data:image/svg+xml
        // · backgroundSize 24px 24px、backgroundPosition 50% 50%
        // · backgroundRepeat no-repeat
        // · 背景图里的 fill 固定 #4a4a51（编码成 %234a4a51）——**不跟字色走**
        const bgImage = cs.backgroundImage || "";
        return {
          expanded: btn.getAttribute("aria-expanded"),
          open: root ? root.getAttribute("data-open") : null,
          cls: btn.className,
          display: cs.display,
          width: cs.width,
          height: cs.height,
          borderTopWidth: cs.borderTopWidth,
          borderTopStyle: cs.borderTopStyle,
          borderRadius: cs.borderRadius,
          backgroundColor: cs.backgroundColor,
          backgroundImage: bgImage,
          backgroundSize: cs.backgroundSize,
          backgroundPosition: cs.backgroundPosition,
          backgroundRepeat: cs.backgroundRepeat,
          color: cs.color,
          fontSize: cs.fontSize,
          paddingLeft: cs.paddingLeft,
          paddingRight: cs.paddingRight,
          // 图标颜色：背景图 data URI 里的 fill（%234a4a51）
          iconFillFixed: /%234a4a51/i.test(bgImage),
          iconFillCurrentColor: /currentColor/i.test(bgImage),
          // 按钮里不该再有 <svg> 元素（图标已改成背景图）
          hasSvgElement: !!btn.querySelector("svg"),
          // tooltip
          tipExists: !!tip,
          tipBackground: tipCs ? tipCs.backgroundColor : null,
          tipColor: tipCs ? tipCs.color : null,
          tipFontSize: tipCs ? tipCs.fontSize : null,
          tipHeight: tipCs ? tipCs.height : null,
          tipTop: tipCs ? tipCs.top : null,
          tipLeft: tipCs ? tipCs.left : null,
          tipMargin: tipCs ? tipCs.margin : null,
          tipTransform: tipCs ? tipCs.transform : null,
          tipBorderRadius: tipCs ? tipCs.borderRadius : null,
          tipOpacity: tipCs ? tipCs.opacity : null,
          tipVisibility: tipCs ? tipCs.visibility : null,
          tipText: tip ? (tip.textContent || "").trim() : null,
          // 朝上的箭头：::before 是 0×0 方块 + border 三角
          tipBefore: (function () {
            if (!tip) return null;
            const b = getComputedStyle(tip, "::before");
            return {
              content: b.content,
              width: b.width,
              height: b.height,
              top: b.top,
              left: b.left,
              borderTopWidth: b.borderTopWidth,
              borderBottomWidth: b.borderBottomWidth,
              borderBottomColor: b.borderBottomColor,
              borderLeftWidth: b.borderLeftWidth,
              borderRightWidth: b.borderRightWidth
            };
          })(),
          // 文字：颜色用工具条正文色
          labelColor: labelCs ? labelCs.color : null,
          accentWeak: accentWeak,
          // 注意：getBoundingClientRect() 返回的 DOMRect 过不了 CDP 边界
          // （JSON 序列化后是 {}），所以这里摊成普通数字。
          rect: (function () {
            const r = btn.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          })()
        };
      });
    }

    // 前提：按钮确实在工具条上、用的是 .mpi-toolbar-btn 这一套样式。
    const openState = await measureToolbarBtn();
    check("⑫-B：入口按钮存在", !!openState);
    check("⑫-B：入口按钮用的是 .mpi-toolbar-btn", openState.cls === "mpi-toolbar-btn",
      String(openState.cls));
    check("⑫-B：面板默认是展开的（aria-expanded=true）",
      openState.expanded === "true" && openState.open === "true",
      "expanded=" + openState.expanded + " open=" + openState.open);

    // 展开态：底色换成微信淡绿（--mpi-accent-weak），文字转微信绿。
    check("⑫-B：展开态字色是微信绿 rgb(7, 193, 96)",
      openState.color === "rgb(7, 193, 96)", String(openState.color));
    check("⑫-B：展开态底色是微信淡绿（--mpi-accent-weak）",
      openState.backgroundColor === openState.accentWeak,
      "bg=" + openState.backgroundColor + " accentWeak=" + openState.accentWeak);
    // 图标是背景图、颜色固定 #4a4a51，**不跟字色走**——
    // 展开态字色变绿时，图标仍然是那个灰度。
    check("⑫-B：图标 fill 固定 #4a4a51（不跟字色走）",
      openState.iconFillFixed === true, openState.backgroundImage.slice(0, 60));
    check("⑫-B：图标背景图里没有 currentColor（否则会跟着字色变绿）",
      openState.iconFillCurrentColor === false, String(openState.iconFillCurrentColor));
    check("⑫-B：按钮里没有 <svg> 元素了（图标已改成背景图）",
      openState.hasSvgElement === false, String(openState.hasSvgElement));
    // tooltip 默认是藏着的（官方同款：hover 才出现）
    check("⑫-B：tooltip 存在", openState.tipExists === true);
    check("⑫-B：tooltip 默认 opacity 0（hover 才出现）",
      openState.tipOpacity === "0", String(openState.tipOpacity));
    check("⑫-B：tooltip 默认 visibility hidden",
      openState.tipVisibility === "hidden", String(openState.tipVisibility));
    check("⑫-B：tooltip 文字是「排版注入」",
      openState.tipText === "排版注入", String(openState.tipText));

    // ── 收起态量基础规格 ──
    await page.click("#mpi-toggle-btn");
    await sleep(400);
    // 把鼠标移开：否则 :hover 规则（底色 rgba(0,0,0,0.07)）会盖住底色断言。
    await page.mouse.move(0, 0);
    await sleep(300);
    const collapsed = await measureToolbarBtn();
    check("⑫-B：点按钮后进入收起态（aria-expanded=false）",
      collapsed.expanded === "false" && collapsed.open === "false",
      "expanded=" + collapsed.expanded + " open=" + collapsed.open);

    // 官方规格（#js_import_file 实测值）
    check("⑫-B：宽度 56px（官方同款）", collapsed.width === "56px", String(collapsed.width));
    check("⑫-B：高度 36px（官方同款）", collapsed.height === "36px", String(collapsed.height));
    check("⑫-B：display 是 inline-block（官方同款）",
      collapsed.display === "inline-block", String(collapsed.display));
    check("⑫-B：无边框（border-top-width=0px 且 style=none）",
      collapsed.borderTopWidth === "0px" && collapsed.borderTopStyle === "none",
      "width=" + collapsed.borderTopWidth + " style=" + collapsed.borderTopStyle);
    check("⑫-B：圆角 0（官方同款）", collapsed.borderRadius === "0px", String(collapsed.borderRadius));
    // 按钮底色：官方是 rgba(0,0,0,0.03)，我们也照抄
    check("⑫-B：按钮底色是 rgba(0, 0, 0, 0.03)（官方同款）",
      collapsed.backgroundColor === "rgba(0, 0, 0, 0.03)", String(collapsed.backgroundColor));
    check("⑫-B：字色 rgb(53, 53, 53)（官方同款）",
      collapsed.color === "rgb(53, 53, 53)", String(collapsed.color));
    check("⑫-B：字号 0（纯图标，文字在 tooltip 里）",
      collapsed.fontSize === "0px", String(collapsed.fontSize));
    check("⑫-B：左内边距 0px（padding: 0）",
      collapsed.paddingLeft === "0px", String(collapsed.paddingLeft));
    check("⑫-B：右内边距 0px（padding: 0）",
      collapsed.paddingRight === "0px", String(collapsed.paddingRight));

    // ── 图标：24×24 的**背景图**（与官方同一套画法） ──
    check("⑫-B：图标走 background-image（data URI）",
      /data:image\/svg\+xml/.test(collapsed.backgroundImage),
      collapsed.backgroundImage.slice(0, 60));
    check("⑫-B：图标尺寸 24px 24px",
      collapsed.backgroundSize === "24px 24px", String(collapsed.backgroundSize));
    check("⑫-B：图标居中（background-position 50% 50%）",
      collapsed.backgroundPosition === "50% 50%", String(collapsed.backgroundPosition));
    check("⑫-B：图标不重复（background-repeat no-repeat）",
      collapsed.backgroundRepeat === "no-repeat", String(collapsed.backgroundRepeat));
    check("⑫-B：图标 fill 固定 #4a4a51（不跟字色走）",
      collapsed.iconFillFixed === true, collapsed.backgroundImage.slice(0, 60));

    // ── tooltip：官方那套（深灰底白字，在按钮下方，hover 才出现） ──
    check("⑫-B：tooltip 底色 rgb(85, 85, 86)（官方同款）",
      collapsed.tipBackground === "rgb(85, 85, 86)", String(collapsed.tipBackground));
    check("⑫-B：tooltip 字色白色",
      collapsed.tipColor === "rgb(255, 255, 255)", String(collapsed.tipColor));
    check("⑫-B：tooltip 字号 12px",
      collapsed.tipFontSize === "12px", String(collapsed.tipFontSize));
    check("⑫-B：tooltip 高 24px",
      collapsed.tipHeight === "24px", String(collapsed.tipHeight));
    check("⑫-B：tooltip 圆角 2px",
      collapsed.tipBorderRadius === "2px", String(collapsed.tipBorderRadius));
    check("⑫-B：tooltip 在按钮下方（top 36px）",
      collapsed.tipTop === "36px", String(collapsed.tipTop));
    // 官方气泡是**居中**在按钮上的：left 28px（按钮宽 56 的一半）
    // + translateX(-32px)（气泡宽 64 的一半）
    check("⑫-B：tooltip 居中在按钮上（left 28px = 按钮宽一半）",
      collapsed.tipLeft === "28px", String(collapsed.tipLeft));
    // computed style 会把 translateX(-32px) 解析成 matrix(1, 0, 0, 1, -32, 0)，
    // 所以断言要认这两种写法。
    check("⑫-B：tooltip 用 translateX(-32px) 居中",
      /translateX\(-32px\)/.test(collapsed.tipTransform || "") ||
      /matrix\(1, 0, 0, 1, -32, 0\)/.test(collapsed.tipTransform || ""),
      String(collapsed.tipTransform));
    // 官方气泡与按钮之间留 10px 间距（margin: 10px 0 0）
    check("⑫-B：tooltip 与按钮间距 10px",
      collapsed.tipMargin === "10px 0px 0px" || collapsed.tipMargin === "10px 0px 0px 0px",
      String(collapsed.tipMargin));
    // 朝上的箭头：::before 是 0×0 方块 + border 三角（border-bottom 着色）
    check("⑫-B：tooltip 有箭头（::before 有内容）",
      collapsed.tipBefore && collapsed.tipBefore.content !== "none",
      collapsed.tipBefore ? collapsed.tipBefore.content : "null");
    check("⑫-B：箭头是 0×0 的方块（用 border 画三角）",
      collapsed.tipBefore && collapsed.tipBefore.width === "0px" &&
      collapsed.tipBefore.height === "0px",
      collapsed.tipBefore ? collapsed.tipBefore.width + "x" + collapsed.tipBefore.height : "null");
    check("⑫-B：箭头在气泡上方（top -10px）",
      collapsed.tipBefore && collapsed.tipBefore.top === "-10px",
      collapsed.tipBefore ? collapsed.tipBefore.top : "null");
    check("⑫-B：箭头用 5px border 三角",
      collapsed.tipBefore && collapsed.tipBefore.borderBottomWidth === "5px" &&
      collapsed.tipBefore.borderLeftWidth === "5px" && collapsed.tipBefore.borderRightWidth === "5px",
      collapsed.tipBefore ? collapsed.tipBefore.borderBottomWidth : "null");
    check("⑫-B：箭头颜色跟气泡一致（border-bottom 着色）",
      collapsed.tipBefore && collapsed.tipBefore.borderBottomColor === "rgb(85, 85, 86)",
      collapsed.tipBefore ? collapsed.tipBefore.borderBottomColor : "null");

    // ── 文字：颜色是工具条正文色 ──
    check("⑫-B：文字（.mpi-toolbar-label）色是 rgb(53, 53, 53)",
      collapsed.labelColor === "rgb(53, 53, 53)", String(collapsed.labelColor));

    // ── hover：tooltip 出现、底色变深 ──
    {
      const box = collapsed.rect;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await sleep(400);
      const hovered = await measureToolbarBtn();
      check("⑫-B：hover 时 tooltip 出现（opacity 1）",
        hovered.tipOpacity === "1", String(hovered.tipOpacity));
      check("⑫-B：hover 时 tooltip 可见（visibility visible）",
        hovered.tipVisibility === "visible", String(hovered.tipVisibility));
      check("⑫-B：hover 时按钮底色变 rgba(0, 0, 0, 0.07)",
        hovered.backgroundColor === "rgba(0, 0, 0, 0.07)", String(hovered.backgroundColor));
      await page.mouse.move(0, 0);
      await sleep(300);
    }

    // ── 再点开，恢复展开态并复核 ──
    await page.click("#mpi-toggle-btn");
    await sleep(400);
    await page.mouse.move(0, 0);
    await sleep(300);
    const reopened = await measureToolbarBtn();
    check("⑫-B：再点一次恢复展开态（aria-expanded=true）",
      reopened.expanded === "true" && reopened.open === "true",
      "expanded=" + reopened.expanded + " open=" + reopened.open);
    check("⑫-B：恢复展开后字色回到微信绿 rgb(7, 193, 96)",
      reopened.color === "rgb(7, 193, 96)", String(reopened.color));
    check("⑫-B：恢复展开后底色回到微信淡绿",
      reopened.backgroundColor === reopened.accentWeak,
      "bg=" + reopened.backgroundColor + " accentWeak=" + reopened.accentWeak);

    // ── ⑫-B 样式注入必须在挂载之前 ──
    //
    // 真机实测的 bug（2026-10-24）：面板是 position:absolute，它的包含块是
    // #mp-injector-root（root 上有 position:relative）。之前是「先挂载、
    // 后注入样式」——挂载那一刻 root 还没有 position:relative，面板就变成
    // position:static，于是**参与正常布局**：实测 root 被面板撑到
    // 385×159px，容器高度也跟着变，插件被误判成「装不下」而回退到
    // 次选位置（data-mpi-mount 从 extra 掉成 toolbar）。
    //
    // 所以顺序必须是：样式注入 → 挂载。
    //
    // 判据分两层，缺一不可：
    //
    //   ① **包含块**（任务要求的这条）：面板的 offsetParent 是
    //      #mp-injector-root —— 面板的包含块确实是 root，说明 root 的
    //      position:relative 已生效。
    //
    //   ② **顺序**：光看 ① 抓不住这个回归。样式**最终**总会注入，两种顺序
    //      跑完之后 root 的 position:relative 都是生效的，最终状态**完全
    //      一样**。只有「注入」与「挂载」两条 DOM 变异的**先后**才能暴露
    //      「挂载那一刻定位上下文还没就位」这个 bug。
    //      所以在页面加载前就装一个 MutationObserver，给这两条变异编号，
    //      比对谁的序号更小。
    //
    // 注意：这个 observer 装在**主世界**。content script 在隔离世界里，
    // 但 DOM 是两个世界共享的，所以主世界的 observer 能看到扩展的 DOM 改动。
    {
      const orderPage = await browser.newPage();
      await orderPage.setViewport({ width: 1280, height: 900 });
      await orderPage.evaluateOnNewDocument(() => {
        // seq 只在**命中**时递增，所以两个序号可以直接比大小。
        window.__mpiOrder = { seq: 0, styleSeq: -1, rootSeq: -1 };
        const obs = new MutationObserver(muts => {
          for (const m of muts) {
            for (const n of m.addedNodes) {
              if (!n || n.nodeType !== 1) continue;
              // 面板样式：注入到 head 里、内容含 #mp-injector-root 的 <style>
              if (n.tagName === "STYLE" && n.parentNode === document.head &&
                  (n.textContent || "").indexOf("#mp-injector-root") !== -1) {
                if (window.__mpiOrder.styleSeq === -1) {
                  window.__mpiOrder.styleSeq = window.__mpiOrder.seq++;
                }
              }
              // 挂载：root 进入文档
              if (n.id === "mp-injector-root" && window.__mpiOrder.rootSeq === -1) {
                window.__mpiOrder.rootSeq = window.__mpiOrder.seq++;
              }
            }
          }
        });
        // 观察 document 整棵树：head 里的 <style> 与工具条里的 root 都能抓到。
        obs.observe(document, { childList: true, subtree: true });
      });
      await orderPage.goto("https://" + HOST + "/case/real-toolbar?for=order",
        { waitUntil: "load" });
      await sleep(2500);

      const order = await orderPage.evaluate(() => {
        const panel = document.getElementById("mp-injector-sidebar");
        const root = document.getElementById("mp-injector-root");
        const o = window.__mpiOrder || { styleSeq: -1, rootSeq: -1 };
        return {
          styleSeq: o.styleSeq,
          rootSeq: o.rootSeq,
          // 面板的包含块
          offsetParent: panel
            ? (panel.offsetParent
                ? (panel.offsetParent.id ? "#" + panel.offsetParent.id
                                        : panel.offsetParent.tagName + "." + panel.offsetParent.className)
                : null)
            : null,
          rootPosition: root ? getComputedStyle(root).position : null,
          mount: root ? root.getAttribute("data-mpi-mount") : null
        };
      });

      // ① 包含块：面板的包含块是 root。
      check("⑫-B：面板（#mp-injector-sidebar）的包含块是 #mp-injector-root",
        order.offsetParent === "#mp-injector-root", String(order.offsetParent));
      check("⑫-B：root 的 position 是 relative（面板的定位上下文）",
        order.rootPosition === "relative", String(order.rootPosition));

      // ② 顺序：样式注入必须排在挂载**之前**。
      // 这一条才是真机那个 bug 的护栏——只看 offsetParent 抓不住它。
      check("⑫-B：观测到了样式注入与 root 挂载两条 DOM 变异",
        order.styleSeq !== -1 && order.rootSeq !== -1,
        "style=" + order.styleSeq + " root=" + order.rootSeq);
      check("⑫-B：样式在挂载**之前**注入（变异序号：样式 < 挂载）",
        order.styleSeq !== -1 && order.rootSeq !== -1 && order.styleSeq < order.rootSeq,
        "style=" + order.styleSeq + " root=" + order.rootSeq);
      // 顺序对了的直接后果：挂载那一刻 root 已经是 position:relative，
      // 面板不参与正常布局，容器高度不会被面板撑大 → 不触发「装不下」
      // 的回退，挂在首选位置。
      check("⑫-B：没有因布局撑大而回退到次选位置（data-mpi-mount=extra）",
        order.mount === "extra", String(order.mount));

      await orderPage.close();
    }

    // 收尾：把临时文件清掉，别在 /tmp 里留垃圾。
    try {
      fs.unlinkSync(importPath);
      fs.unlinkSync(bomPath);
      fs.unlinkSync(emptyPath);
      fs.rmdirSync(tmpDir);
    } catch (e) { /* 清理失败不影响断言结论 */ }

    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑬ 面板配色 = weui / 微信编辑器视觉语言（白底 + 微信绿 + 分隔线）
  // ══════════════════════════════════════════════════════
  //
  // 面板与扩展弹窗重绘为 weui@2.6.26（MIT，https://github.com/weui/weui）
  // 的设计令牌**最小子集**（不含完整 CSS 包，无运行时 CDN 依赖）：
  //   --mpi-bg #FFFFFF（卡片底）/ --mpi-page #EDEDED（页面底）
  //   --mpi-surface #F7F7F7（输入底）/ --mpi-line rgba(0,0,0,.1)（分隔线）
  //   --mpi-ink rgba(0,0,0,.9) / --mpi-ink-2 rgba(0,0,0,.55) /
  //   --mpi-ink-3 rgba(0,0,0,.3)
  //   --mpi-accent #07C160（品牌绿，唯一强调色）/ --mpi-danger #FA5151 /
  //   --mpi-warn #FA9D3B / --mpi-link #576B95
  //   圆角 8px（小元件 4px）、正文字号 14px
  // 跨两处的字值一致性由 tests/t_weui_tokens.js 守（parity）。
  //
  // 范围：**只有展开的面板**换主题。工具条入口按钮仍保持微信官方规格
  // （混进微信工具条是它的职责）——那套规格由 ⑫-B 组断言，本组不涉及。
  //
  // 这一组量的都是 computed style：只有它才算得上门控、层叠和变量替换的
  // 最终结果（读样式表里的字面量会漏掉 @media / 变量 / 继承）。
  console.log("--- ⑬ 面板配色 = weui 视觉语言 ---");
  {
    const { page } = await openCase("/case/real-toolbar");
    await sleep(2500);

    // 主按钮 .mpi-btn-primary 一开始是 **disabled** 的（还没内容），
    // 而它的 disabled 态底色是 --mpi-accent-dim——量「绿实心」得
    // 先把它点亮。往 textarea 里塞一段最小 HTML 即可（content.js 的
    // input 监听有 300ms 防抖，之后会跑一遍管线把按钮 enable）。
    await page.evaluate(() => {
      const ta = document.getElementById("mpi-html-input");
      if (ta) {
        ta.value = "<p>配色</p>";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await sleep(1200);
    const primaryEnabled = await page.evaluate(() => {
      const b = document.getElementById("mpi-inject-btn");
      return b ? !b.disabled : null;
    });
    check("⑬：主按钮已点亮（disabled 态是 accent-dim，量不到实心品牌绿）",
      primaryEnabled === true, String(primaryEnabled));

    const theme = await page.evaluate(() => {
      const root = document.getElementById("mp-injector-root");
      if (!root) return null;
      const panel = document.querySelector(".mpi-panel");
      const header = document.querySelector(".mpi-header");
      const title = document.querySelector(".mpi-title");
      const actionBtn = document.querySelector(".mpi-header-actions button");
      const input = document.querySelector("input.mpi-input");
      const textarea = document.querySelector(".mpi-panel textarea");
      const primaryBtn = document.querySelector(".mpi-btn-primary");
      if (!panel || !header) return null;

      const panelCs = getComputedStyle(panel);
      const headerCs = getComputedStyle(header);
      const actionCs = actionBtn ? getComputedStyle(actionBtn) : null;
      const inputCs = input ? getComputedStyle(input) : null;
      const textareaCs = textarea ? getComputedStyle(textarea) : null;
      const primaryCs = primaryBtn ? getComputedStyle(primaryBtn) : null;
      const titleCs = title ? getComputedStyle(title) : null;

      // CSS 变量要**解析成真实值**才能断言。getPropertyValue 拿到的
      // 是声明的字面量（" #FFFFFF"），所以这里用探针元素走一遍解析。
      function resolveVar(name, prop) {
        const probe = document.createElement("div");
        probe.style.position = "absolute";
        probe.style.visibility = "hidden";
        probe.style.display = "block";
        // border-style:none 时 border-width 的**计算值**是 0——量长度类令牌
        // （--mpi-radius）必须先给探针一个实线边框，否则量出来永远是 0px。
        probe.style.borderStyle = "solid";
        probe.style[prop] = "var(" + name + ")";
        root.appendChild(probe);
        const v = getComputedStyle(probe)[prop];
        root.removeChild(probe);
        return v;
      }

      return {
        hasPanel: !!panel,
        // ── 面板本体：白底 + 分隔线边框 + 8px 圆角 ──
        panelBg: panelCs.backgroundColor,
        panelBgImage: panelCs.backgroundImage,
        panelBorderTopWidth: panelCs.borderTopWidth,
        panelBorderTopStyle: panelCs.borderTopStyle,
        panelBorderTopColor: panelCs.borderTopColor,
        panelBorderRadius: panelCs.borderRadius,
        panelBoxShadow: panelCs.boxShadow,
        panelFontSize: panelCs.fontSize,
        panelFontFamily: panelCs.fontFamily,
        // ── header：白底透出来 + 分隔线，不是彩色条 ──
        headerBg: headerCs.backgroundColor,
        headerBgImage: headerCs.backgroundImage,
        headerColor: headerCs.color,
        headerBorderBottomWidth: headerCs.borderBottomWidth,
        headerBorderBottomStyle: headerCs.borderBottomStyle,
        headerBorderBottomColor: headerCs.borderBottomColor,
        // ── 标题：无衬线、16px ──
        titleFontFamily: titleCs ? titleCs.fontFamily : null,
        titleFontSize: titleCs ? titleCs.fontSize : null,
        titleColor: titleCs ? titleCs.color : null,
        // ── header 动作按钮 ──
        actionColor: actionCs ? actionCs.color : null,
        // ── 输入控件 ──
        inputBorderRadius: inputCs ? inputCs.borderRadius : null,
        inputFontSize: inputCs ? inputCs.fontSize : null,
        inputHeight: inputCs ? inputCs.height : null,
        inputPaddingLeft: inputCs ? inputCs.paddingLeft : null,
        inputPaddingRight: inputCs ? inputCs.paddingRight : null,
        inputBg: inputCs ? inputCs.backgroundColor : null,
        inputBorderTopColor: inputCs ? inputCs.borderTopColor : null,
        textareaBorderRadius: textareaCs ? textareaCs.borderRadius : null,
        textareaPadding: textareaCs ? textareaCs.padding : null,
        textareaBg: textareaCs ? textareaCs.backgroundColor : null,
        textareaFontFamily: textareaCs ? textareaCs.fontFamily : null,
        // ── 主按钮：唯一强调色 = 品牌绿 + 白字 ──
        primaryBg: primaryCs ? primaryCs.backgroundColor : null,
        primaryColor: primaryCs ? primaryCs.color : null,
        primaryBoxShadow: primaryCs ? primaryCs.boxShadow : null,
        // ── 设计 token（weui 2.6.26 字值）──
        varBg: resolveVar("--mpi-bg", "backgroundColor"),
        varPage: resolveVar("--mpi-page", "backgroundColor"),
        varSurface: resolveVar("--mpi-surface", "backgroundColor"),
        varLine: resolveVar("--mpi-line", "borderTopColor"),
        varLineStrong: resolveVar("--mpi-line-strong", "borderTopColor"),
        varInk: resolveVar("--mpi-ink", "color"),
        varInk2: resolveVar("--mpi-ink-2", "color"),
        varInk3: resolveVar("--mpi-ink-3", "color"),
        varAccent: resolveVar("--mpi-accent", "backgroundColor"),
        varAccentSoft: resolveVar("--mpi-accent-soft", "backgroundColor"),
        varAccentDim: resolveVar("--mpi-accent-dim", "backgroundColor"),
        varOnAccent: resolveVar("--mpi-on-accent", "color"),
        varDanger: resolveVar("--mpi-danger", "color"),
        varWarn: resolveVar("--mpi-warn", "color"),
        varLink: resolveVar("--mpi-link", "color"),
        varRadius: resolveVar("--mpi-radius", "borderTopWidth")
      };
    });

    check("⑬：面板已渲染", !!theme);
    check("⑬：面板里能找到 .mpi-header", theme && theme.hasPanel);

    // ── 面板本体 ──
    check("⑬：面板底色是白 #FFFFFF → rgb(255, 255, 255)",
      theme && theme.panelBg === "rgb(255, 255, 255)", String(theme && theme.panelBg));
    check("⑬：面板没有左上 sheen 渐变（weui 是纯白底）",
      theme && (!theme.panelBgImage || theme.panelBgImage === "none"),
      String(theme && theme.panelBgImage));
    check("⑬：面板边框是 1px 分隔线（rgba(0, 0, 0, 0.1)）",
      theme && theme.panelBorderTopWidth === "1px" &&
      theme.panelBorderTopStyle === "solid" &&
      theme.panelBorderTopColor === "rgba(0, 0, 0, 0.1)",
      "width=" + (theme && theme.panelBorderTopWidth) +
      " style=" + (theme && theme.panelBorderTopStyle) +
      " color=" + (theme && theme.panelBorderTopColor));
    check("⑬：面板圆角 8px（weui 卡片）",
      theme && theme.panelBorderRadius === "8px", String(theme && theme.panelBorderRadius));
    check("⑬：面板有投影（浮在页面上，不是贴片）",
      theme && theme.panelBoxShadow !== "none" &&
      /rgba\(0,\s*0,\s*0/.test(theme.panelBoxShadow),
      String(theme && theme.panelBoxShadow));
    check("⑬：面板基准字号 14px（weui 正文）",
      theme && theme.panelFontSize === "14px", String(theme && theme.panelFontSize));
    check("⑬：面板用无衬线系统字体栈（不再是衬线标题字体）",
      theme && !/Songti/i.test(theme.panelFontFamily || "") &&
      /sans-serif/i.test(theme.panelFontFamily || ""),
      String(theme && theme.panelFontFamily));

    // ── 设计 token：逐字值对照 weui 2.6.26 ──
    check("⑬：--mpi-bg 解析出来是 rgb(255, 255, 255)（#FFFFFF）",
      theme && theme.varBg === "rgb(255, 255, 255)", String(theme && theme.varBg));
    check("⑬：--mpi-page 解析出来是 rgb(237, 237, 237)（#EDEDED）",
      theme && theme.varPage === "rgb(237, 237, 237)", String(theme && theme.varPage));
    check("⑬：--mpi-surface 解析出来是 rgb(247, 247, 247)（#F7F7F7 输入底）",
      theme && theme.varSurface === "rgb(247, 247, 247)", String(theme && theme.varSurface));
    check("⑬：--mpi-line 解析出来是 rgba(0, 0, 0, 0.1)（weui SEPARATOR-0）",
      theme && theme.varLine === "rgba(0, 0, 0, 0.1)",
      String(theme && theme.varLine));
    check("⑬：--mpi-line-strong 解析出来是 rgba(0, 0, 0, 0.15)",
      theme && theme.varLineStrong === "rgba(0, 0, 0, 0.15)",
      String(theme && theme.varLineStrong));
    check("⑬：--mpi-ink 解析出来是 rgba(0, 0, 0, 0.9)（weui FG-0）",
      theme && theme.varInk === "rgba(0, 0, 0, 0.9)", String(theme && theme.varInk));
    check("⑬：--mpi-ink-2 解析出来是 rgba(0, 0, 0, 0.55)（weui FG-1）",
      theme && theme.varInk2 === "rgba(0, 0, 0, 0.55)", String(theme && theme.varInk2));
    check("⑬：--mpi-ink-3 解析出来是 rgba(0, 0, 0, 0.3)（weui FG-2）",
      theme && theme.varInk3 === "rgba(0, 0, 0, 0.3)", String(theme && theme.varInk3));
    check("⑬：--mpi-accent 解析出来是品牌绿 rgb(7, 193, 96)（#07C160，唯一强调色）",
      theme && theme.varAccent === "rgb(7, 193, 96)", String(theme && theme.varAccent));
    check("⑬：--mpi-accent-soft 解析出来是 rgb(56, 205, 127)（weui BRAND-120）",
      theme && theme.varAccentSoft === "rgb(56, 205, 127)", String(theme && theme.varAccentSoft));
    check("⑬：--mpi-accent-dim 解析出来是 rgba(7, 193, 96, 0.1)",
      theme && theme.varAccentDim === "rgba(7, 193, 96, 0.1)",
      String(theme && theme.varAccentDim));
    check("⑬：--mpi-on-accent 解析出来是 rgb(255, 255, 255)（绿底上的白字）",
      theme && theme.varOnAccent === "rgb(255, 255, 255)", String(theme && theme.varOnAccent));
    check("⑬：--mpi-danger 解析出来是 rgb(250, 81, 81)（weui RED）",
      theme && theme.varDanger === "rgb(250, 81, 81)", String(theme && theme.varDanger));
    check("⑬：--mpi-warn 解析出来是 rgb(250, 157, 59)（weui ORANGE）",
      theme && theme.varWarn === "rgb(250, 157, 59)", String(theme && theme.varWarn));
    check("⑬：--mpi-link 解析出来是 rgb(87, 107, 149)（weui LINK）",
      theme && theme.varLink === "rgb(87, 107, 149)", String(theme && theme.varLink));
    check("⑬：--mpi-radius 解析出来是 8px（weui 控件圆角）",
      theme && theme.varRadius === "8px", String(theme && theme.varRadius));

    // ── header：白底 + 分隔线 ──
    check("⑬：header 没有彩色渐变（背景渐变只能是 none）",
      theme && (!theme.headerBgImage || theme.headerBgImage === "none"),
      String(theme && theme.headerBgImage));
    check("⑬：header 字色是 --mpi-ink（rgba(0, 0, 0, 0.9)）",
      theme && theme.headerColor === "rgba(0, 0, 0, 0.9)",
      String(theme && theme.headerColor));
    check("⑬：header 底部是 1px 分隔线（rgba(0, 0, 0, 0.1)）",
      theme && theme.headerBorderBottomWidth === "1px" &&
      theme.headerBorderBottomStyle === "solid" &&
      theme.headerBorderBottomColor === "rgba(0, 0, 0, 0.1)",
      "width=" + (theme && theme.headerBorderBottomWidth) +
      " style=" + (theme && theme.headerBorderBottomStyle) +
      " color=" + (theme && theme.headerBorderBottomColor));
    check("⑬：标题用无衬线系统字体栈（不再是宋体标题）",
      theme && !/Songti/i.test(theme.titleFontFamily || "") &&
      /sans-serif/i.test(theme.titleFontFamily || ""),
      String(theme && theme.titleFontFamily));
    check("⑬：标题字号 16px",
      theme && theme.titleFontSize === "16px", String(theme && theme.titleFontSize));
    check("⑬：标题字色是 --mpi-ink（rgba(0, 0, 0, 0.9)）",
      theme && theme.titleColor === "rgba(0, 0, 0, 0.9)",
      String(theme && theme.titleColor));

    // ── header 动作按钮 ──
    check("⑬：.mpi-header-actions button 字色是 --mpi-ink-2（rgba(0, 0, 0, 0.55)）",
      theme && theme.actionColor === "rgba(0, 0, 0, 0.55)",
      String(theme && theme.actionColor));

    // ── 输入控件：8px 圆角 + 浅灰底 #F7F7F7 ──
    check("⑬：input.mpi-input 圆角是 8px",
      theme && theme.inputBorderRadius === "8px",
      String(theme && theme.inputBorderRadius));
    check("⑬：input.mpi-input 字号 14px",
      theme && theme.inputFontSize === "14px",
      String(theme && theme.inputFontSize));
    check("⑬：input.mpi-input 高 34px、内边距 0 12px",
      theme && theme.inputHeight === "34px" &&
      theme.inputPaddingLeft === "12px" && theme.inputPaddingRight === "12px",
      "h=" + (theme && theme.inputHeight) +
      " pl=" + (theme && theme.inputPaddingLeft) +
      " pr=" + (theme && theme.inputPaddingRight));
    check("⑬：input.mpi-input 底色是浅灰 #F7F7F7 → rgb(247, 247, 247)",
      theme && theme.inputBg === "rgb(247, 247, 247)", String(theme && theme.inputBg));
    check("⑬：input.mpi-input 边框是 1px 分隔线",
      theme && theme.inputBorderTopColor === "rgba(0, 0, 0, 0.1)",
      String(theme && theme.inputBorderTopColor));
    check("⑬：textarea 圆角是 8px、内边距 8px",
      theme && theme.textareaBorderRadius === "8px" &&
      theme.textareaPadding === "8px",
      "radius=" + (theme && theme.textareaBorderRadius) +
      " padding=" + (theme && theme.textareaPadding));
    check("⑬：textarea 底色是浅灰 #F7F7F7 → rgb(247, 247, 247)",
      theme && theme.textareaBg === "rgb(247, 247, 247)", String(theme && theme.textareaBg));
    check("⑬：textarea 仍用等宽字体（那是**代码**输入框，不是元信息）",
      theme && /mono/i.test(theme.textareaFontFamily || ""),
      String(theme && theme.textareaFontFamily));

    // ── 主按钮：唯一强调色 = 品牌绿 ──
    check("⑬：.mpi-btn-primary 是品牌绿实心（rgb(7, 193, 96)）",
      theme && theme.primaryBg === "rgb(7, 193, 96)",
      String(theme && theme.primaryBg));
    check("⑬：.mpi-btn-primary 字色是白（rgb(255, 255, 255)）",
      theme && theme.primaryColor === "rgb(255, 255, 255)",
      String(theme && theme.primaryColor));
    check("⑬：.mpi-btn-primary 没有投影（box-shadow: none）",
      theme && theme.primaryBoxShadow === "none",
      String(theme && theme.primaryBoxShadow));

    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑭ 扩展弹窗 = 同一套 weui 令牌（360px 浅色卡片）
  // ══════════════════════════════════════════════════════
  //
  // 弹窗是另一处内联样式的实现（plugin/popup/popup.html），所以它的
  // 配色得**单独量一遍**——两处的字值一致性由 tests/t_weui_tokens.js 守
  // （parity），这里守的是「弹窗真的把这些令牌用上了」。
  console.log("--- ⑭ 扩展弹窗 = weui 视觉语言 ---");
  {
    const extId = (swTarget.url().match(/^chrome-extension:\/\/([a-p]+)\//) || [])[1];
    check("⑭：拿得到扩展 id（用来直接打开 popup 页面）", !!extId, String(extId));
    const page = await browser.newPage();
    page.on("pageerror", e => errs.push("popup: " + e.message));
    await page.setViewport({ width: 360, height: 640 });
    await page.goto("chrome-extension://" + extId + "/popup/popup.html",
      { waitUntil: "load" });
    await sleep(600);

    // 主按钮默认是 **disabled** 的（还没内容），而它的 disabled 态底色是
    // --mpi-accent-dim——量「绿实心」得先把它点亮（弹窗里 input 一下就解禁）。
    await page.evaluate(() => {
      const ta = document.getElementById("quickHtml");
      if (ta) {
        ta.value = "<p>weui</p>";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await sleep(200);
    const popBtnEnabled = await page.evaluate(() => {
      const b = document.getElementById("quickInjectBtn");
      return b ? !b.disabled : null;
    });
    check("⑭：主按钮已点亮（disabled 态是 accent-dim，量不到实心品牌绿）",
      popBtnEnabled === true, String(popBtnEnabled));

    const pop = await page.evaluate(() => {
      const q = s => document.querySelector(s);
      const cs = el => el ? getComputedStyle(el) : null;
      const body = cs(document.body);
      const h1 = cs(q(".header h1"));
      const primary = cs(q("#quickInjectBtn"));
      const title = cs(q("#quickTitle"));
      const area = cs(q("#quickHtml"));
      const drop = cs(q("#mpi-drop-zone"));
      const row = cs(q(".row"));
      const header = cs(q(".header"));
      const foot = cs(q(".footer"));
      function resolveVar(name, prop) {
        const probe = document.createElement("span");
        probe.style.position = "absolute";
        probe.style.visibility = "hidden";
        probe.style[prop] = "var(" + name + ")";
        document.body.appendChild(probe);
        const v = getComputedStyle(probe)[prop];
        probe.remove();
        return v;
      }
      return {
        bodyBg: body ? body.backgroundColor : null,
        bodyFontSize: body ? body.fontSize : null,
        bodyWidth: body ? body.width : null,
        bodyFontFamily: body ? body.fontFamily : null,
        headerBg: header ? header.backgroundColor : null,
        headerBorderBottom: header ? header.borderBottomColor : null,
        h1FontSize: h1 ? h1.fontSize : null,
        primaryBg: primary ? primary.backgroundColor : null,
        primaryColor: primary ? primary.color : null,
        primaryRadius: primary ? primary.borderRadius : null,
        titleBg: title ? title.backgroundColor : null,
        titleRadius: title ? title.borderRadius : null,
        titleBorder: title ? title.borderTopColor : null,
        titleFontSize: title ? title.fontSize : null,
        areaBg: area ? area.backgroundColor : null,
        areaRadius: area ? area.borderRadius : null,
        dropBg: drop ? drop.backgroundColor : null,
        dropRadius: drop ? drop.borderRadius : null,
        dropBorder: drop ? drop.borderTopColor : null,
        rowBorder: row ? row.borderBottomColor : null,
        footFontSize: foot ? foot.fontSize : null,
        footFontFamily: foot ? foot.fontFamily : null,
        varAccent: resolveVar("--mpi-accent", "backgroundColor"),
        varLine: resolveVar("--mpi-line", "borderTopColor"),
        varSurface: resolveVar("--mpi-surface", "backgroundColor"),
        varInk: resolveVar("--mpi-ink", "color"),
        // ── 横向滚动条 / 图标单色 ──
        docClientWidth: document.documentElement.clientWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        bodyRectWidth: document.body.getBoundingClientRect().width,
        btnHasSvg: !!document.querySelector("#quickInjectBtn svg"),
        btnSvgStroke: (() => {
          const s = document.querySelector("#quickInjectBtn svg");
          return s ? getComputedStyle(s).stroke : null;
        })(),
        btnHasEmoji: /[✉✅️]/.test(
          (document.getElementById("quickInjectBtn") || {}).textContent || "")
      };
    });

    check("⑭：弹窗底色是 weui 页面灰 #EDEDED → rgb(237, 237, 237)",
      pop && pop.bodyBg === "rgb(237, 237, 237)", String(pop && pop.bodyBg));
    check("⑭：弹窗宽度 360px",
      pop && pop.bodyWidth === "360px", String(pop && pop.bodyWidth));
    check("⑭：弹窗基准字号 14px",
      pop && pop.bodyFontSize === "14px", String(pop && pop.bodyFontSize));
    check("⑭：弹窗用无衬线系统字体栈",
      pop && /sans-serif/i.test(pop.bodyFontFamily || "") &&
      !/Songti/i.test(pop.bodyFontFamily || ""),
      String(pop && pop.bodyFontFamily));
    check("⑭：标题栏白底 + 1px 分隔线",
      pop && pop.headerBg === "rgb(255, 255, 255)" &&
      pop.headerBorderBottom === "rgba(0, 0, 0, 0.1)",
      "bg=" + (pop && pop.headerBg) + " border=" + (pop && pop.headerBorderBottom));
    check("⑭：标题字号 17px（weui 大标题）",
      pop && pop.h1FontSize === "17px", String(pop && pop.h1FontSize));
    check("⑭：主按钮是品牌绿实心 rgb(7, 193, 96) + 白字",
      pop && pop.primaryBg === "rgb(7, 193, 96)" &&
      pop.primaryColor === "rgb(255, 255, 255)",
      "bg=" + (pop && pop.primaryBg) + " color=" + (pop && pop.primaryColor));
    check("⑭：主按钮圆角 8px",
      pop && pop.primaryRadius === "8px", String(pop && pop.primaryRadius));
    check("⑭：标题输入框浅灰底 #F7F7F7 + 8px 圆角 + 14px 字号",
      pop && pop.titleBg === "rgb(247, 247, 247)" &&
      pop.titleRadius === "8px" && pop.titleFontSize === "14px",
      "bg=" + (pop && pop.titleBg) + " r=" + (pop && pop.titleRadius) +
      " fs=" + (pop && pop.titleFontSize));
    check("⑭：输入框边框是 1px 分隔线",
      pop && pop.titleBorder === "rgba(0, 0, 0, 0.1)", String(pop && pop.titleBorder));
    check("⑭：代码输入框浅灰底 + 8px 圆角",
      pop && pop.areaBg === "rgb(247, 247, 247)" && pop.areaRadius === "8px",
      "bg=" + (pop && pop.areaBg) + " r=" + (pop && pop.areaRadius));
    check("⑭：拖放区浅灰底 + 8px 圆角 + 分隔线色虚线框",
      pop && pop.dropBg === "rgb(247, 247, 247)" &&
      pop.dropRadius === "8px" && pop.dropBorder === "rgba(0, 0, 0, 0.15)",
      "bg=" + (pop && pop.dropBg) + " r=" + (pop && pop.dropRadius) +
      " border=" + (pop && pop.dropBorder));
    check("⑭：cell 行之间是 1px 分隔线",
      pop && pop.rowBorder === "rgba(0, 0, 0, 0.1)", String(pop && pop.rowBorder));
    check("⑭：页脚是 12px 无衬线（不再是等宽元信息）",
      pop && pop.footFontSize === "12px" && !/mono/i.test(pop.footFontFamily || ""),
      "fs=" + (pop && pop.footFontSize) + " ff=" + (pop && pop.footFontFamily));
    check("⑭：弹窗 --mpi-accent 解析出来是品牌绿 rgb(7, 193, 96)",
      pop && pop.varAccent === "rgb(7, 193, 96)", String(pop && pop.varAccent));
    check("⑭：弹窗 --mpi-line 解析出来是 rgba(0, 0, 0, 0.1)",
      pop && pop.varLine === "rgba(0, 0, 0, 0.1)", String(pop && pop.varLine));
    check("⑭：弹窗 --mpi-surface 解析出来是 rgb(247, 247, 247)",
      pop && pop.varSurface === "rgb(247, 247, 247)", String(pop && pop.varSurface));
    check("⑭：弹窗 --mpi-ink 解析出来是 rgba(0, 0, 0, 0.9)",
      pop && pop.varInk === "rgba(0, 0, 0, 0.9)", String(pop && pop.varInk));

    // ── 不出横向滚动条 ──
    //
    // 真实扩展弹窗窗口 = **内容宽 360px**，而 Windows 上**纵向滚动条还要
    // 再占掉 ~15px**（真机截图里就是「右边一条纵滚 + 底下多出一条横滚」）。
    // 之前 body 写死 width:360px，内容区只剩 345px 时就溢出 15px。
    // 现在 body 有 max-width:100%，跟着**可用**宽度收敛。
    check("⑭：弹窗没有横向滚动条（scrollWidth <= clientWidth）",
      pop && pop.docScrollWidth <= pop.docClientWidth,
      "scrollW=" + (pop && pop.docScrollWidth) +
      " clientW=" + (pop && pop.docClientWidth));
    check("⑭：主按钮图标是内联 SVG，不是彩色 emoji",
      pop && pop.btnHasSvg && !pop.btnHasEmoji,
      "svg=" + (pop && pop.btnHasSvg) + " emoji=" + (pop && pop.btnHasEmoji));
    check("⑭：主按钮图标颜色 = 文字颜色（白）",
      pop && pop.btnSvgStroke === "rgb(255, 255, 255)",
      String(pop && pop.btnSvgStroke));

    // 把视口压到 345px = 360 窗口 − 纵向滚动条，复现真机那个可用宽度。
    await page.setViewport({ width: 345, height: 640 });
    await sleep(300);
    const narrow = await page.evaluate(() => {
      const de = document.documentElement;
      return {
        clientWidth: de.clientWidth,
        scrollWidth: de.scrollWidth,
        bodyWidth: document.body.getBoundingClientRect().width,
        hOverflow: de.scrollWidth > de.clientWidth
      };
    });
    check("⑭：可用宽 345px（360 窗口 − 纵向滚动条）时仍无横向滚动条",
      narrow && !narrow.hOverflow && narrow.scrollWidth <= narrow.clientWidth,
      JSON.stringify(narrow));
    check("⑭：可用宽收窄后 body 跟着收敛（不是溢出，也不硬裁高度）",
      narrow && narrow.bodyWidth <= narrow.clientWidth + 0.5,
      JSON.stringify(narrow));

    await page.close();
  }

  check("无页面报错", errs.length === 0, errs.join(" | "));

  await browser.close();
  srv.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });
