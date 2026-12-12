// verify23 — 小红书 / X 两个平台内容脚本的真浏览器验收。
//
// 被测链路（不碰真实平台、不登录、不发布）：
//   本地 HTTPS 假服务器（host-resolver 把 creator.xiaohongshu.com 与 x.com
//   都指到 127.0.0.1）
//     → 假发布页（标题框 / contenteditable 正文 / 文件输入 / 话题联想下拉 /
//       **带点击计数器的发布按钮**；X 那一侧的正文由**假页照 Web Intent 预填**）
//     → 扩展的 content/content-xhs.js / content-x.js 挂面板、消费产物槽
//     → 填入 → 回读校验 → 面板显示「已填好，待发布」
//
// 为什么必须真浏览器（jsdom 单测验不了的部分）：
//   · content_scripts 的 matches / run_at 只有浏览器认；
//   · **X 的正文由官方 Web Intent 预填，插件一次都不写**（2026-11-15 真机返工：
//     程序化写入 DraftJS 的每条路都能写进 DOM，而 X 点发布时用的是另一份内部状态，
//     见 docs/X_DOM_ANALYSIS.md §四「2026-11-15 更正」）。「X 自己的代码照 URL 把
//     文字填进发布框」这件事只有真浏览器能演，所以 X 的假页必须照 intent 的行为做，
//     否则本 suite 测的不是真机发生的事（空白 contenteditable 会让只回读的新代码
//     条条报「没有预填成功」）；
//   · 「发布按钮计数器 = 0」是本 suite 的红线断言：只填不发。
//
// 未登录场景：假页面显示登录遮罩 → 面板给登录提示，且一个字都不填。
//
// 注意：产物槽是**以 content script 的身份**写的（隔离世界里的
// chrome.storage.local）——走的正是「storage.onChanged → 归属校验 → 队列 →
// 填入」这条真实路径，不是直接调内部函数。
const puppeteer = require('puppeteer');
const path = require('path');
const https = require('https');
const fs = require('fs');

const EXT = path.join(__dirname, '..', '..', 'plugin');
const CERT_DIR = path.join(__dirname, 'certs');
const XHS_HOST = 'creator.xiaohongshu.com';
const X_HOST = 'x.com';

// ── X 的 Web Intent URL ──────────────────────────────────
//
// URL 由**适配层的真函数**拼（service worker 开页时调的就是它，见
// plugin/background/platform-adapters.js 的 routeForPlatform → xIntentUrl），
// 不在这里复制第二份拼法：2026-11-15 返工后插件对 X 的正文**一次都不写**，只回读
// 校验，所以 URL 拼错 = 假页预填错 = 整个 X 侧 suite 空转。
const PA = require(path.join(EXT, 'background', 'platform-adapters.js'));
function xIntentUrl(text, tags) {
  return PA.routeForPlatform('x', { text: text, tags: tags || [], autoInject: true }).url;
}
// 回读文本里的换行条数。「X 把换行压掉了」这件事在 sameText（把 \n 折成空格）里
// 是隐形的，只有**数字**出来才守得住——所以用例里凡是要证明「换行还在」的地方，
// 都比条数，不只查某一行在不在（查子串的话，把 \n 全渲染成空格也照样命中）。
// 也让假页 composer 必须是 pre-wrap，否则 innerText 根本不报换行（见 X_PUBLISH_HTML）。
function newlineCount(t) {
  return (String(t == null ? '' : t).match(/\n/g) || []).length;
}

// ── 假页面 ────────────────────────────────────────────────
//
// 形状照「真机该有的样子」写（真机调研见 docs/XHS_DOM_ANALYSIS.md 与
// docs/X_DOM_ANALYSIS.md）：
//   · 小红书的「上传图文」tab 是**渐进披露**（2026-11-15 真机实测）：没传图时
//     页面上**只有上传区**，标题框/正文区/话题下拉/发布键根本不在 DOM 里；只有
//     file input 的 change 触发后才把它们渲染出来。所以 XHS 假页一开始也只放上传区，
//     表单字段由 pageScript 在 change 时动态创建——**这正是上一个版本漏掉的回归**：
//     旧假页一上来就把标题/正文/文件输入全摆出来，所以错误的填入顺序也能蒙混过关。
//   · X 的 composer（DraftJS）与媒体上传是**同时在场**的，不渐进披露，保持原样。
//
// 页面自带脚本做四件事（用**事件委托**挂在 document 上，元素后创建也能收到）：
//   ① 发布按钮每次被点就把 window.__publishClicks 加一（红线计数器）；
//   ② 正文以 '#token'（**无尾空格**，话题 suggestion 是 allowSpaces:false）结尾时
//      弹出话题联想下拉，点其中一项就把末尾的 '#token' 换成**真机同形状的原子节点**
//      `<a class="tiptap-topic" data-topic='{"id":…,"name":…,"link":…,"value":…}'>`
//      `#token<span class="content-hide">[话题]#</span></a>`——content-xhs.js 只认
//      `a.tiptap-topic[data-topic]`（2026-11-22 复核），旧假页的 `span.topic-chip`
//      会让实现报「话题未落成」，那是**夹具与真机不同形状**，不是实现问题；
//   ③ 文件输入 change 之后：渐进模式先渲染标题/正文表单，再按文件数往预览区塞 <img>；
//   ④ **X 的 Web Intent 预填**：URL 带 ?text= 就把正文填进 composer，?hashtags=
//      展开成正文末尾的 `#话题 ` 并补一个尾空格（真机实测的形状）。
//
// 2026-11-15 又加了三个开关，用来复刻**真机页面状态 B**（发布页已经传过图）：
//   preloaded   —— 渐进披露已经走过：表单在 DOM 里、预览区预先有 1 张缩略图；
//   deadChange  —— file input 的 change **不往预览区加图**（真机上隐藏 input 正是如此：
//                  setInputFiles 返回 true、files 0→1，缩略图与「N/18」计数都不动）；
//   hiddenInput —— 文件输入被平台改成隐藏节点（hidden=true、类名为空），
//                  于是 FILE_LAYERS 三层全被 visibleOnly 滤空（pickLayered 返回 null）。
// 前两个守「假成功」（修 A：必须比增量），第三个守「已有图的诊断」（修 B）。
//
// 同一天 X 那一侧整个返工，假页也跟着改（**这是本文件 2026-11-15 第二次改动**）：
// X 的正文不再由插件写入，而是插件开到
// `https://x.com/intent/post?text=…&hashtags=…`，由 **X 自己的代码**把文字预填进
// 发布框，内容脚本只回读校验。所以假页要多做一件事（见页面脚本里的 xPrefill）：
//   · 认 `/intent/post` 这个路径（`isIntentPage` 靠它分流：intent 页做 8×150ms
//     有界轮询吸收竞态，非 intent 页只读一次立即失败）；
//   · 从自己 URL 的 `?text=` 解出正文、`?hashtags=` 解出话题，像 X 那样填进
//     composer——话题展开成正文末尾的 `#话题 `，并且补一个尾空格（真机实测）；
//   · 保留原有的：发布按钮点击计数器、话题联想下拉、文件输入/媒体预览区、登录遮罩。
// 假页**不模拟 DraftJS 的内部状态**（单测 tests/t_platform_content.js 的 PAGE_SCRIPT
// 才是给 jsdom 用的那套），这里按真浏览器的实际情况写：一次 textContent 写入。
// `?prefill=late` 让预填延后到测试显式调用 window.__xDoPrefill——复刻「槽已落库、
// X 的预填还没到」这个竞态，用来钉住 intent 页那 8×150ms 轮询真的在吸收它。
function pageScript(opts) {
  const o = opts || {};
  const progressive = !!o.progressive;   // 小红书「上传图文」tab：上传后才渲染表单
  const videoTabs = !!o.videoTabs;       // 落地在「上传视频」tab：点「上传图文」才切到图文
  const preloaded = !!o.preloaded;       // 页面上已经有图（真机状态 B）：表单已渲染 + 预览区有缩略图
  const deadChange = !!o.deadChange;     // change 之后不长缩略图（真机隐藏 input 的行为）
  const hiddenInput = !!o.hiddenInput;   // 文件输入被改成隐藏节点、类名为空（真机状态 B）
  // realSuggest：话题联想面板用 2026-12-06 真机形状——tippy 弹层（[data-tippy-root]）
  // 里挂 `#creator-editor-topic-container.items`，条目是 `.item > .name`（名字带 #）
  // + `.num`（「702.7亿浏览」）。旧假页那套 `#pubkit-suggest` 类名在真机上一个都不在，
  // 所以旧用例能过、真机话题却只留纯文本。
  // topicNoMatch：真机面板里**只放不匹配项**（tag=日常 时给「#日常文案」），
  // 用来钉「面板开着也绝不点第一个」。
  const realSuggest = !!o.realSuggest;
  const topicNoMatch = !!o.topicNoMatch;
  return [
    '(function () {',
    '  var win = window;',
    '  win.__publishClicks = 0;',
    '  win.__topicItemClicks = 0;',
    '  win.__topicPanelShows = 0;',
    '  win.__topicPanelLastCount = 0;',
    '  win.__topicPanelFirstName = "";',
    '  var PROGRESSIVE = ' + (progressive ? 'true' : 'false') + ';',
    '  var VIDEO_TABS = ' + (videoTabs ? 'true' : 'false') + ';',
    '  var PRELOADED = ' + (preloaded ? 'true' : 'false') + ';',
    '  var DEAD_CHANGE = ' + (deadChange ? 'true' : 'false') + ';',
    '  var HIDDEN_INPUT = ' + (hiddenInput ? 'true' : 'false') + ';',
    '  var REAL_SUGGEST = ' + (realSuggest ? 'true' : 'false') + ';',
    '  var TOPIC_NO_MATCH = ' + (topicNoMatch ? 'true' : 'false') + ';',
    '  var fileInput = document.getElementById("pubkit-file");',
    '  var previewList = document.getElementById("pubkit-preview-list");',
    // 动态取元素：渐进模式下标题/正文/下拉/发布是上传后才创建的。
    '  function bodyEl() { return document.getElementById("pubkit-body"); }',
    '  function suggestEl() { return document.getElementById("pubkit-suggest"); }',
    '  function publishEl() { return document.getElementById("pubkit-publish"); }',
    '  function refreshSuggest() {',
    '    var body = bodyEl();',
    '    if (!body) return;',
    '    var t = body.textContent || "";',
    '    var m = /#([^\\s#]+)$/.exec(t);',
    '    if (REAL_SUGGEST) {',
    '      var tippy = document.getElementById("tippy-1");',
    '      var box = document.getElementById("creator-editor-topic-container");',
    '      if (!tippy || !box) return;',
    '      if (!m) { tippy.hidden = true; return; }',
    // 真机列表（2026-12-06 实测）：目标不在首位，首位是它的**前缀**
    // （#旅行pov / #旅行）。这里照同形状造：先一条不匹配的「#X文案」，
    // 再一条精确的「#X」；两条都带「#」开头与 .num 元数据，
    // 正是 normalizeSuggestionName 要剥的形状。
    '      var names = TOPIC_NO_MATCH ? [m[1] + "文案"] : [m[1] + "文案", m[1]];',
    '      box.innerHTML = "";',
    '      for (var i = 0; i < names.length; i++) {',
    '        var item = document.createElement("div");',
    '        item.className = i === 0 ? "item is-selected" : "item";',
    '        var name = document.createElement("span");',
    '        name.className = "name";',
    '        name.textContent = "#" + names[i];',
    '        var num = document.createElement("span");',
    '        num.className = "num";',
    '        num.textContent = i === 0 ? "702.7亿浏览" : "1.2亿浏览";',
    '        item.appendChild(name);',
    '        item.appendChild(num);',
    '        box.appendChild(item);',
    '      }',
    '      tippy.hidden = false;',
    '      win.__topicPanelShows++;',
    '      win.__topicPanelLastCount = names.length;',
    '      win.__topicPanelFirstName = "#" + names[0];',
    '      return;',
    '    }',
    '    var suggest = suggestEl();',
    '    if (!suggest) return;',
    '    var list = suggest.querySelector("ul");',
    '    if (list) list.innerHTML = "";',
    '    if (!m) { suggest.hidden = true; return; }',
    '    var li = document.createElement("li");',
    '    li.setAttribute("role", "option");',
    '    li.setAttribute("data-tag", m[1]);',
    '    li.textContent = m[1];',
    '    if (list) list.appendChild(li);',
    '    suggest.hidden = false;',
    '  }',
    '  document.addEventListener("input", function (e) {',
    '    if (e.target === bodyEl()) refreshSuggest();',
    '  });',
    '  document.addEventListener("paste", function (e) {',
    '    var body = bodyEl();',
    '    if (e.target !== body) return;',
    '    var html = (e.clipboardData && e.clipboardData.getData("text/html")) || "";',
    '    var plain = html.replace(/<br\\s*\\/?>/gi, "\\n").replace(/<[^>]+>/g, "");',
    '    body.textContent = plain;',
    '    body.dispatchEvent(new win.Event("input", { bubbles: true }));',
    '    if (e.preventDefault) e.preventDefault();',
    '  });',
    // 真机同形状（docs/XHS_DOM_ANALYSIS.md §3.4）：tiptap 的**原子节点**，
    // data-topic 是 JSON（name = 话题名），可见文字 = #tag + 隐藏的「[话题]#」。
    // content-xhs.js 的 topicChips 只认 `a.tiptap-topic[data-topic]`；这里若
    // 只造一个 <span class="topic-chip">，实现会正确地判「纯文本不算话题」。
    '  function makeTopicChip(name) {',
    '    var chip = document.createElement("a");',
    '    chip.className = "tiptap-topic";',
    '    chip.setAttribute("data-topic", JSON.stringify({',
    '      id: "t-" + name,',
    '      name: name,',
    '      link: "https://www.xiaohongshu.com/search_result?keyword=" + encodeURIComponent("#" + name),',
    '      value: name',
    '    }));',
    '    chip.appendChild(document.createTextNode("#" + name));',
    '    var hide = document.createElement("span");',
    '    hide.className = "content-hide";',
    '    hide.textContent = "[话题]#";',
    '    chip.appendChild(hide);',
    '    return chip;',
    '  }',
    // 把正文尾部正在输入的 #token 换成真机 chip（平台点击联想项的实际效果）。
    '  function insertTopicChip(body, name) {',
    '    var txt = body.textContent || "";',
    '    var m = /#([^\\s#]+)$/.exec(txt);',
    '    if (!m) return false;',
    '    body.textContent = txt.slice(0, txt.length - m[0].length);',
    '    body.appendChild(makeTopicChip(name));',
    '    body.appendChild(document.createTextNode(" "));',
    '    return true;',
    '  }',
    '  document.addEventListener("click", function (e) {',
    '    var t = e.target;',
    '    if (!t || !t.closest) return;',
    // 真机形状（2026-12-06）：联想条目是 #creator-editor-topic-container .item，
    // 话题名在 .name（文本带 #），.num 是「702.7亿浏览」这类元数据。
    '    var realItem = t.closest("#creator-editor-topic-container .item");',
    '    if (realItem) {',
    '      var bodyR = bodyEl();',
    '      if (!bodyR) return;',
    '      var nameEl = realItem.querySelector(".name");',
    '      var rawName = (nameEl ? nameEl.textContent : realItem.textContent) || "";',
    '      var topicName = rawName.replace(/^[#＃\\s]+/, "").replace(/\\s+$/, "");',
    '      win.__topicItemClicks++;',
    '      insertTopicChip(bodyR, topicName);',
    '      var tippyEl = document.getElementById("tippy-1");',
    '      if (tippyEl) tippyEl.hidden = true;',
    '      bodyR.dispatchEvent(new win.Event("input", { bubbles: true }));',
    '      return;',
    '    }',
    '    var li = t.closest("#pubkit-suggest li");',
    '    if (li) {',
    '      var body = bodyEl(), suggest = suggestEl();',
    '      if (!body || !suggest) return;',
    '      var tag = li.getAttribute("data-tag") || li.textContent.trim();',
    '      insertTopicChip(body, tag);',
    '      suggest.hidden = true;',
    '      body.dispatchEvent(new win.Event("input", { bubbles: true }));',
    '      return;',
    '    }',
    '    if (t === publishEl()) win.__publishClicks++;',
    '  });',
    // ── X 的官方 Web Intent 预填（2026-11-15 返工后 X 的**唯一**正文路径）──
    //
    // 真机上 https://x.com/intent/post?text=…&hashtags=… 由 **X 自己的代码**读 URL、
    // 把文字填进发布框：hashtags 展开成正文末尾的 `#科技 #AI `，并且补一个尾空格。
    // 插件（content-x.js 的 fillBody）因此**一次都不写**，只回读校验——所以假页
    // 必须照这个行为做，否则本 suite 测的不是真机发生的事。
    //
    // 写入用**真实 DOM 写入**（textContent）在页面加载时完成，模拟「X 已经填好了」；
    // 不在这里模拟 DraftJS 的内部状态（那是单测 PAGE_SCRIPT 的活）。
    '  function xIntentText() {',
    '    var m = /[?&]text=([^&]*)/.exec(win.location.search || "");',
    '    if (!m) return null;',
    '    var text = "";',
    '    try { text = decodeURIComponent(m[1].replace(/\\+/g, " ")); } catch (e) { text = m[1]; }',
    '    var h = /[?&]hashtags=([^&]*)/.exec(win.location.search || "");',
    '    if (h) {',
    '      var words = [];',
    '      try { words = decodeURIComponent(h[1]).split(","); } catch (e2) { words = h[1].split(","); }',
    '      for (var i = 0; i < words.length; i++) {',
    '        var t = (words[i] || "").replace(/^#+/, "").trim();',
    '        if (t) text += " #" + t;',
    '      }',
    '    }',
    '    return text + " ";',
    '  }',
    '  function xPrefill() {',
    '    var body = bodyEl();',
    '    var t = xIntentText();',
    '    if (!body || t == null) return false;',
    '    body.textContent = t;',
    '    return true;',
    '  }',
    '  win.__xDoPrefill = xPrefill;',
    // prefill=late：URL 带了 text，但预填延后到测试显式调 __xDoPrefill——复刻
    // 「槽已落库、X 的预填还没到」这个竞态（intent 页那 8×150ms 轮询就是为它准备的）。
    '  var late = /[?&]prefill=([^&]*)/.exec(win.location.search || "");',
    '  if (!(late && decodeURIComponent(late[1]) === "late")) xPrefill();',
    // tab 兜底页：只有点「上传图文」才从视频 tab 切到图文 tab（别的一概不切）。
    '  if (VIDEO_TABS) {',
    '    var tabs = document.querySelectorAll(".creator-tab");',
    '    for (var ti = 0; ti < tabs.length; ti++) {',
    '      tabs[ti].addEventListener("click", function () {',
    '        if ((this.textContent || "").trim() !== "上传图文") return;',
    '        var vp = document.getElementById("video-pane");',
    '        var ip = document.getElementById("image-pane");',
    '        if (vp) vp.hidden = true;',
    '        if (ip) ip.hidden = false;',
    '        var all = document.querySelectorAll(".creator-tab");',
    '        for (var k = 0; k < all.length; k++) all[k].classList.remove("active");',
    '        this.classList.add("active");',
    '      });',
    '    }',
    '  }',
    // 文件输入 change：渐进模式先渲染表单，再（两种模式都）按文件数长缩略图。
    // DEAD_CHANGE：真机隐藏 input 的形状——change 之后页面毫无反应（不长图、不渲染）。
    '  function onFileChange(e) {',
    '    var files = e.target.files || [];',
    '    if (PROGRESSIVE && files.length && !bodyEl()) renderForm();',
    '    if (DEAD_CHANGE) return;',
    '    if (previewList) {',
    '      for (var i = 0; i < files.length; i++) {',
    '        var img = document.createElement("img");',
    '        img.setAttribute("src", "blob:fake/" + i);',
    '        previewList.appendChild(img);',
    '      }',
    '    }',
    '  }',
    '  if (fileInput) fileInput.addEventListener("change", onFileChange);',
    // 渐进披露：上传后才把标题/正文/话题/发布渲染进 #pubkit-form。
    '  function renderForm() {',
    '    var host = document.getElementById("pubkit-form");',
    '    if (!host || host.getAttribute("data-rendered") === "1") return;',
    '    host.setAttribute("data-rendered", "1");',
    // 真机形状（2026-12-06）：话题联想挂在 tippy 弹层里，容器
    // `#creator-editor-topic-container.items`，条目 `.item > .name`（名字带 #）
    // + `.num`。旧假页的 `#pubkit-suggest.suggest-list` 在真机 DOM 里不存在。
    '    host.innerHTML =',
    '      "<input id=\\"pubkit-title\\" class=\\"d-text\\" type=\\"text\\" placeholder=\\"填写标题\\" maxlength=\\"20\\">" +',
    '      "<div id=\\"pubkit-body\\" class=\\"ql-editor\\" contenteditable=\\"true\\"></div>" +',
    '      (REAL_SUGGEST',
    '        ? "<div data-tippy-root id=\\"tippy-1\\" hidden>"',
    '          + "<div class=\\"tippy-box\\"><div class=\\"tippy-content\\">"',
    '          + "<div data-v-3bde8448 range=\\"\\" text=\\"\\">"',
    '          + "<div data-v-3bde8448 id=\\"creator-editor-topic-container\\" class=\\"items\\"></div>"',
    '          + "</div></div></div></div>"',
    '        : "<div id=\\"pubkit-suggest\\" class=\\"suggest-list\\" hidden><ul></ul></div>") +',
    '      "<button id=\\"pubkit-publish\\" type=\\"button\\">发布</button>";',
    '    host.hidden = false;',
    '  }',
    // 真机页面状态 B：渐进披露早就走过（表单在 DOM 里），预览区已经有 1 张缩略图。
    '  if (PRELOADED) {',
    '    renderForm();',
    '    if (previewList) {',
    '      var pre = document.createElement("img");',
    '      pre.setAttribute("src", "blob:fake/preloaded");',
    '      previewList.appendChild(pre);',
    '    }',
    '  }',
    // 真机页面状态 B：文件输入被平台改成隐藏节点、类名为空（FILE_LAYERS 三层全被滤空）。
    '  if (HIDDEN_INPUT && fileInput) {',
    '    fileInput.hidden = true;',
    '    fileInput.removeAttribute("class");',
    '  }',
    '})();'
  ].join('\n');
}

const XHS_PUBLISH_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>小红书创作中心</title>',
  '<style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8fa}',
  '#pubkit-body{min-height:180px;white-space:pre-wrap;background:#fff;border:1px solid #eee;padding:8px}',
  '.upload-area{margin:12px 0}.upload-preview-list img{width:40px;height:40px;object-fit:cover;margin-right:4px}',
  '</style></head><body>',
  '<div class="publish-root">',
  // 渐进披露：一开始只有上传区；标题/正文/话题/发布由 pageScript 在传图后渲染进 #pubkit-form。
  // accept 用真机的形状 `.jpg,.jpeg,.png,.webp`（**不是** `image/*`）：真机实测小红书的
  // accept 就是这个，不含 "image" 子串——旧假页写 image/* 正好让 FILE_LAYERS 第 1 层
  // （只认 accept*="image"）在假页上命中、在真机上死亡，这次两边都对齐真机。
  '  <div class="upload-area">',
  '    <p>上传图片，或写文字生成图片</p>',
  '    <input id="pubkit-file" type="file" accept=".jpg,.jpeg,.png,.webp" multiple>',
  '    <div id="pubkit-preview-list" class="upload-preview-list"></div>',
  '  </div>',
  '  <div id="pubkit-form" hidden></div>',
  '</div>',
  '<script>' + pageScript({ progressive: true }) + '</script>',
  '</body></html>'
].join('\n');

// 2026-12-06 真机形状的话题联想面板（ego 浏览器实测 XHS 发布页）：
//
//   <div data-tippy-root id="tippy-1">
//     <div class="tippy-box"><div class="tippy-content">
//       <div data-v-3bde8448 range="…" text="#日常">
//         <div id="creator-editor-topic-container" class="items">
//           <div class="item is-selected">
//             <span class="name">#日常文案</span><span class="num">702.7亿浏览</span>
//           </div>
//           <div class="item"><span class="name">#日常</span>…</div>
//
// 旧假页的 `#pubkit-suggest.suggest-list` 在真机 DOM 里**一个类名都不在**，
// 所以旧用例全过、真机话题却只留纯文本。这一页专钉新容器选择器；
// pageScript({ realSuggest:true }) 在输入 #token 时把面板渲染成上面的形状，
// 首位故意放不匹配的「#X文案」（真机 #旅行 也不在首位）。
function xhsTippyHtml(opts) {
  const o = opts || {};
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>小红书创作中心</title>',
    '<style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8fa}',
    '#pubkit-body{min-height:180px;white-space:pre-wrap;background:#fff;border:1px solid #eee;padding:8px}',
    '.upload-area{margin:12px 0}.upload-preview-list img{width:40px;height:40px;object-fit:cover;margin-right:4px}',
    '.tippy-box{background:#fff;border:1px solid #eee;padding:4px 0}',
    '#creator-editor-topic-container .item{display:block;padding:6px 10px;cursor:pointer}',
    '#creator-editor-topic-container .name{color:#13386c}',
    '#creator-editor-topic-container .num{color:#999;margin-left:8px;font-size:12px}',
    '</style></head><body>',
    '<div class="publish-root">',
    '  <div class="upload-area">',
    '    <p>上传图片，或写文字生成图片</p>',
    '    <input id="pubkit-file" type="file" accept=".jpg,.jpeg,.png,.webp" multiple>',
    '    <div id="pubkit-preview-list" class="upload-preview-list"></div>',
    '  </div>',
    '  <div id="pubkit-form" hidden></div>',
    '</div>',
    '<script>' + pageScript({
      progressive: true,
      realSuggest: true,
      topicNoMatch: !!o.topicNoMatch
    }) + '</script>',
    '</body></html>'
  ].join('\n');
}
const XHS_TIPPY_HTML = xhsTippyHtml({});
const XHS_TIPPY_NOMATCH_HTML = xhsTippyHtml({ topicNoMatch: true });

// 「上传视频」tab 优先的落地页：模型 URL 的 ?target=image 万一失效时的样子——
// 默认停在视频 tab（只有视频上传区 + 视频文件输入，没有标题/正文），
// 顶部有 .header-tabs > .creator-tab 四个 tab。只有点「上传图文」才切到图文 tab
// （随后照常渐进披露：传图后才渲染标题/正文）。用来验插件的「点 上传图文」兜底。
const XHS_VIDEOTAB_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>小红书创作中心</title>',
  '<style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8fa}',
  '#pubkit-body{min-height:180px;white-space:pre-wrap;background:#fff;border:1px solid #eee;padding:8px}',
  '.header-tabs{display:flex;gap:16px;padding:10px 16px;background:#fff;border-bottom:1px solid #eee}',
  '.creator-tab{padding:6px 10px;cursor:pointer;color:#666}',
  '.creator-tab.active{color:#111;font-weight:600}',
  '.upload-area{margin:12px 0}.upload-preview-list img{width:40px;height:40px;object-fit:cover;margin-right:4px}',
  '</style></head><body>',
  '<div class="header-tabs">',
  '  <div class="creator-tab active">上传视频</div>',
  '  <div class="creator-tab">上传图文</div>',
  '  <div class="creator-tab">写长文</div>',
  '  <div class="creator-tab">发播客</div>',
  '</div>',
  '<div class="publish-root">',
  '  <div id="video-pane">',
  '    <p>上传视频</p>',
  '    <input id="video-file" type="file" accept=".mp4,.mov,.flv,.mkv">',
  '  </div>',
  '  <div id="image-pane" hidden>',
  '    <div class="upload-area">',
  '      <p>上传图片，或写文字生成图片</p>',
  '      <input id="pubkit-file" type="file" accept=".jpg,.jpeg,.png,.webp" multiple>',
  '      <div id="pubkit-preview-list" class="upload-preview-list"></div>',
  '    </div>',
  '    <div id="pubkit-form" hidden></div>',
  '  </div>',
  '</div>',
  '<script>' + pageScript({ progressive: true, videoTabs: true }) + '</script>',
  '</body></html>'
].join('\n');

// 「已经有图」的两种假页（复刻真机页面状态 B，2026-11-15 实测）：
//   ⑧-A 假成功守门：表单已渲染 + 预览区预先 1 张缩略图，但 file input 的 change
//       **不往预览区加图**（真机上隐藏 input 正是这样：setInputFiles 返回 true、
//       files 0→1，缩略图与「N/18」计数都不动）。此时按**绝对数量**比
//       （thumbs.count >= files.length）会判「上传成功」→ 假成功；按**增量**比才抓得到。
//   ⑧-B 已有图诊断：同样预先 1 张缩略图，但文件输入被平台改成隐藏节点（hidden=true、
//       类名为空、accept 仍是 .jpg,.jpeg,.png,.webp）→ FILE_LAYERS 三层全被
//       visibleOnly 滤空，pickLayered 返回 null。诊断必须说「已经有图 + 怎么办」，
//       不许甩「平台可能改版了」。
const XHS_DEADCHANGE_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>小红书创作中心</title>',
  '<style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8fa}',
  '#pubkit-body{min-height:180px;white-space:pre-wrap;background:#fff;border:1px solid #eee;padding:8px}',
  '.upload-area{margin:12px 0}.upload-preview-list img{width:40px;height:40px;object-fit:cover;margin-right:4px}',
  '</style></head><body>',
  '<div class="publish-root">',
  '  <div class="upload-area">',
  '    <p>上传图片，或写文字生成图片</p>',
  '    <input id="pubkit-file" type="file" accept=".jpg,.jpeg,.png,.webp" multiple>',
  '    <div id="pubkit-preview-list" class="upload-preview-list"></div>',
  '  </div>',
  '  <div id="pubkit-form" hidden></div>',
  '</div>',
  '<script>' + pageScript({ progressive: true, preloaded: true, deadChange: true }) + '</script>',
  '</body></html>'
].join('\n');

const XHS_HASIMAGES_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>小红书创作中心</title>',
  '<style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8fa}',
  '#pubkit-body{min-height:180px;white-space:pre-wrap;background:#fff;border:1px solid #eee;padding:8px}',
  '.upload-area{margin:12px 0}.upload-preview-list img{width:40px;height:40px;object-fit:cover;margin-right:4px}',
  '</style></head><body>',
  '<div class="publish-root">',
  '  <div class="upload-area">',
  '    <p>上传图片，或写文字生成图片</p>',
  '    <input id="pubkit-file" type="file" accept=".jpg,.jpeg,.png,.webp" multiple>',
  '    <div id="pubkit-preview-list" class="upload-preview-list"></div>',
  '  </div>',
  '  <div id="pubkit-form" hidden></div>',
  '</div>',
  '<script>' + pageScript({ progressive: true, preloaded: true, deadChange: true, hiddenInput: true }) + '</script>',
  '</body></html>'
].join('\n');

// X 的发布页假页。**同一份 HTML 服务两个路径**（假服务器对 x.com 下的一切路径
// 都返回它，包括 2026-11-15 新增的 `/intent/post`）：
//   · `/intent/post?text=…&hashtags=…` —— 带正文的稿件走这里（适配层 xIntentUrl
//     现拼）。页面脚本照 X 的行为从 URL 解出正文/话题填进 composer；
//   · `/x/compose`（真机表里的 compose/post）—— 不带正文的开页（popup「打开发布页」
//     按钮、手动模式 autoInject:false）。页面上来是空的，内容脚本只读一次就明确失败。
// 两条路径的差别全在 URL 里，所以 `isIntentPage` 的两个分支（intent 页 8×150ms
// 有界轮询 / 非 intent 页只读一次）都能被覆盖到。
const X_PUBLISH_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Post on X</title>',
  '<style>body{margin:0;font-family:system-ui,sans-serif;background:#fff}',
  // composer 必须是 pre-wrap，不是美观问题：内容脚本的 readEditableText 是
  // **innerText 优先、textContent 兜底**（plugin/content/platform-shell.js），
  // 而普通 contenteditable（white-space:normal）里 Chrome 把文本里的换行
  // **渲染成空格**——innerText 读回来一个换行都没有。那样「X 把换行压掉了」在回读
  // 校验里就是隐形的（sameText 还把换行折成空格），属于静默谎报成功。
  // pre-wrap 让换行真的渲染出来、innerText 如实报回；这也更照真机——真机实测
  // 多段正文的换行是完整保留的（docs/X_DOM_ANALYSIS.md §四.4）。
  '#pubkit-body{min-height:120px;white-space:pre-wrap;padding:8px}',
  '.media-preview-list img{width:40px;height:40px;object-fit:cover;margin-right:4px}',
  '</style></head><body>',
  '<div class="compose-root">',
  '  <div data-testid="tweetTextarea_0">',
  '    <div id="pubkit-body" class="public-DraftEditor-content" contenteditable="true" role="textbox"></div>',
  '  </div>',
  '  <div class="media-upload">',
  '    <input id="pubkit-file" data-testid="fileInput" type="file" accept="image/*" multiple>',
  '    <div id="pubkit-preview-list" class="media-preview-list"></div>',
  '  </div>',
  '  <div id="pubkit-suggest" class="hashtag-suggest" hidden><ul></ul></div>',
  '  <button id="pubkit-publish" data-testid="tweetButton" type="button">Post</button>',
  '</div>',
  '<script>' + pageScript() + '</script>',
  '</body></html>'
].join('\n');

// 未登录页：只有登录遮罩，没有发布表单。
function loginHtml(text) {
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>登录</title>',
    '<style>.login-container{position:fixed;inset:0;background:#fff;display:flex;',
    'align-items:center;justify-content:center;font-size:18px}</style></head><body>',
    '<div class="login-container">' + text + '</div>',
    '<script>window.__publishClicks = 0;</script>',
    '</body></html>'
  ].join('\n');
}

// 1×1 的 PNG（当假图片用）
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ('  >> ' + extra) : '')); }
}
function checkTrue(name, cond, extra) {
  check(name, !!cond, extra);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── 隔离世界 ──────────────────────────────────────────────
// content script 跑在扩展的 isolated world，page.evaluate 在主世界。
// 「以 content script 的身份写产物槽」只能从隔离世界进。
async function attachIsolatedRealm(page) {
  const cdp = await page.createCDPSession();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const contexts = new Map();
  cdp.on('Runtime.executionContextCreated', e => contexts.set(e.context.id, e.context));
  cdp.on('Runtime.executionContextDestroyed', e => contexts.delete(e.executionContextId));
  const tree = await cdp.send('Page.getFrameTree');
  const mainFrameId = tree.frameTree.frame.id;
  const find = () => {
    for (const [id, c] of contexts) {
      if (c.origin && c.origin.indexOf('chrome-extension://') === 0
        && c.auxData && c.auxData.type === 'isolated'
        && c.auxData.frameId === mainFrameId) return id;
    }
    return null;
  };
  return { cdp, find };
}

async function realmEval(realm, expression, timeoutMs) {
  const limit = Date.now() + (timeoutMs || 15000);
  let ctxId = realm.find();
  while (ctxId === null && Date.now() < limit) {
    await sleep(100);
    ctxId = realm.find();
  }
  if (ctxId === null) return { __noRealm: true };
  const r = await realm.cdp.send('Runtime.evaluate', {
    expression: expression,
    contextId: ctxId,
    returnByValue: true,
    awaitPromise: true
  });
  if (r.exceptionDetails) {
    return { __error: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || '') };
  }
  return r.result.value;
}

// ── 产物槽 ────────────────────────────────────────────────
//
// 形状与 service-worker.js 的 slotForDraft 一致（同一份契约）：
// platform / html / title / autoInject / draft / saveDraft / draftId /
// targetTabId / writtenAt / plan。
function slotLiteral(platform, opts) {
  const o = opts || {};
  const plan = {
    tags: o.tags || [],
    images: o.images || [],
    cover: o.images && o.images.length ? o.images[0] : null,
    notes: []
  };
  return JSON.stringify({
    platform: platform,
    html: o.html || '',
    title: o.title == null ? '' : o.title,
    autoInject: o.autoInject == null ? true : o.autoInject,
    draft: true,
    saveDraft: false,
    draftId: o.draftId || ('d-' + platform),
    targetTabId: 0,     // 占位，真实写入时替换成页面的 tabId
    writtenAt: Date.now(),
    plan: plan
  });
}

async function writeSlot(realm, tabId, platform, opts) {
  const slot = JSON.parse(slotLiteral(platform, opts));
  slot.targetTabId = tabId;
  const expr =
    'new Promise(function(res){try{var o={};o["mp_injector_pending:' + tabId + '"]=' +
    JSON.stringify(slot) +
    ';chrome.storage.local.set(o,function(){res("ok")})}catch(e){res("threw:"+e.message)}})';
  return await realmEval(realm, expr, 15000);
}

async function readPanel(page) {
  return await page.evaluate(() => {
    const root = document.getElementById('pubkit-platform-root');
    const status = root ? root.querySelector('[data-pubkit-status]') : null;
    const detail = root ? root.querySelector('[data-pubkit-detail]') : null;
    return {
      hasRoot: !!root,
      state: root ? root.getAttribute('data-pubkit-state') : null,
      platform: root ? root.getAttribute('data-pubkit-platform') : null,
      status: status ? (status.textContent || '').trim() : '',
      detail: detail ? (detail.textContent || '').trim() : '',
      titleLayer: root ? root.getAttribute('data-pubkit-title-layer') : null,
      bodyLayer: root ? root.getAttribute('data-pubkit-body-layer') : null,
      fileLayer: root ? root.getAttribute('data-pubkit-file-layer') : null
    };
  });
}

async function readPage(page) {
  return await page.evaluate(() => {
    const title = document.getElementById('pubkit-title');
    const body = document.getElementById('pubkit-body');
    // 只认**真机形状的真实 chip**（`a.tiptap-topic[data-topic]`，data-topic 是
    // JSON）。纯文本 `#tag`、旧假页的 `span.topic-chip` 都不进这个数组——所以
    // 「chips.length === 1 && chips[0] === '日常'」同时证明「落成了话题」与
    // 「不是靠正文里那串纯文本蒙混过关」。
    const chips = Array.prototype.slice.call(
      document.querySelectorAll('a.tiptap-topic[data-topic], a[data-topic]')
    ).map(el => {
      try {
        const data = JSON.parse(el.getAttribute('data-topic') || '');
        return data && typeof data.name === 'string' ? data.name.trim() : '';
      } catch (e) { return ''; }
    });
    return {
      title: title ? title.value : null,
      bodyText: body ? (body.innerText || body.textContent || '') : null,
      bodyHtml: body ? (body.innerHTML || '') : null,
      chips: chips,
      previews: document.querySelectorAll('#pubkit-preview-list img').length,
      publishClicks: window.__publishClicks || 0,
      hasEditor: !!body,
      hasTitleBox: !!title
    };
  });
}

async function waitPanel(page, predicate, timeoutMs) {
  const limit = Date.now() + (timeoutMs || 30000);
  let last = null;
  while (Date.now() < limit) {
    last = await readPanel(page);
    if (predicate(last)) return last;
    await sleep(200);
  }
  return last;
}

let server = null;
let browser = null;

async function cleanup() {
  try { if (browser) await browser.close(); } catch (e) { }
  try { if (server) server.close(); } catch (e) { }
}

async function openPage(url) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // 必须先挂 CDP 再导航：隔离世界在页面加载那一刻才创建。
  const realm = await attachIsolatedRealm(page);
  await page.goto(url, { waitUntil: 'load' });
  return { page, realm, errors };
}

async function main() {
  server = https.createServer({
    key: fs.readFileSync(path.join(CERT_DIR, 'key.pem')),
    cert: fs.readFileSync(path.join(CERT_DIR, 'cert.pem'))
  }, (req, res) => {
    const url = (req.url || '/').split('?')[0];
    if (url.indexOf('/img/') === 0) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(PNG_1x1);
      return;
    }
    if (url.indexOf('xhs') >= 0 && url.indexOf('login') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(loginHtml('扫码登录后即可发布'));
      return;
    }
    if (url.indexOf('x') >= 0 && url.indexOf('login') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(loginHtml('Log in to X'));
      return;
    }
    if (url.indexOf('xhs') >= 0 && url.indexOf('videotab') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(XHS_VIDEOTAB_HTML);
      return;
    }
    // 「已经有图」的两种页面（必须在上面那条通用 xhs 分支之前匹配）
    if (url.indexOf('xhs') >= 0 && url.indexOf('hasimages') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(XHS_HASIMAGES_HTML);
      return;
    }
    if (url.indexOf('xhs') >= 0 && url.indexOf('deadchange') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(XHS_DEADCHANGE_HTML);
      return;
    }
    // 2026-12-06 真机话题面板形状（tippy 弹层）。nomatch 必须在 tippy 之前匹配，
    // 且两者都要在通用 xhs 分支之前。
    if (url.indexOf('xhs') >= 0 && url.indexOf('tippy-nomatch') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(XHS_TIPPY_NOMATCH_HTML);
      return;
    }
    if (url.indexOf('xhs') >= 0 && url.indexOf('tippy') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(XHS_TIPPY_HTML);
      return;
    }
    if (url.indexOf('xhs') >= 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(XHS_PUBLISH_HTML);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(X_PUBLISH_HTML);
  }).listen(0);
  await new Promise(r => server.once('listening', r));
  const port = server.address().port;

  browser = await puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--no-proxy-server',
      '--disable-extensions-except=' + EXT, '--load-extension=' + EXT,
      '--ignore-certificate-errors',
      '--host-resolver-rules=MAP ' + XHS_HOST + ' 127.0.0.1:' + port
      + ', MAP ' + X_HOST + ' 127.0.0.1:' + port
    ],
    protocolTimeout: 180000
  });

  // ══════════════════════════════════════════════════════
  // ① 小红书发布页 → 标题 / 正文 / 图片 / 话题 全部落值
  // ══════════════════════════════════════════════════════
  console.log('--- ① 小红书发布页 ---');
  {
    const { page, realm, errors } = await openPage('https://' + XHS_HOST + '/xhs/publish');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('①：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));
    check('①：面板标成小红书平台', !!(mounted && mounted.platform === 'xhs'), mounted && mounted.platform);

    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    check('①：拿到本页 tabId', typeof tabId === 'number', String(tabId));

    const wrote = await writeSlot(realm, tabId, 'xhs', {
      html: '第一段正文\n第二段正文',
      title: '标题',
      tags: ['日常'],
      images: [{ url: 'https://' + XHS_HOST + '/img/one.png' }],
      draftId: 'd-xhs-e2e'
    });
    check('①：产物槽写进去了', wrote === 'ok', String(wrote));

    const done = await waitPanel(page, p => p.status === '已填好，待发布', 40000);
    check('①：面板显示「已填好，待发布」', !!done && done.status === '已填好，待发布',
      done ? JSON.stringify(done) : 'null');

    const st = await readPage(page);
    console.log('  page: ' + JSON.stringify(st));
    check('①：标题落进标题框', st.title === '标题', st.title);
    checkTrue('①：正文落进 contenteditable（第一段）', (st.bodyText || '').indexOf('第一段正文') >= 0, st.bodyText);
    checkTrue('①：正文落进 contenteditable（第二段）', (st.bodyText || '').indexOf('第二段正文') >= 0, st.bodyText);
    checkTrue('①：正文没有脚本/段落标签残留（话题 chip 是平台原子节点）', (st.bodyHtml || '').indexOf('<script') < 0
      && (st.bodyText || '').indexOf('<p>') < 0, st.bodyHtml);
    check('①：图片进了上传区（缩略图 1 张）', st.previews === 1, st.previews);
    // 收紧判据（2026-11-22 复核）：纯文本 `#日常` **不算**话题，必须回读到
    // 真机形状的原子节点 `a.tiptap-topic[data-topic]`，且 name 精确等于「日常」。
    // readPage 的 chips 只查这个选择器，所以「有且仅有一个」同时排除了
    // 「正文里留着一串纯文本却报成功」这种假成功。
    check('①：话题落成唯一真实 chip（a.tiptap-topic[data-topic]，name=日常）',
      st.chips.length === 1 && st.chips[0] === '日常', JSON.stringify(st.chips));
    // 红线：发布按钮一次都不能点
    check('①：发布按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);

    check('①：标题命中层 = 语义·标题输入框', !!(done && done.titleLayer === '语义·标题输入框'), done && done.titleLayer);
    check('①：正文命中层 = 语义·contenteditable 正文区', !!(done && done.bodyLayer === '语义·contenteditable 正文区'), done && done.bodyLayer);
    check('①：文件输入命中层 = 语义·图片文件输入', !!(done && done.fileLayer === '语义·图片文件输入'), done && done.fileLayer);

    // 幂等：同一份槽再投一次 → 不重复填
    await writeSlot(realm, tabId, 'xhs', {
      html: '第一段正文\n第二段正文',
      title: '标题',
      tags: ['日常'],
      images: [{ url: 'https://' + XHS_HOST + '/img/one.png' }],
      draftId: 'd-xhs-e2e'
    });
    await sleep(2500);
    const st2 = await readPage(page);
    check('①：同一槽重复到达不重复填（正文没有变成两份）',
      (st2.bodyText || '').split('第一段正文').length - 1 === 1, st2.bodyText);
    check('①：重复到达后图片也没有变多', st2.previews === 1, st2.previews);
    check('①：重复到达后发布按钮依然没点', st2.publishClicks === 0, st2.publishClicks);

    check('①：小红书页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑩ 小红书真机话题面板（2026-12-06）：tippy 弹层
  //    [data-tippy-root]#tippy-1 > … > #creator-editor-topic-container.items
  //      > .item > .name（名字带 #）+ .num（「702.7亿浏览」）
  //
  // 旧的 #pubkit-suggest.suggest-list 类名在真机 DOM 里一个都不在——这正是
  // 「① 全绿、真机话题却只留纯文本」的原因。⑩-A 钉新容器能被找到、且只点
  // 精确匹配那条；⑩-B 钉面板开着时也**绝不点第一个**（纯文本不算话题）。
  // ══════════════════════════════════════════════════════
  console.log('--- ⑩ 小红书真机话题面板（tippy）---');
  {
    const { page, realm, errors } = await openPage('https://' + XHS_HOST + '/xhs/publish/tippy');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('⑩-A：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));
    check('⑩-A：面板标成小红书平台', !!(mounted && mounted.platform === 'xhs'), mounted && mounted.platform);

    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    check('⑩-A：拿到本页 tabId', typeof tabId === 'number', String(tabId));

    const wrote = await writeSlot(realm, tabId, 'xhs', {
      html: '真机面板下的正文',
      title: '真机面板',
      tags: ['日常'],
      images: [{ url: 'https://' + XHS_HOST + '/img/one.png' }],
      draftId: 'd-xhs-tippy'
    });
    check('⑩-A：产物槽写进去了', wrote === 'ok', String(wrote));

    const done = await waitPanel(page, p => p.status === '已填好，待发布', 40000);
    check('⑩-A：面板显示「已填好，待发布」', !!done && done.status === '已填好，待发布',
      done ? JSON.stringify(done) : 'null');

    const st = await readPage(page);
    console.log('  page: ' + JSON.stringify(st));
    // 先让假页自证面板真的是真机形状（否则这组只是在重复 ①）。
    const dom = await page.evaluate(() => {
      const root = document.querySelector('[data-tippy-root]#tippy-1');
      const box = document.getElementById('creator-editor-topic-container');
      return {
        tippy: !!root,
        itemsClass: box ? box.className : null,
        names: box ? Array.prototype.map.call(box.querySelectorAll('.item .name'), n => n.textContent) : [],
        nums: box ? box.querySelectorAll('.item .num').length : 0,
        itemClicks: window.__topicItemClicks || 0,
        panelShows: window.__topicPanelShows || 0,
        panelLastCount: window.__topicPanelLastCount || 0,
        panelFirstName: window.__topicPanelFirstName || ''
      };
    });
    check('⑩-A：假页确实是真机形状（[data-tippy-root]#tippy-1 + #creator-editor-topic-container.items）',
      dom.tippy && dom.itemsClass === 'items', JSON.stringify(dom));
    check('⑩-A：面板开过、2 条建议、首位是带 # 的不匹配项（#日常文案）',
      dom.panelShows >= 1 && dom.panelLastCount === 2 && dom.panelFirstName === '#日常文案'
      && dom.names[0] === '#日常文案' && dom.names[1] === '#日常' && dom.nums === 2,
      JSON.stringify(dom));
    check('⑩-A：只点了精确匹配那一条（__topicItemClicks = 1）', dom.itemClicks === 1, dom.itemClicks);

    // 核心回归：真机形状下落成唯一真实 chip，name 精确等于目标 tag。
    check('⑩-A：话题落成唯一真实 chip（a.tiptap-topic[data-topic]，name 精确=日常）',
      st.chips.length === 1 && st.chips[0] === '日常', JSON.stringify(st.chips));
    // 反向守门：首位的「#日常文案」既不能被点成 chip，也不能留在正文。
    check('⑩-A：首位不匹配项没有被点进正文（正文与 chip 都不含「日常文案」）',
      (st.bodyText || '').indexOf('日常文案') < 0 && st.chips.indexOf('日常文案') < 0,
      JSON.stringify(st));
    check('⑩-A：发布按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('⑩-A：真机面板页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }
  {
    const { page, realm, errors } = await openPage('https://' + XHS_HOST + '/xhs/publish/tippy-nomatch');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('⑩-B：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));

    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    check('⑩-B：拿到本页 tabId', typeof tabId === 'number', String(tabId));

    const wrote = await writeSlot(realm, tabId, 'xhs', {
      html: '不匹配面板下的正文',
      title: '不匹配面板',
      tags: ['日常'],
      images: [{ url: 'https://' + XHS_HOST + '/img/one.png' }],
      draftId: 'd-xhs-tippy-nomatch'
    });
    check('⑩-B：产物槽写进去了', wrote === 'ok', String(wrote));

    const done = await waitPanel(page, p => p.status === '填入失败，可重试', 40000);
    check('⑩-B：面板如实报「填入失败，可重试」（不是已填好）',
      !!done && done.status === '填入失败，可重试', done ? JSON.stringify(done) : 'null');

    const st = await readPage(page);
    console.log('  page: ' + JSON.stringify(st));
    const dom = await page.evaluate(() => {
      const root = document.querySelector('[data-tippy-root]#tippy-1');
      const box = document.getElementById('creator-editor-topic-container');
      return {
        tippy: !!root,
        names: box ? Array.prototype.map.call(box.querySelectorAll('.item .name'), n => n.textContent) : [],
        itemClicks: window.__topicItemClicks || 0,
        panelShows: window.__topicPanelShows || 0,
        panelLastCount: window.__topicPanelLastCount || 0,
        panelFirstName: window.__topicPanelFirstName || ''
      };
    });
    check('⑩-B：面板开着，但只有 1 条不匹配项（#日常文案）',
      dom.tippy && dom.panelShows >= 1 && dom.panelLastCount === 1
      && dom.panelFirstName === '#日常文案' && dom.names.length === 1,
      JSON.stringify(dom));
    check('⑩-B：不匹配项一次都没点（__topicItemClicks = 0，绝不点第一个）',
      dom.itemClicks === 0, dom.itemClicks);
    // 纯文本不算话题：正文里留着 #日常，但没有真实 chip。
    check('⑩-B：没有真实 chip（纯文本 #日常 不算话题）', st.chips.length === 0, JSON.stringify(st.chips));
    checkTrue('⑩-B：正文里保留纯文本 #日常', (st.bodyText || '').indexOf('#日常') >= 0, st.bodyText);
    check('⑩-B：发布按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('⑩-B：不匹配面板页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ② 小红书未登录 → 登录提示，且不填
  // ══════════════════════════════════════════════════════
  console.log('--- ② 小红书未登录 ---');
  {
    const { page, realm, errors } = await openPage('https://' + XHS_HOST + '/xhs/login');
    const p = await waitPanel(page, x => x.hasRoot && x.status.indexOf('登录') >= 0, 20000);
    check('②：面板给的是登录提示', !!p && p.status.indexOf('登录') >= 0, JSON.stringify(p));
    const st = await readPage(page);
    check('②：未登录页没有发布表单（没填）', st.hasEditor === false, st.hasEditor);
    check('②：未登录页没有点发布', st.publishClicks === 0, st.publishClicks);
    check('②：未登录页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ③ X 发布页 → 正文 / 图片 / 话题 落值（**Web Intent 预填，插件零写入**）
  //
  // 2026-11-15 返工后走的是真机那条路：页面开到适配层现拼的
  // `https://x.com/intent/post?text=…&hashtags=…`，文字由**假页里的「X 自己的代码」**
  // 填进发布框；content-x.js 的 fillBody 一个字节都不写，只回读校验。
  // 所以本组断言分两层：
  //   ① 先证明假页真的照 intent 预填了（否则后面全是空转——旧版假页是空白
  //      contenteditable，正好让「只回读」的新代码条条报「没有预填成功」）；
  //   ② 再证明插件认这次预填：状态 / 正文 / 换行 / 图片 / 话题 / 层名 / Post 计数。
  // ══════════════════════════════════════════════════════
  console.log('--- ③ X 发布页（Web Intent 预填）---');
  {
    const X_TEXT = '钩子\n\n正文第一行\n正文第二行';
    const X_TAGS = ['科技'];
    const intentUrl = xIntentUrl(X_TEXT, X_TAGS);
    const { page, realm, errors } = await openPage(intentUrl);
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('③：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));
    check('③：面板标成 X 平台', !!(mounted && mounted.platform === 'x'), mounted && mounted.platform);
    checkTrue('③：页面开的是 Web Intent（不是 /x/compose）',
      intentUrl.indexOf('https://' + X_HOST + '/intent/post?text=') === 0, intentUrl);

    // ① 假页照 intent 预填了发布框——没有这一步，后面的「填好」说明不了任何事。
    const pre = await readPage(page);
    console.log('  prefill: ' + JSON.stringify(pre));
    checkTrue('③：假页照 Web Intent 预填了发布框（首行=折进来的标题）',
      (pre.bodyText || '').indexOf('钩子') >= 0, pre.bodyText);
    checkTrue('③：假页预填保留了换行', (pre.bodyText || '').indexOf('正文第二行') >= 0, pre.bodyText);
    // 换行**条数**也得对上：只查「正文第二行在不在」的话，把换行全渲染成空格也照样
    // 命中，而 innerText 正好就会那么读（除非 composer 是 pre-wrap）。
    checkTrue('③：预填后换行条数与稿件一致（innerText 没把换行折成空格）',
      newlineCount(pre.bodyText) === newlineCount(X_TEXT),
      '期望 ' + newlineCount(X_TEXT) + ' 条，实际 ' + newlineCount(pre.bodyText) + ' 条');
    checkTrue('③：hashtags 参数被展开进正文末尾（#科技）',
      (pre.bodyText || '').indexOf('#科技') >= 0, pre.bodyText);

    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    check('③：拿到本页 tabId', typeof tabId === 'number', String(tabId));

    const wrote = await writeSlot(realm, tabId, 'x', {
      html: X_TEXT,
      title: '',
      tags: X_TAGS,
      images: [{ url: 'https://' + X_HOST + '/img/one.png' }],
      draftId: 'd-x-e2e'
    });
    check('③：产物槽写进去了', wrote === 'ok', String(wrote));

    const done = await waitPanel(page, p => p.status === '已填好，待发布', 40000);
    check('③：面板显示「已填好，待发布」', !!done && done.status === '已填好，待发布',
      done ? JSON.stringify(done) : 'null');
    // 面板不直接回传 res.path（内容脚本跑在隔离世界，page.evaluate 读不到），
    // 「正文来源」这句详情就是路径的话：x:intent = X 自己的 Web Intent 预填。
    checkTrue('③：详情说明正文来源是 X 的 Web Intent 预填（路径 x:intent）',
      !!done && (done.detail || '').indexOf('正文来源 X 的 Web Intent 预填') >= 0,
      done && done.detail);

    const st = await readPage(page);
    console.log('  page: ' + JSON.stringify(st));
    checkTrue('③：正文落进 composer（首行=折进来的标题）', (st.bodyText || '').indexOf('钩子') >= 0, st.bodyText);
    checkTrue('③：正文落进 composer（正文行）', (st.bodyText || '').indexOf('正文第一行') >= 0, st.bodyText);
    checkTrue('③：正文落进 composer（换行保留）', (st.bodyText || '').indexOf('正文第二行') >= 0, st.bodyText);
    // 插件这次一个字都没写，所以回读校验看到的换行数必须和稿件一致。这条是哨兵：
    // 一边钉住假页面（pre-wrap 让换行活到 innerText），一边钉住插件的换行判据
    // （真机上 X 压掉换行 = 静默谎报成功，判据正在补，见 fillBody）。
    checkTrue('③：回读校验看到的换行条数与稿件一致',
      newlineCount(st.bodyText) === newlineCount(X_TEXT),
      '期望 ' + newlineCount(X_TEXT) + ' 条，实际 ' + newlineCount(st.bodyText) + ' 条');
    check('③：图片进了媒体区（缩略图 1 张）', st.previews === 1, st.previews);
    // 话题同样不是插件写的：intent URL 的 hashtags 参数交给 X 自己展开成正文末尾的
    // `#科技 `（真机实测），applyTopics 只负责校验「它在不在框里」。
    checkTrue('③：话题由 X 自己展开进了正文（#科技）',
      (st.bodyText || '').indexOf('#科技') >= 0, st.bodyText);
    check('③：Post 按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('③：正文命中层 = 语义·composer 可编辑框', !!(done && done.bodyLayer === '语义·composer 可编辑框'), done && done.bodyLayer);
    check('③：文件输入命中层 = 语义·图片文件输入', !!(done && done.fileLayer === '语义·图片文件输入'), done && done.fileLayer);
    check('③：X 页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ④ X 正文超 280 → 不截断，面板明确提示
  //
  // 超长稿在真机上走的也是 intent 页：适配层**不截断**（静默截断是仓库红线），
  // X 预填全文、然后它自己的字数环报超限。面板的超限判据是另一条独立的线——
  // 内容脚本拿**回读到的全文**再数一次（`finalText.length > 280`），不是拿稿件
  // 正文数。这条独立性在本组里正好被钉住：万一哪天真有人在 xIntentUrl 里截断了，
  // 回读到的就是截断版 → 不到 280 → 红条消失 → 本组立刻红（而不是无声无息地
  // 把用户的稿子砍掉一半）。
  // ══════════════════════════════════════════════════════
  console.log('--- ④ X 超长（Web Intent 预填，不截断）---');
  {
    const long = '长'.repeat(300);
    // 300 个汉字原样进 URL（encodeURIComponent 后约 2.7 KB）——假服务器按路径路由、
    // query 整个丢掉，浏览器与 node http 都吃得下，所以这条不缩样本。
    const { page, realm, errors } = await openPage(xIntentUrl(long));
    await waitPanel(page, p => p.hasRoot, 20000);
    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    await writeSlot(realm, tabId, 'x', {
      html: long, title: '', tags: [], images: [], draftId: 'd-x-long'
    });
    const p = await waitPanel(page, x => x.status.indexOf('超长') >= 0, 40000);
    check('④：面板提示「超长，需你精简或拆条」', !!p && p.status === '超长，需你精简或拆条',
      p ? JSON.stringify(p.status) : 'null');
    checkTrue('④：详情说明正文已原样填入（未截断）',
      !!p && (p.detail || '').indexOf('正文已原样填入（未截断）') >= 0, p && p.detail);
    const st = await readPage(page);
    // X 会在正文末尾补一个尾空格（真机实测），所以比 trim 后的长度；
    // 判据是「300 字一个没少」，不是「框里恰好 300 个字符」。
    check('④：超长正文原样填入（没有静默截断）',
      (st.bodyText || '').trim().length === 300, (st.bodyText || '').length);
    check('④：超长时 Post 依然一次没点', st.publishClicks === 0, st.publishClicks);
    check('④：超长页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑨ X 的 Web Intent 预填：竞态吸收 + 「填不上就明说」红线
  //
  // 2026-11-15 返工后 X 的主路径只剩回读校验，于是失败形态只剩一种，也只剩一种
  // 正确的处理方式：**读不出来就说读不出来，请用户自己粘，绝不假装成功**。
  // 三条用例分别钉住三件事：
  //   ⑨-A 预填比插件的首读晚到 → intent 页的 8×150ms 有界轮询必须吸收掉
  //       （槽是 SW 开页后立刻写进 storage 的，X 的预填是客户端渲染，两者没有先后保证）；
  //   ⑨-B intent 页但 X 没填上（裸 /intent/post，不带 ?text=）→ 明确失败，
  //       而且失败发生在图片之前，所以媒体区一张图都不能有（没有半填的假成功）；
  //   ⑨-C 非 intent 页（/x/compose：手动模式 autoInject:false 那一档的形状，
  //       SW 故意不把正文塞进 URL）→ 只读一次、不空等，同样明确失败。
  // ══════════════════════════════════════════════════════
  console.log('--- ⑨ X 预填缺失/晚到 ---');
  {
    const X_TEXT = '钩子\n\n正文第一行\n正文第二行';
    const X_TAGS = ['科技'];
    // ⑨-A：同一份 intent URL，但假页把预填延后到测试显式触发（?prefill=late）。
    const { page, realm, errors } = await openPage(xIntentUrl(X_TEXT, X_TAGS) + '&prefill=late');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('⑨-A：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));
    const before = await readPage(page);
    checkTrue('⑨-A：延后预填的页面上来发布框是空的',
      (before.bodyText || '').indexOf('钩子') < 0, before.bodyText);
    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    check('⑨-A：拿到本页 tabId', typeof tabId === 'number', String(tabId));
    await writeSlot(realm, tabId, 'x', {
      html: X_TEXT, title: '', tags: X_TAGS, images: [], draftId: 'd-x-late'
    });
    // 模拟 X 的预填比插件的首读晚到：槽刚落库就把文字填进发布框。
    await page.evaluate(() => window.__xDoPrefill());
    const done = await waitPanel(page, p => p.status === '已填好，待发布', 40000);
    check('⑨-A：预填晚到也被轮询吸收 → 面板「已填好，待发布」',
      !!done && done.status === '已填好，待发布', done ? JSON.stringify(done) : 'null');
    const st = await readPage(page);
    checkTrue('⑨-A：晚到的预填确实在 composer 里',
      (st.bodyText || '').indexOf('正文第二行') >= 0, st.bodyText);
    check('⑨-A：Post 按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('⑨-A：晚到预填页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }
  {
    // ⑨-B：X 承诺要预填却没填——平台侧变了 / 预填被拒的真实形态。
    const { page, realm, errors } = await openPage('https://' + X_HOST + '/intent/post');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('⑨-B：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));
    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    await writeSlot(realm, tabId, 'x', {
      html: '钩子\n\n正文第一行\n正文第二行', title: '', tags: ['科技'],
      images: [{ url: 'https://' + X_HOST + '/img/one.png' }], draftId: 'd-x-intent-empty'
    });
    const p = await waitPanel(page, x => x.status === '待你手动粘贴正文', 40000);
    check('⑨-B：intent 页没预填 → 面板说「待你手动粘贴正文」',
      !!p && p.status === '待你手动粘贴正文', p ? JSON.stringify(p.status) : 'null');
    checkTrue('⑨-B：详情说「没有预填成功」',
      !!p && (p.detail || '').indexOf('没有预填成功') >= 0, p && p.detail);
    checkTrue('⑨-B：详情让用户自己手动粘贴',
      !!p && (p.detail || '').indexOf('请手动把正文粘贴进去') >= 0, p && p.detail);
    checkTrue('⑨-B：详情报出期望/实际字数（期望 15 字，实际 0 字）',
      !!p && /期望 15 字，实际 0 字/.test(p.detail || ''), p && p.detail);
    const st = await readPage(page);
    console.log('  page: ' + JSON.stringify(st));
    check('⑨-B：发布框还是空的（没有假成功）', (st.bodyText || '') === '', st.bodyText);
    check('⑨-B：图片也没有硬塞（媒体区 0 张，失败发生在图片之前）',
      st.previews === 0, st.previews);
    check('⑨-B：Post 按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('⑨-B：intent 空预填页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }
  {
    // ⑨-C：非 intent 页——手动模式那一档的形状（SW 故意不把正文塞进 URL，
    // 「只画预览卡、等用户点一键填入」的语义不能破）。内容脚本只读一次、不空等。
    const { page, realm, errors } = await openPage('https://' + X_HOST + '/x/compose');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('⑨-C：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));
    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    await writeSlot(realm, tabId, 'x', {
      html: '钩子\n\n正文第一行\n正文第二行', title: '', tags: [],
      images: [{ url: 'https://' + X_HOST + '/img/one.png' }], draftId: 'd-x-manual-empty'
    });
    const p = await waitPanel(page, x => x.status === '待你手动粘贴正文', 40000);
    check('⑨-C：非 intent 页 → 同样说「待你手动粘贴正文」',
      !!p && p.status === '待你手动粘贴正文', p ? JSON.stringify(p.status) : 'null');
    checkTrue('⑨-C：详情同样说「没有预填成功」',
      !!p && (p.detail || '').indexOf('没有预填成功') >= 0, p && p.detail);
    const st = await readPage(page);
    check('⑨-C：发布框还是空的（没有假成功）', (st.bodyText || '') === '', st.bodyText);
    check('⑨-C：Post 按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('⑨-C：非 intent 页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑤ X 未登录 → 登录提示，且不填
  // ══════════════════════════════════════════════════════
  console.log('--- ⑤ X 未登录 ---');
  {
    const { page, errors } = await openPage('https://' + X_HOST + '/x/login');
    const p = await waitPanel(page, x => x.hasRoot && x.status.indexOf('登录') >= 0, 20000);
    check('⑤：面板给的是登录提示', !!p && p.status.indexOf('登录') >= 0, JSON.stringify(p));
    const st = await readPage(page);
    check('⑤：未登录页没有 composer（没填）', st.hasEditor === false, st.hasEditor);
    check('⑤：未登录页没有点 Post', st.publishClicks === 0, st.publishClicks);
    check('⑤：未登录页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑥ 别的平台的槽不消费（xhs 的页不吃 x 的槽）
  // ══════════════════════════════════════════════════════
  console.log('--- ⑥ 平台隔离 ---');
  {
    const { page, realm } = await openPage('https://' + XHS_HOST + '/xhs/publish');
    await waitPanel(page, p => p.hasRoot, 20000);
    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    await writeSlot(realm, tabId, 'x', {
      html: '这是 x 的正文', title: '', tags: [], images: [], draftId: 'd-cross'
    });
    await sleep(2500);
    const st = await readPage(page);
    check('⑥：小红书页不消费 x 平台的槽', (st.bodyText || '').indexOf('这是 x 的正文') < 0, st.bodyText);
    check('⑥：跨平台槽没有点发布', st.publishClicks === 0, st.publishClicks);
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑦ URL 参数万一失效：落地在「上传视频」tab → 插件自己点「上传图文」兜底
  // ══════════════════════════════════════════════════════
  console.log('--- ⑦ 小红书 tab 兜底（落到上传视频 tab）---');
  {
    const { page, realm, errors } = await openPage('https://' + XHS_HOST + '/xhs/publish/videotab');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('⑦：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));

    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    check('⑦：拿到本页 tabId', typeof tabId === 'number', String(tabId));

    const wrote = await writeSlot(realm, tabId, 'xhs', {
      html: '视频tab兜底正文',
      title: '兜底标题',
      tags: ['兜底'],
      images: [{ url: 'https://' + XHS_HOST + '/img/one.png' }],
      draftId: 'd-xhs-videotab'
    });
    check('⑦：产物槽写进去了', wrote === 'ok', String(wrote));

    const done = await waitPanel(page, p => p.status === '已填好，待发布', 40000);
    check('⑦：点了「上传图文」后仍填好', !!done && done.status === '已填好，待发布',
      done ? JSON.stringify(done) : 'null');

    const st = await readPage(page);
    console.log('  page: ' + JSON.stringify(st));
    check('⑦：标题落进标题框', st.title === '兜底标题', st.title);
    checkTrue('⑦：正文落进 contenteditable', (st.bodyText || '').indexOf('视频tab兜底正文') >= 0, st.bodyText);
    check('⑦：图片进了上传区（缩略图 1 张）', st.previews === 1, st.previews);
    // 关键：文件输入命中「语义·图片文件输入」层 → 证明切到了图文 tab 的图片输入，
    // 而不是在视频 tab 的视频输入上硬塞（那一层只会落到结构兜底）。
    check('⑦：文件输入命中层 = 语义·图片文件输入（已切到图文 tab）',
      !!(done && done.fileLayer === '语义·图片文件输入'), done && done.fileLayer);
    check('⑦：发布按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('⑦：视频 tab 兜底页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑧ 小红书上「页面已经有图」的两条真机结论（2026-11-15 实测）
  //
  // ⑧-A 假成功守门（修 A）：页面已有 1 张缩略图，且 file input 的 change 之后
  //   **不加图**（复刻真机隐藏 input 的行为）。填入必须报失败、且说清「图没进去了」，
  //   绝不许报「已填好，待发布」。这条是防回归的闸门：谁把 fillImages 的 before 基线
  //   删掉、让 `thumbs.count >= files.length`（绝对数量）复辟，这里立刻红。
  // ⑧-B 已有图的诊断（修 B）：文件输入是 hidden、类名为空、accept 是真机形状
  //   `.jpg,.jpeg,.png,.webp`（复刻真机页面状态 B 的 DOM 形状）→ pickLayered 落空。
  //   诊断必须准确归因「页面上已经有图」并告诉用户该怎么办，且**不许**出现
  //   「平台可能改版了」这种错误归因（那是「一张图都没有」时才有的文案）。
  // ══════════════════════════════════════════════════════
  console.log('--- ⑧ 小红书「已经有图」：假成功守门 + 已有图诊断 ---');
  {
    const { page, realm, errors } = await openPage('https://' + XHS_HOST + '/xhs/publish/deadchange');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('⑧-A：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));

    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    check('⑧-A：拿到本页 tabId', typeof tabId === 'number', String(tabId));

    const wrote = await writeSlot(realm, tabId, 'xhs', {
      html: '假成功回归正文',
      title: '假成功标题',
      tags: [],
      images: [{ url: 'https://' + XHS_HOST + '/img/one.png' }],
      draftId: 'd-xhs-deadchange'
    });
    check('⑧-A：产物槽写进去了', wrote === 'ok', String(wrote));

    const done = await waitPanel(page,
      p => p.status === '已填好，待发布' || p.status === '填入失败，可重试', 40000);
    check('⑧-A：填入结果不是「已填好，待发布」（假成功被抓到）',
      !!done && done.status !== '已填好，待发布', JSON.stringify(done));
    checkTrue('⑧-A：诊断说清了「图片没有进去」',
      !!(done && /图片没有进去/.test(done.detail || '')), done && done.detail);
    checkTrue('⑧-A：详情里能看出上传前后的增量（N → M / 应传 K 张）',
      !!(done && /\d+ → \d+ \/ 应传 \d+ 张/.test(done.detail || '')), done && done.detail);
    // 顺手钉死修 C：真机形状的 accept（.jpg,.jpeg,.png,.webp）也能命中 FILE_LAYERS 第 1 层。
    check('⑧-A：文件输入命中层 = 语义·图片文件输入（真机形状 accept 命中第 1 层）',
      !!(done && done.fileLayer === '语义·图片文件输入'), done && done.fileLayer);

    const st = await readPage(page);
    console.log('  page: ' + JSON.stringify(st));
    check('⑧-A：缩略图数量没有变多（还是上传前那 1 张）', st.previews === 1, st.previews);
    check('⑧-A：标题/正文照常填入（只有图片没进去，失败是图片专属的）', st.title === '假成功标题', st.title);
    check('⑧-A：发布按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('⑧-A：假成功页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }
  {
    const { page, realm, errors } = await openPage('https://' + XHS_HOST + '/xhs/publish/hasimages');
    const mounted = await waitPanel(page, p => p.hasRoot, 20000);
    check('⑧-B：面板挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));

    const tabId = await realmEval(realm,
      'new Promise(function(res){try{chrome.runtime.sendMessage({type:"whoAmI"},function(r){res(r&&r.tabId)})}catch(e){res(null)}})',
      15000);
    check('⑧-B：拿到本页 tabId', typeof tabId === 'number', String(tabId));

    const wrote = await writeSlot(realm, tabId, 'xhs', {
      html: '已有图诊断正文',
      title: '已有图标题',
      tags: [],
      images: [{ url: 'https://' + XHS_HOST + '/img/one.png' }],
      draftId: 'd-xhs-hasimages'
    });
    check('⑧-B：产物槽写进去了', wrote === 'ok', String(wrote));

    const done = await waitPanel(page,
      p => p.status === '已填好，待发布' || p.status === '填入失败，可重试', 40000);
    check('⑧-B：填入失败（没有假报成功）',
      !!done && done.status === '填入失败，可重试', JSON.stringify(done));
    checkTrue('⑧-B：诊断准确归因「页面上已经有图」',
      !!(done && /已经有/.test(done.detail || '')), done && done.detail);
    checkTrue('⑧-B：诊断告诉了用户该干什么（关掉发布页重新打开）',
      !!(done && /重新打开/.test(done.detail || '')), done && done.detail);
    checkTrue('⑧-B：诊断里没有「平台可能改版了」这种错误归因',
      !!done && (done.detail || '').indexOf('平台可能改版了') < 0, done && done.detail);
    const st = await readPage(page);
    console.log('  page: ' + JSON.stringify(st));
    check('⑧-B：已经有图的页面没有被填入（标题框还是空的）', st.title === null || st.title === '', st.title);
    check('⑧-B：缩略图数量没有变多（还是那 1 张）', st.previews === 1, st.previews);
    check('⑧-B：发布按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);
    check('⑧-B：已有图页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
}

main()
  .then(async () => {
    await cleanup();
    process.exit(fail ? 1 : 0);
  })
  .catch(async (e) => {
    console.error('FATAL', e);
    await cleanup();
    process.exit(2);
  });
