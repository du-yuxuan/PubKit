// 平台内容脚本（plugin/content/platform-shell.js / content-xhs.js / content-x.js）
// 的回归测试。
//
// 为什么要有这些测试：这两个脚本是 PubKit 多平台计划的**唯二**往真实发布页
// 写东西的地方，红线是「只填不发」。它们身上有几条特别容易悄悄坏掉的契约：
//
//   ① 标题按平台上限截断（小红书 20），但**截断要写进 notes**——静默截断会让
//      用户以为全文发出去了；
//   ② 正文**不静默截断**：超限时原样填入 + 面板明确提示「超长，需你精简或拆条」；
//   ③ 话题去重：正文里已有的 #token 不重复追加；
//   ④ **发布按钮一次都不能点**（假发布页带点击计数器，计数器必须是 0）；
//   ⑤ 幂等：同一份槽不重复填（重复填 = 正文出现两份，用户得自己删）；
//   ⑥ 未登录页：给登录提示，且一个字都不填。
//
// 怎么测：jsdom 里造**假发布页**（标题框 / contenteditable 正文 / 文件输入 /
// 带计数器的发布按钮 / 话题联想下拉），把三个脚本**原样 eval 进同一个 window**
// （和浏览器里同一条 content_scripts 的效果一样），再用 chrome stub 投喂产物槽。
// 这条路径与真机一致：storage.onChanged → 归属校验 → 队列 → 填入 → 回读校验。
//
// X 的几条契约是 2026-11-15 真机探针（ego-browser，登录态）跑出来的，各自由
// 一组用例钉住（见文件中间 ④～⑯）：
//   · **正文由官方 Web Intent 预填，插件一次都不写**：`/intent/post?text=…&hashtags=…`
//     由 X 自己的代码填发布框，内部状态天然正确。2026-11-15 之前走的是
//     「粘贴试探 + 两轮 execCommand 重写自愈」，那条路已整个删掉——真机上每条
//     程序化写入都能写进 DOM，而 X 点发布时用的是另一份内部状态（用 X 自己的
//     字数环当判据才看得出来，见 docs/X_DOM_ANALYSIS.md §四「2026-11-15 更正」）。
//     所以 X 的每组用例都数 `document.execCommand` 的调用次数，必须是 **0**；
//   · **话题只校验不点击**：hashtags 参数交给 X 自己追加，插件不再往正文里写
//     #tag、也不再点联想下拉（真机上压根不弹下拉，而「第一个可见的带 li 的 ul」
//     在空发布框上就命中右侧栏「推荐关注」——点它可能导航走、可能点到 Follow）。
//
// 注意 jsdom 的三个缺口（测试里自己补上）：
//   · 没有 DataTransfer / ClipboardEvent（浏览器有）
//   · 没有 document.execCommand（浏览器有）——补的实现**尊重选区**，
//     真机的 insertText 是替换选区（小红书那条路还在用 execCommand，X 已经不用了）
//   · 没有 window.fetch（浏览器有；图片走 SW 的 fetchImage 通道，stub 掉）
//
// 文件尾部还有两组「返工之后补的盲点」用例（2026-11-15）：
//   · ⑰ intent URL 由**适配层的真函数** PA.xIntentUrl 拼（不再用本地副本）——
//     否则「适配层少拼 hashtags」在适配层单测里红、在这条内容脚本链上全绿；
//   · ⑱ sameText 会把 \n 折成空格，所以「X 压掉了换行」在回读校验里本来是隐形的
//     （面板照说「已填好」，多段正文已经并成一段）。防线已在 content-x.js 的
//     fillBody 里补上（sameText 之后再数一次换行条数，不等就明确失败），⑱ 两边
//     都钉：对照组（换行保留 → 成功）+ 变异组（压换行 → 失败 + 面板改口）。
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const H = require('./harness.js');

const ROOT = path.join(__dirname, '..');
const SRC = {
  fillRules: path.join(ROOT, 'plugin', 'background', 'fill-rules.js'),
  adapters: path.join(ROOT, 'plugin', 'background', 'platform-adapters.js'),
  shell: path.join(ROOT, 'plugin', 'content', 'platform-shell.js'),
  // 判别力对照（2026-11-22）：设 PUBKIT_XHS_SRC=.build/content-xhs.old.js 时，
  // 本文件会把旧实现原样 eval 进来跑同一套断言，用来证明新用例在旧代码上会红。
  // 不设这个变量时永远跑仓库里的真实现（默认行为不变）。
  xhs: process.env.PUBKIT_XHS_SRC
    ? path.resolve(ROOT, process.env.PUBKIT_XHS_SRC)
    : path.join(ROOT, 'plugin', 'content', 'content-xhs.js'),
  x: path.join(ROOT, 'plugin', 'content', 'content-x.js')
};
const read = (p) => fs.readFileSync(p, 'utf8');

// ── 盲点一的接线：intent URL 必须由适配层的真函数拼 ──────────
//
// 本文件所有造假页 URL 的地方都走 plugin/background/platform-adapters.js 的
// **真函数**（xIntentUrl / xHashtagParam），不再用测试文件里自己抄的那一份。
//
// 为什么非得连这根线：「intent URL 少拼了 hashtags」= X 的话题整个丢了，而这种
// 回归在适配层单测里是红的（t_platform_adapters.js 直接断言 xIntentUrl 的返回），
// 在内容脚本这条链上却**完全是隐形的**——内容脚本只回读框里的文字，URL 是它上游
// 的东西。已实测：把适配层 xIntentUrl 的 `&hashtags=…` 整段删掉，
// t_platform_adapters.js 红 5 条，而本文件（用本地副本造 URL）全绿。
// 抄一份副本等于把适配层和内容脚本测试之间的线剪断，所以这里直接 require。
//
// 加载方式照 tests/t_pubkit_skill.js 第 30 行的现成写法来，不发明新机制：
// platform-adapters.js 是 UMD/CommonJS 兼容的（`typeof module !== 'undefined'` 才导出），
// service worker 里靠 importScripts 进全局、没有 module，整段导出被跳过——
// 所以 node 侧 require 它不会改变插件行为，也不会把 DOM/面板依赖带进来。
const PA = require(path.join(ROOT, 'plugin', 'background', 'platform-adapters.js'));

// ── 假发布页 ──────────────────────────────────────────────
//
// 形状照「真机调研该有的样子」写（详见 docs/XHS_DOM_ANALYSIS.md / X_DOM_ANALYSIS.md
// 的「真机待验」清单）：标题框用 placeholder + maxlength，正文用 contenteditable，
// 文件输入在上传区里，话题联想下拉是输入 # 之后才出现的列表。
const XHS_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>xhs publish</title></head><body>',
  '<div class="publish-root">',
  '  <input id="xhs-title" class="d-text" type="text" placeholder="填写标题" maxlength="20">',
  '  <div id="xhs-body" class="ql-editor" contenteditable="true"></div>',
  '  <div class="upload-area">',
  '    <input id="xhs-file" type="file" accept="image/*" multiple>',
  '    <div class="upload-preview-list"></div>',
  '  </div>',
  // @ 用户推荐列表：**常驻可见**，且故意排在话题面板之前。真机工件
  // `~/ego/xhs-x-probe-20261115/x-suggest-17.txt` 显示空发布框上就有三条
  // （示例用户 / BBC / 蔡英文），旧 SUGGEST_LAYERS 的 L1/L3 都会先命中它。
  // 类名带 mention / user，新 findSuggestion 必须整块跳过；点一次就计数。
  '  <div id="xhs-user-suggest" class="mention-list user-suggest">',
  '    <ul><li class="mention-item">某人 @someone Follow</li></ul>',
  '  </div>',
  // 话题联想面板：只在正文以 `#tag` 结尾且**没有尾空格**时显示
  // （话题 suggestion 是 allowSpaces:false）。条目文本带「n人浏览」元数据，
  // 用来钉归一化：「#日常 1.2万人浏览」必须归一化成「日常」。
  '  <div id="xhs-topic-suggest" class="topic-dropdown topic-list" hidden>',
  '    <ul>',
  '      <li class="topic-item" data-topic-name="日常">#日常 <span class="topic-meta">1.2万人浏览</span></li>',
  '      <li class="topic-item" data-topic-name="日常穿搭">#日常穿搭 <span class="topic-meta">5,678 人参与</span></li>',
  '      <li class="topic-item" data-topic-name="其他">#其他 <span class="topic-meta">3,456 人参与</span></li>',
  '    </ul>',
  '  </div>',
  '  <button id="xhs-publish" type="button">发布</button>',
  '</div>',
  '</body></html>'
].join('\n');

const X_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>x compose</title></head><body>',
  '<div class="compose-root">',
  '  <div data-testid="tweetTextarea_0">',
  '    <div id="x-body" class="public-DraftEditor-content" contenteditable="true" role="textbox"></div>',
  '  </div>',
  '  <div class="media-upload">',
  '    <input id="x-file" data-testid="fileInput" type="file" accept="image/*" multiple>',
  '    <div class="media-preview-list"></div>',
  '  </div>',
  '  <div id="x-suggest" class="hashtag-suggest" hidden><ul><li role="option">话题一</li></ul></div>',
  '  <button id="x-publish" data-testid="tweetButton" type="button">Post</button>',
  '</div>',
  '</body></html>'
].join('\n');

// 未登录页：只有登录遮罩，没有发布表单。
const LOGIN_HTML = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>login</title></head><body>',
  '<div class="login-container">扫码登录后即可发布</div>',
  '</body></html>'
].join('\n');

// 假页自己的行为：输入 # 之后弹出联想列表、文件输入 change 之后长出缩略图、
// 点发布按钮就计数。
const PAGE_SCRIPT = [
  '(function () {',
  '  var win = window;',
  '  win.__publishClicks = 0;',
  '  var body = document.getElementById("xhs-body") || document.getElementById("x-body");',
  '  var suggest = document.getElementById("x-suggest");',
  '  var fileInput = document.getElementById("xhs-file") || document.getElementById("x-file");',
  '  var list = document.querySelector(".upload-preview-list, .media-preview-list");',
  '  var publish = document.getElementById("xhs-publish") || document.getElementById("x-publish");',
  '  function refreshSuggest() {',
  '    if (!body || !suggest) return;',
  '    var t = body.textContent || "";',
  '    var m = /#([^\\s#]+)\\s*$/.exec(t);',
  '    if (m) { suggest.hidden = false; suggest.setAttribute("data-open", "1"); }',
  '    else { suggest.hidden = true; suggest.removeAttribute("data-open"); }',
  '  }',
  '  if (body) body.addEventListener("input", refreshSuggest);',
  // ── 小红书话题 / @ 用户列表（2026-11-22，B 子集）──
  // @ 用户列表常驻可见、点一次就计数。新 findSuggestion 必须整块跳过它；
  // 旧实现会先命中它并点到「某人 @someone Follow」。
  '  win.__xhsUserSuggestClicks = 0;',
  '  win.__xhsTopicClicks = 0;',
  '  var userSuggest = document.getElementById("xhs-user-suggest");',
  '  if (userSuggest) {',
  '    userSuggest.addEventListener("click", function () { win.__xhsUserSuggestClicks++; });',
  '  }',
  // 话题面板的闸：正文必须以 `#tag` 结尾且**没有尾空格**才显示
  // （allowSpaces:false；旧代码 `#tag ` 的尾空格会在这里被判成「面板没开」）。
  // __xhsTopicNoMatch=true 时只显示**不匹配**的条目（模拟「面板开了但没有对得上的」）。
  '  var topicSuggest = document.getElementById("xhs-topic-suggest");',
  '  var topicItems = topicSuggest ? Array.prototype.slice.call(',
  '    topicSuggest.querySelectorAll("li.topic-item")) : [];',
  '  function chipHtml(name) {',
  '    var data = JSON.stringify({',
  '      id: "t-" + name, name: name,',
  '      link: "https://www.xiaohongshu.com/topic/t-" + name, value: name',
  '    });',
  '    return "<a class=\\"tiptap-topic\\" data-topic=\\"" + data.replace(/"/g, "&quot;") + "\\">"',
  '      + "#" + name + "<span class=\\"content-hide\\">[话题]#</span></a>";',
  '  }',
  '  function refreshTopicSuggest() {',
  '    if (!topicSuggest || !body) return;',
  '    var t = body.textContent || "";',
  '    // 注意：这里**故意不允许尾空格**（真机 allowSpaces:false 的复刻）。',
  '    var m = /#([^\\s#]+)$/.exec(t);',
  '    var name = m ? m[1] : "";',
  '    var any = false;',
  '    for (var i = 0; i < topicItems.length; i++) {',
  '      var item = topicItems[i];',
  '      var itemName = item.getAttribute("data-topic-name") || "";',
  '      var show = !!name && (win.__xhsTopicNoMatch ? itemName !== name : itemName === name);',
  '      item.hidden = !show;',
  '      if (show) any = true;',
  '    }',
  '    topicSuggest.hidden = !any;',
  '  }',
  '  if (body) {',
  '    body.addEventListener("input", refreshTopicSuggest);',
  '    // execCommand 的 jsdom stub 不派发 input，所以还要盯 DOM 变化——',
  '    // 真机上打 # 会触发 input，假页用 MutationObserver 复刻同一条时序。',
  '    if (typeof win.MutationObserver === "function") {',
  '      new win.MutationObserver(refreshTopicSuggest).observe(body, {',
  '        childList: true, subtree: true, characterData: true',
  '      });',
  '    }',
  '    refreshTopicSuggest();',
  '  }',
  '  for (var ti = 0; ti < topicItems.length; ti++) {',
  '    (function (item) {',
  '      item.addEventListener("click", function () {',
  '        if (!body || item.hidden || !topicSuggest || topicSuggest.hidden) return;',
  '        var name = item.getAttribute("data-topic-name") || "";',
  '        var m = /#([^\\s#]+)$/.exec(body.textContent || "");',
  '        if (!m || m[1] !== name) return;',
  '        var needle = "#" + name;',
  '        var html = body.innerHTML;',
  '        var idx = html.lastIndexOf(needle);',
  '        if (idx < 0 || idx + needle.length !== html.length) return;',
  '        body.innerHTML = html.slice(0, idx) + chipHtml(name);',
  '        win.__xhsTopicClicks++;',
  '        // 测试判据：记录这次点击真的落成了 chip（与插件的 results 分开记）。',
  '        if (win.__pubkitXhs && win.__pubkitXhs.results) {',
  '          win.__pubkitXhs.results.push({ fake: "topic-click", name: name });',
  '        }',
  '        refreshTopicSuggest();',
  '      });',
  '    })(topicItems[ti]);',
  '  }',
  // 真机 X 的 Web Intent 预填（2026-11-15 实测）：X **自己的代码**读 URL 的',
  // text / hashtags，把文字填进发布框——这是唯一可靠的预填路径（程序化写入',
  // DraftJS 全部不可靠，见 docs/X_DOM_ANALYSIS.md §四「2026-11-15 更正」）。',
  // 假页照着这个行为做：URL 带 ?text= 就填框，hashtags 在末尾追加 "#词 "，',
  // 并且**补一个尾空格**（真机上 X 就会补——sameText 忽略尾部空白，但插件',
  // 的回读判据必须对这个尾空格免疫，所以这里照真机留着）。',
  '  (function () {',
  '    var m = /[?&]text=([^&]*)/.exec(win.location.search || "");',
  '    if (!m || !body) { win.__prefilled = ""; return; }',
  '    var text = "";',
  '    try { text = decodeURIComponent(m[1].replace(/\\+/g, " ")); } catch (e) { text = m[1]; }',
  // 变异开关：模拟「X 哪天把 intent 预填的换行全压成空格」。真机工件',
  // x-intent-29.txt 显示换行目前完整保留，所以这是**回归风险**而不是现存 bug',
  // ——platform-shell.js 的 sameText 比较前会把 \\n 折成空格，换行丢了回读校验',
  // 本来照样判成功（面板误报「已填好」）。fillBody 里为此补了换行条数判据，',
  // 这个开关就是把那条防线跑出来，见用例 X5。',
  '    if (win.__flattenNewlines) { text = text.replace(/\\n/g, " "); }',
  '    var h = /[?&]hashtags=([^&]*)/.exec(win.location.search || "");',
  '    if (h) {',
  '      var words = [];',
  '      try { words = decodeURIComponent(h[1]).split(","); } catch (e2) { words = h[1].split(","); }',
  '      for (var i = 0; i < words.length; i++) {',
  '        var t = (words[i] || "").replace(/^#+/, "").trim();',
  '        if (t) text += " #" + t;',
  '      }',
  '    }',
  '    body.textContent = text + " ";',
  '    win.__prefilled = text;',
  '  })();',
  '  if (body) body.addEventListener("paste", function (e) {',
  '    // 真机：合成 paste 派发成功但**不落字**（2026-11-15 实测）——读回 0 字、',
  '    // 结构原样、Post 按钮依旧禁用。默认让假页像浏览器一样吃掉它；需要走',
  '    // execCommand 那条路的用例传 { pasteLands: false } 打开这个开关。',
  '    // 注意 X 的主路径已经不碰粘贴了（正文由 Web Intent 预填），这个开关现在',
  '    // 只有小红书的用例用得上。',
  '    if (win.__noPasteLand) { return; }',
  '    var html = (e.clipboardData && e.clipboardData.getData("text/html")) || "";',
  '    var plain = html.replace(/<br\\s*\\/?>/gi, "\\n").replace(/<[^>]+>/g, "");',
  '    body.textContent = plain;',
  '    body.dispatchEvent(new win.Event("input", { bubbles: true }));',
  '    if (e.preventDefault) e.preventDefault();',
  '  });',
  '  // 文件输入的 change 用**文档级委托**，不绑死在某一个 input 元素上：真机上平台',
  '  // 上传成功后会把 input.upload-input 从 DOM 里移除、再建一个新的（2026-11-18 实测），',
  '  // 新建的 input 照样要触发平台自己的上传行为——绑死在旧元素上的假页没法复刻',
  '  // 「input 被重建后插件重新查到一个新的」这条真机形状（见用例 H2）。',
  '  if (list) {',
  '    document.addEventListener("change", function (e) {',
  '      var t = e.target;',
  '      if (!t || t.tagName !== "INPUT" || t.type !== "file") return;',
  '      // 记下这次注入的文件名：**扩展名兜底**的回归判据。小红书只认 accept 白名单里',
  '      // 的扩展名（.jpg/.jpeg/.png/.webp），名字没扩展名的 File 会被整个拒收',
  '      // （2026-11-18 实测：只弹一条「检测到原图为gif格式」toast，缩略图全不出现）。',
  '      try {',
  '        win.__lastUploadNames = Array.prototype.slice.call(t.files || [])',
  '          .map(function (f) { return f.name; });',
  '      } catch (e2) { win.__lastUploadNames = []; }',
  '      // 真机：上传没落地时媒体区**一张缩略图都不长**（X 用哈希类名，countThumbnails',
  '      // 的 L2 恒 0，只有 blob/data 图能计数）。F1 用 { uploadLands: false } 模拟',
  '      // 「File 塞进去了、页面没反应」——绝对计数判据会把这种当成成功。',
  '      if (win.__noUploadLand) { return; }',
  '      var files = t.files || [];',
  '      var grow = function () {',
  '        for (var i = 0; i < files.length; i++) {',
  '          var img = document.createElement("img");',
  '          img.setAttribute("src", "blob:fake/" + i);',
  '          list.appendChild(img);',
  '        }',
  '      };',
  '      // 真机：缩略图不是 change 的同一帧里长出来的。X 要走「读文件 → 重编码 →',
  '      // 上传 → 出 blob 缩略图」一整条异步流水线，2026-11-17 实测约 3 秒；小红书',
  '      // 2026-11-18 实测 1–3 秒。而插件原来只固定睡 320ms 就回读，把一次**已经成功**的',
  '      // 上传判成「图片没落稳」。uploadLandsAfter 把这个延迟搬进测试，见 F3 / H1。',
  '      if (win.__uploadLandAfter > 0) { setTimeout(grow, win.__uploadLandAfter); }',
  '      else { grow(); }',
  '    });',
  '  }',
  '  if (publish) {',
  '    publish.addEventListener("click", function () { win.__publishClicks++; });',
  '  }',
  '})();'
].join('\n');

// ── 环境搭建 ──────────────────────────────────────────────
//
// opts.pasteLands === false → 假页吃掉合成 paste（一个字不落）。小红书那一侧
// 用它把填入流程逼到 execCommand 那一级；X 的主路径已经不写编辑器了（正文由
// Web Intent 预填），所以 X 的用例不再需要它。
// opts.uploadLands === false → file input 的 change 处理器什么都不做（上传没落地）。
// opts.flattenNewlines === true → 假页把 intent 预填的换行全压成空格。这是**变异
//   开关**，不是真机现状（真机工件 x-intent-29.txt 显示换行完整保留）——它用来把
//   「X 压换行 → sameText 仍判成功 → 面板误报已填好」这条回归跑出来，验证
//   fillBody 里的换行条数判据真的在干活，见用例 X5。
function makeEnv(html, url, tabId, platformScript, opts) {
  const o = opts || {};
  const dom = new JSDOM(html, {
    url: url,
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const w = dom.window;

  // jsdom 没有 DataTransfer / ClipboardEvent：补一个最小的。
  w.DataTransfer = class FakeDataTransfer {
    constructor() {
      this._data = {};
      this._files = [];
      this.items = { add: (f) => { this._files.push(f); } };
    }
    setData(k, v) { this._data[k] = String(v); }
    getData(k) { return this._data[k] == null ? '' : this._data[k]; }
    get files() { return this._files; }
  };
  w.ClipboardEvent = class FakeClipboardEvent extends w.Event {
    constructor(type, init) {
      super(type, init || {});
      this.clipboardData = (init && init.clipboardData) || null;
    }
  };
  // jsdom 没有 execCommand：补一个**尊重选区**的近似实现（真机行为由 E2E 覆盖）。
  //
  // 为什么不能是「无条件往 textContent 追加」：真机的 insertText 是**替换选区**，
  // platform-shell.js 的 setEditableText 正是靠这条语义——先 selectAll 再
  // insertText，一整段文本才会把原来的内容换掉。旧 stub 无脑追加的后果是：
  // 「重写一次」在测试里变成「再追加一份」，X 真机那个「首次写入把文本弄坏、
  // 重写一次自愈」的 bug 会被测反（测出来永远是坏的）。
  // 没有选区时才退回追加（等价于「光标在末尾」的旧行为）。
  w.document.execCommand = function (cmd, ui, val) {
    if (cmd !== 'insertText') return false;
    const text = String(val == null ? '' : val);
    const sel = w.getSelection && w.getSelection();
    if (sel && sel.rangeCount) {
      const r = sel.getRangeAt(0);
      const box = r.startContainer;
      if (box && box.nodeType === 3 && r.endContainer === box) {
        // 选区落在同一个文本节点里：replaceData 一步完成「删掉选区内容 + 插入」。
        box.replaceData(r.startOffset, Math.max(0, r.endOffset - r.startOffset), text);
        const after = w.document.createRange();
        after.setStart(box, r.startOffset + text.length);
        after.collapse(true);
        sel.removeAllRanges();
        sel.addRange(after);
        return true;
      }
      if (box) {
        // 选区跨节点 / 落在空元素上（光标还没处在新文本节点里）：删掉选区内容，
        // 再插一个文本节点进去，光标挪到它后面。
        r.deleteContents();
        const tn = w.document.createTextNode(text);
        r.insertNode(tn);
        const after2 = w.document.createRange();
        after2.setStartAfter(tn);
        after2.collapse(true);
        sel.removeAllRanges();
        sel.addRange(after2);
        return true;
      }
    }
    const el = w.document.activeElement;
    if (!el) return false;
    el.textContent = (el.textContent || '') + text;
    return true;
  };

  // chrome stub
  const store = {};
  const storageListeners = [];
  const sent = [];
  w.chrome = {
    storage: {
      local: {
        get: (k, cb) => {
          if (k === null || k === undefined) cb(Object.assign({}, store));
          else if (typeof k === 'string') cb({ [k]: store[k] });
          else { const o = {}; (k || []).forEach(x => { if (x in store) o[x] = store[x]; }); cb(o); }
        },
        set: (obj, cb) => {
          const changes = {};
          Object.keys(obj).forEach(k => {
            changes[k] = { oldValue: store[k], newValue: obj[k] };
            store[k] = obj[k];
          });
          if (cb) cb();
          storageListeners.forEach(fn => { try { fn(changes, 'local'); } catch (e) { /* 忽略 */ } });
        },
        remove: (k, cb) => {
          delete store[k];
          if (cb) cb();
        }
      },
      onChanged: {
        addListener: (fn) => storageListeners.push(fn),
        removeListener: (fn) => {
          const i = storageListeners.indexOf(fn);
          if (i >= 0) storageListeners.splice(i, 1);
        }
      }
    },
    runtime: {
      id: 'pubkit-test',
      lastError: null,
      onMessage: { addListener: () => { } },
      sendMessage: (msg, cb) => {
        sent.push(msg);
        if (msg && msg.type === 'whoAmI') { if (cb) cb({ tabId: tabId }); return; }
        if (msg && msg.type === 'fetchImage') {
          // 假图片：1×1 的 PNG（base64）。
          if (cb) cb({ success: true, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' });
          return;
        }
        if (cb) cb(undefined);
      }
    }
  };
  w.__store = store;
  w.__sent = sent;

  // 假页行为（PAGE_SCRIPT 在 eval 之前读这两个开关）
  w.__noPasteLand = o.pasteLands === false;
  w.__noUploadLand = o.uploadLands === false;
  // 上传成功后**过多久**才长缩略图（毫秒）。0 = change 的同一帧（默认，F2 用的形状）；
  // > 0 = 真机形状（约 3000ms），用来把「固定睡眠把成功上传判成失败」跑出来，见 F3。
  w.__uploadLandAfter = o.uploadLandsAfter || 0;
  w.__flattenNewlines = o.flattenNewlines === true;
  w.eval(PAGE_SCRIPT);

  // 平台脚本（原样 eval，与浏览器同一条 content_scripts 的效果）
  w.eval(read(SRC.fillRules));
  w.eval(read(SRC.adapters));
  w.eval(read(SRC.shell));
  if (platformScript) w.eval(read(platformScript));
  return w;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, label) {
  const limit = Date.now() + (timeoutMs || 8000);
  let last = null;
  while (Date.now() < limit) {
    last = fn();
    if (last) return last;
    await sleep(50);
  }
  return null;
}

function statusOf(w) {
  const el = w.document.querySelector('[data-pubkit-status]');
  return el ? (el.textContent || '').trim() : '';
}
function stateOf(w) {
  const root = w.document.getElementById('pubkit-platform-root');
  return root ? root.getAttribute('data-pubkit-state') : null;
}
function layerOf(w, name) {
  const root = w.document.getElementById('pubkit-platform-root');
  return root ? root.getAttribute('data-pubkit-' + name + '-layer') : null;
}

const XHS_URL = 'https://creator.xiaohongshu.com/publish/publish?target=image';
// /compose/post = **不带正文**的发布页（popup 的「打开发布页」按钮、以及手动模式
// autoInject:false 走的就是它）。带正文的稿件走 Web Intent，由 xIntentUrl 现拼。
const X_URL = 'https://x.com/compose/post';

// X 的 Web Intent URL 由**适配层的真函数** PA.xIntentUrl 现拼（见文件顶部
// 「盲点一的接线」）：text 原样编码、hashtags 只在有话题时加、正文里已有的
// #话题 不重复、去 '#' 去重保序。这里不再放本地副本——副本会让「适配层少拼了
// hashtags」这类回归在内容脚本测试里隐形（已实测：删掉适配层的 hashtags 段，
// t_platform_adapters.js 红 5 条而本文件全绿）。
//
// 假页的 PAGE_SCRIPT 会照这个 URL 自己填发布框，等于把「X 自己的代码预填」
// 这条路也一起测了。

// 给 document.execCommand 包一层计数器。
//
// 为什么 X 的用例条条都要数它：2026-11-15 真机返工之后，content-x.js 对正文
// **一次都不允许写**（程序化写入每条路都能写进 DOM、而 X 发布时用的是另一份内部
// 状态）。所以「execCommand 调用次数 = 0」是 X 的主路径断言，不是附加检查——
// 哪天真有人把 setEditableText / pasteHtml / typeText 加回 fillBody，这里立刻红。
function countExecCommand(w) {
  const real = w.document.execCommand;
  let n = 0;
  w.document.execCommand = function (cmd, ui, val) {
    n++;
    return real.apply(this, arguments);
  };
  return () => n;
}

// X 的产物槽。默认正文用**多段 + 英文混排**——真机探针里出问题的正是这种正文
// （多段 28 字被弄成 41 字、三行 20 字被弄成 26 字），单段纯中文反而不触发。
function xSlot(opts) {
  const o = opts || {};
  return {
    platform: 'x',
    html: o.html == null ? '钩子\n\n正文第一行\n正文第二行' : o.html,
    title: '',
    autoInject: o.autoInject == null ? true : o.autoInject,
    draft: true,
    draftId: o.draftId || 'd-x-1',
    targetTabId: 42,
    writtenAt: 1700000000001,
    plan: o.plan || { tags: [], images: [], notes: [] }
  };
}

// 真机形状的右侧栏「推荐关注」列表：可见、带 role=list、3 个 li[role=listitem]、
// 文字形如「某某@handleFollowClick to Follow handle」，**位置在话题联想列表之前**
// （真机上它就是页面上第一个这样的列表）。
const X_SIDEBAR = [
  '  <aside class="sidebar">',
  '    <ul role="list" class="css-g5y9jx">',
  '      <li role="listitem">示例用户@demo_userFollowClick to Follow demo_user</li>',
  '      <li role="listitem">BBC News 中文@bbcchineseFollowClick to Follow bbcchinese</li>',
  '      <li role="listitem">蔡英文 Tsai Ing-wen@iingwenFollowClick to Follow iingwen</li>',
  '    </ul>',
  '  </aside>'
].join('\n');
const X_HTML_SIDEBAR = X_HTML.replace(
  '  <div data-testid="tweetTextarea_0">',
  X_SIDEBAR + '\n  <div data-testid="tweetTextarea_0">'
);

// 一个会命中 L1（class 带 suggest）但内容跟话题无关的错容器。
const X_HTML_DECOY = X_HTML.replace(
  '  <div id="x-suggest"',
  '  <div class="suggest-list"><ul><li>推荐关注</li><li>趋势</li></ul></div>\n  <div id="x-suggest"'
);

// ── 用例 F 用的假页：媒体区里**先就有一张图** ──────────────
//
// 为什么必须「先有一张」：`out.ok = thumbs.count >= files.length` 这个绝对计数
// 判据，在空发布框上碰巧不出错（空框三层都是 0），但框里已经有图时必然假成功
// ——用户自己的草稿、或同一份槽填了两次。所以基线必须是 1，让「新图没进去」
// 和「新图进去了」在计数上可区分。
const X_HTML_HASIMG = X_HTML.replace(
  '    <div class="media-preview-list"></div>',
  '    <div class="media-preview-list">'
  + '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==">'
  + '</div>'
);

// ── 用例 G 用的假页：两个 fileInput，各自坐在一个 [role="dialog"] 里 ──
//
// 形状照真机（2026-11-15 只读观测）：`https://x.com/compose/post` 上有两个
// `input[data-testid="fileInput"]`，accept 一样、都 multiple、box 都 0×0、
// `shell.isVisible` 对两个都返回 true。它们分属两个 dialog：
//   · dialog A：box [0,0,1282,0]——高度 0，背后那条内联发布框；
//   · dialog B：box [341,38,600,289]——真正的发布框。
// 今天 `document.querySelector` 取文档顺序第一个，恰好是 dialog B 里那个——
// **靠运气对的**。data-probe 是为了在断言里区分这两个 input。
const X_HTML_TWO_FILES = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>x compose</title></head><body>',
  '<div class="compose-root">',
  '  <div data-testid="tweetTextarea_0">',
  '    <div id="x-body" class="public-DraftEditor-content" contenteditable="true" role="textbox"></div>',
  '  </div>',
  '  <div role="dialog" data-probe-dialog="A" style="width:1282px;height:0">',
  '    <input data-probe="A" data-testid="fileInput" type="file" accept="image/*" multiple>',
  '  </div>',
  '  <div role="dialog" data-probe-dialog="B" style="width:600px;height:289px">',
  '    <input data-probe="B" data-testid="fileInput" type="file" accept="image/*" multiple>',
  '  </div>',
  '  <button id="x-publish" data-testid="tweetButton" type="button">Post</button>',
  '</div></body></html>'
].join('\n');

// jsdom 没有布局引擎，getBoundingClientRect 恒为 0×0——所以两个 dialog 的尺寸
// 只能逐个元素覆写这个方法（jsdom 支持给单个元素赋值，盖掉原型上的）。
// 真机上 dialog A 高度 0 而 shell.isVisible 仍判它可见，这就是 L1 不能拿
// isVisible 当门的原因。
function stubRect(el, width, height) {
  el.getBoundingClientRect = function () {
    return {
      width: width, height: height, top: 0, left: 0,
      right: width, bottom: height, x: 0, y: 0
    };
  };
  return el;
}

function xhsSlot(opts) {
  const o = opts || {};
  return {
    platform: 'xhs',
    html: o.html == null ? '第一段正文\n第二段正文' : o.html,
    title: o.title == null ? '标题' : o.title,
    autoInject: o.autoInject == null ? true : o.autoInject,
    draft: true,
    draftId: o.draftId || 'd-xhs-1',
    targetTabId: 42,
    writtenAt: 1700000000000,
    plan: o.plan || {
      tags: ['日常'],
      images: [{ url: 'https://creator.xiaohongshu.com/img/one.png' }],
      notes: []
    }
  };
}

// 真机形状的话题 chip（2026-11-22 从 bundle / 真机 DOM 钉死）：
//   <a class="tiptap-topic" data-topic='{"id":…,"name":"日常",…}'>#日常
//     <span class="content-hide">[话题]#</span></a>
// data-topic 必须是合法 JSON；测试里用这个函数造，避免各处手拼引号。
function xhsChipHtml(name, id) {
  const topicId = id || ('t-' + name);
  const data = JSON.stringify({
    id: topicId,
    name: name,
    link: 'https://www.xiaohongshu.com/topic/' + topicId,
    value: name
  });
  return '<a class="tiptap-topic" data-topic=\'' + data.replace(/'/g, '&#39;') + '\'>'
    + '#' + name + '<span class="content-hide">[话题]#</span></a>';
}

// 填入结果里混着假页在「点话题」时推的 {fake:'topic-click'}，取最后一条真结果。
function lastFillResult(w) {
  const list = (w.__pubkitXhs && w.__pubkitXhs.results) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] && typeof list[i].ok === 'boolean') return list[i];
  }
  return null;
}

(async () => {
  // ══════════════════════════════════════════════════════
  // ① 小红书：标题 / 正文 / 图片 / 话题 全部落值，且发布键一次没点
  // ══════════════════════════════════════════════════════
  {
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    const key = 'mp_injector_pending:42';
    w.chrome.storage.local.set({ [key]: xhsSlot({}) });

    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 12000);
    H.checkTrue('xhs：面板显示「已填好，待发布」', !!ready);
    H.check('xhs：面板状态属性 = ok', stateOf(w), 'ok');

    const titleEl = w.document.getElementById('xhs-title');
    H.check('xhs：标题落进标题框', titleEl.value, '标题');

    const bodyEl = w.document.getElementById('xhs-body');
    const bodyText = (bodyEl.textContent || '').replace(/\s+$/, '');
    H.checkTrue('xhs：正文落进 contenteditable（第一段）', bodyText.indexOf('第一段正文') >= 0, bodyText);
    H.checkTrue('xhs：正文落进 contenteditable（第二段）', bodyText.indexOf('第二段正文') >= 0, bodyText);
    H.checkTrue('xhs：正文里没有 HTML 标签残留（纯文本化）', bodyText.indexOf('<') < 0, bodyText);

    // 话题：必须落成**真实 chip**（a.tiptap-topic[data-topic]），不是正文里
    // 一串 #日常 纯文本。旧测试接受 `bodyText.indexOf('#日常')`，正是假成功的
    // 遮羞布——旧实现从不点话题面板，只把 `#日常 ` 写成普通文字也判成功。
    const chips = bodyEl.querySelectorAll('a.tiptap-topic[data-topic]');
    H.check('xhs：正文里有 1 个真实话题 chip', chips.length, 1);
    let chipName = null;
    try {
      chipName = chips.length ? JSON.parse(chips[0].getAttribute('data-topic')).name : null;
    } catch (e) { chipName = null; }
    H.check('xhs：chip 的 data-topic.name = 日常', chipName, '日常');
    H.check('xhs：正文里 #日常 只出现一次（没有追加成两串）',
      (bodyText.match(/#日常/g) || []).length, 1);
    H.check('xhs：@ 用户列表一次都没被点（L3 陷阱）', w.__xhsUserSuggestClicks, 0);
    H.check('xhs：话题面板恰好点中 1 次', w.__xhsTopicClicks, 1);
    const fillRes = lastFillResult(w) || {};
    H.checkTrue('xhs：话题 1/1 落成（detail 写出计数）',
      String(fillRes.detail || '').indexOf('话题 1/1 个') >= 0, fillRes.detail);

    const imgs = w.document.querySelectorAll('.upload-preview-list img').length;
    H.check('xhs：图片进了上传区（缩略图 1 张）', imgs, 1);

    // 红线：发布键一次都没点
    H.check('xhs：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);

    // 选择器分层自解释
    H.check('xhs：标题命中「语义·标题输入框」层', layerOf(w, 'title'), '语义·标题输入框');
    H.check('xhs：正文命中「语义·contenteditable 正文区」层', layerOf(w, 'body'), '语义·contenteditable 正文区');
    H.check('xhs：文件输入命中「语义·图片文件输入」层', layerOf(w, 'file'), '语义·图片文件输入');

    // 回执
    const receipt = w.__sent.filter(m => m && m.type === 'draftResult');
    H.check('xhs：给 SW 回报了一条填入结果', receipt.length, 1);
    H.check('xhs：回执 ok=true', receipt.length ? receipt[0].payload.ok : null, true);

    // 幂等：同一份槽再投一次 → 不再填（正文不会出现第二份）
    const before = w.__pubkitXhs.results.length;
    w.chrome.storage.local.set({ [key]: xhsSlot({}) });
    await sleep(400);
    H.check('xhs：同一槽重复到达不重复填（幂等）', w.__pubkitXhs.results.length, before);
    const bodyAfter = (w.document.getElementById('xhs-body').textContent || '').replace(/\s+$/, '');
    H.check('xhs：幂等后正文没有变成两份', bodyAfter, bodyText);
  }

  // ══════════════════════════════════════════════════════
  // ② 小红书：标题超 20 字 → 截断且**写进 notes**（不静默）
  // ══════════════════════════════════════════════════════
  {
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    const longTitle = '标'.repeat(25);
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xhsSlot({ title: longTitle, plan: { tags: [], images: [], notes: [] } })
    });
    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 12000);
    H.checkTrue('xhs：超长标题也能填完', !!ready);
    const titleEl = w.document.getElementById('xhs-title');
    H.check('xhs：标题被截断到 20 字', titleEl.value.length, 20);
    H.check('xhs：截断后标题 = 原标题前 20 字', titleEl.value, longTitle.slice(0, 20));
    const detail = (w.document.querySelector('[data-pubkit-detail]') || {}).textContent || '';
    H.checkTrue('xhs：截断写进了面板详情（不是静默截断）', detail.indexOf('截断') >= 0, detail);
  }

  // ══════════════════════════════════════════════════════
  // ③ 小红书话题（2026-11-22 复核）：只认真实 chip，不认纯文本
  //
  // 旧实现的假成功：正文里出现 `#tag` 文本就算话题已落（下拉一次都没点）。
  // 这里直接调 applyTopics / hasTopic / findSuggestion 做定点回归——走完整条
  // storage 管线时正文会被 setEditableText 重写，塞不进「预先存在的 chip」。
  // ══════════════════════════════════════════════════════
  {
    // ③-a 已有真实 chip → 不重复追加；缺的 tag 进 missing，不点 @ 列表。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    const body = w.document.getElementById('xhs-body');
    body.innerHTML = '正文里已经有 ' + xhsChipHtml('甲', 't-jia');
    const res = await w.__pubkitXhsApi.applyTopics(
      w, body, body.textContent || '', ['甲', '乙', '甲']);
    H.check('xhs：已有真实 chip 的话题不重复追加（chip 仍 1 个）',
      body.querySelectorAll('a.tiptap-topic[data-topic]').length, 1);
    H.check('xhs：正文里 #甲 只出现一次', (body.textContent.match(/#甲/g) || []).length, 1);
    H.checkTrue('xhs：已存在的 #甲 算 applied', res.applied.indexOf('甲') >= 0,
      JSON.stringify(res));
    H.checkTrue('xhs：缺的 #乙 进 missing（面板没有匹配项，不点）',
      res.missing.indexOf('乙') >= 0, JSON.stringify(res));
    H.check('xhs：@ 用户列表一次都没点', w.__xhsUserSuggestClicks, 0);
    H.check('xhs：话题面板一次都没点（没有匹配项）', w.__xhsTopicClicks, 0);
    H.checkTrue('xhs：notes 说清 #乙 没落成、正文留了纯文本',
      (res.notes || []).join('｜').indexOf('话题「乙」未落成话题，正文里留了纯文本 #乙') >= 0,
      (res.notes || []).join('｜'));
  }

  {
    // ③-b hasTopic 只认真实 chip：纯文本 / @ 节点 / 大小写不符都不算。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    const api = w.__pubkitXhsApi;
    const body = w.document.getElementById('xhs-body');

    body.textContent = '正文只有纯文本 #日常';
    H.check('xhs：正文只有纯文本 #日常 → hasTopic=false（旧实现会误判）',
      api.hasTopic(body, body.textContent, '日常'), false);

    body.innerHTML = '正文 ' + xhsChipHtml('日常', 't-1');
    H.check('xhs：真实 chip → hasTopic=true', api.hasTopic(body, body.textContent, '日常'), true);
    H.check('xhs：chip 的 name 精确匹配（大小写原样，不做 lower-case）',
      api.hasTopic(body, body.textContent, '日常'), true);

    body.innerHTML = '正文 ' + xhsChipHtml('Daily', 't-2');
    H.check('xhs：大小写不同不算同一话题（Daily ≠ daily）',
      api.hasTopic(body, body.textContent, 'daily'), false);
    H.check('xhs：大小写相同才算（Daily = Daily）',
      api.hasTopic(body, body.textContent, 'Daily'), true);

    // @ 提及是另一种原子节点（a.tiptap-at[data-user]），绝不算话题。
    body.innerHTML = '正文 <a class="tiptap-at" data-user=\'{"name":"日常"}\'>@日常</a>';
    H.check('xhs：@ 提及节点不算话题（data-user ≠ data-topic）',
      api.hasTopic(body, body.textContent, '日常'), false);
  }

  {
    // ③-c findSuggestion：没有匹配项绝不点第一个；@ 用户列表整块跳过；
    // 尾空格会关面板（allowSpaces:false）。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    const api = w.__pubkitXhsApi;
    const body = w.document.getElementById('xhs-body');
    const panel = w.document.getElementById('xhs-topic-suggest');
    const dailyItem = w.document.querySelector(
      '#xhs-topic-suggest li.topic-item[data-topic-name="日常"]');

    // 面板没开、@ 用户列表常驻可见 → 必须返回 null（旧实现会返回 @ 列表第一项）。
    H.check('xhs：面板没开时 findSuggestion=null（绝不点 @ 用户列表）',
      api.findSuggestion(w.document, '日常'), null);

    // 带尾空格：面板不弹（allowSpaces:false），findSuggestion 仍然 null。
    body.textContent = '正文 #日常 ';
    body.dispatchEvent(new w.Event('input', { bubbles: true }));
    H.check('xhs：尾空格时话题面板不弹（allowSpaces:false）', panel.hidden, true);
    H.check('xhs：尾空格时 findSuggestion=null', api.findSuggestion(w.document, '日常'), null);
    dailyItem.click();
    H.check('xhs：面板隐藏时点条目不算数（带尾空格不点）', w.__xhsTopicClicks, 0);
    H.check('xhs：带尾空格时正文没有 chip',
      body.querySelectorAll('a.tiptap-topic[data-topic]').length, 0);

    // 去掉尾空格：面板弹出，匹配项返回；点它才落成 chip。
    body.textContent = '正文 #日常';
    body.dispatchEvent(new w.Event('input', { bubbles: true }));
    H.check('xhs：无尾空格时话题面板弹出', panel.hidden, false);
    const hit = api.findSuggestion(w.document, '日常');
    H.checkTrue('xhs：无尾空格时找到匹配条目（不是 @ 列表）',
      !!hit && hit.item === dailyItem, hit && hit.item ? hit.item.outerHTML : null);
    H.check('xhs：返回的 name 已归一化（去掉 # 和「1.2万人浏览」）',
      hit && hit.name, '日常');
    H.check('xhs：返回的 data 能读到（data-topic-name）',
      hit && hit.data && hit.data.topicName, '日常');
    dailyItem.click();
    H.check('xhs：无尾空格时点匹配条目落成 chip', w.__xhsTopicClicks, 1);
    H.check('xhs：落成的 chip 名 = 日常', (function () {
      const a = body.querySelector('a.tiptap-topic[data-topic]');
      try { return a ? JSON.parse(a.getAttribute('data-topic')).name : null; } catch (e) { return null; }
    })(), '日常');

    // 面板开了但只有不匹配项：'日常' 不能误配 '日常穿搭'（前缀边界）。
    w.__xhsTopicNoMatch = true;
    body.textContent = '正文 #日常';
    body.dispatchEvent(new w.Event('input', { bubbles: true }));
    H.check('xhs：不匹配模式下 findSuggestion(日常)=null（日常穿搭 ≠ 日常）',
      api.findSuggestion(w.document, '日常'), null);
    const hit2 = api.findSuggestion(w.document, '日常穿搭');
    H.checkTrue('xhs：完全等于「日常穿搭」时才匹配', !!hit2 && hit2.name === '日常穿搭',
      hit2 && hit2.name);
    w.__xhsTopicNoMatch = false;
  }

  {
    // ③-d 完整管线：面板只显示不匹配项 → 不点击、missing、ok 不为 true。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    w.__xhsTopicNoMatch = true;
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xhsSlot({ draftId: 'd-xhs-nomatch' })
    });
    const done = await waitFor(() => lastFillResult(w) ? true : null, 15000);
    H.checkTrue('xhs：不匹配面板也能跑完填入流程', !!done, statusOf(w));
    const res = lastFillResult(w) || {};
    const body = w.document.getElementById('xhs-body');
    H.check('xhs：不匹配面板 → 话题面板一次没点', w.__xhsTopicClicks, 0);
    H.check('xhs：不匹配面板 → @ 用户列表一次没点', w.__xhsUserSuggestClicks, 0);
    H.check('xhs：不匹配面板 → 没有 chip',
      body.querySelectorAll('a.tiptap-topic[data-topic]').length, 0);
    H.checkTrue('xhs：不匹配面板 → 正文里留着纯文本 #日常',
      (body.textContent || '').indexOf('#日常') >= 0, body.textContent);
    H.check('xhs：不匹配面板 → 回执 ok=false（不放宽判据）', res.ok, false);
    H.checkTrue('xhs：notes 说清未落成话题 + 纯文本留下',
      (res.notes || []).join('｜').indexOf('话题「日常」未落成话题，正文里留了纯文本 #日常') >= 0,
      (res.notes || []).join('｜'));
    const receipt = w.__sent.filter(m => m && m.type === 'draftResult');
    H.check('xhs：不匹配面板 → 回执 ok=false', receipt.length ? receipt[0].payload.ok : null, false);
    H.check('xhs：不匹配面板 → 发布键一次没点', w.__publishClicks, 0);
  }

  {
    // ③-e 面板不出现（从 DOM 里摘掉）→ 不点击、missing、纯文本保留。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    const panel = w.document.getElementById('xhs-topic-suggest');
    panel.parentNode.removeChild(panel);
    const body = w.document.getElementById('xhs-body');
    body.textContent = '正文';
    const res = await w.__pubkitXhsApi.applyTopics(w, body, '正文', ['日常']);
    H.check('xhs：面板不出现 → 不点击', w.__xhsTopicClicks, 0);
    H.check('xhs：面板不出现 → @ 用户列表一次没点', w.__xhsUserSuggestClicks, 0);
    H.checkTrue('xhs：面板不出现 → missing 含日常', res.missing.indexOf('日常') >= 0,
      JSON.stringify(res));
    H.check('xhs：面板不出现 → 没有 chip',
      body.querySelectorAll('a.tiptap-topic[data-topic]').length, 0);
    H.checkTrue('xhs：面板不出现 → 正文末尾留着纯文本 #日常',
      /#日常$/.test(body.textContent || ''), body.textContent);
    H.checkTrue('xhs：面板不出现 → notes 说清纯文本残留',
      (res.notes || []).join('｜').indexOf('未落成话题，正文里留了纯文本') >= 0,
      (res.notes || []).join('｜'));
  }

  {
    // ③-f 平台上限（10 个）与命名预检：超出的 / 不合法的都不追加。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    const body = w.document.getElementById('xhs-body');
    body.textContent = '正文';
    const bad = [];
    for (let i = 0; i < 9; i++) bad.push('bad@' + i);   // 含 @ → 预检失败
    bad.push('话'.repeat(11));                          // 33 字节 > 30 → 预检失败
    bad.push('日常');                                    // 第 11 个 → 超上限，不处理
    const res = await w.__pubkitXhsApi.applyTopics(w, body, '正文', bad);
    const notes = (res.notes || []).join('｜');
    H.check('xhs：超过 10 个话题 → 只处理前 10 个，其余进 missing',
      res.missing.length, 11);
    H.checkTrue('xhs：notes 说明超过平台上限', notes.indexOf('话题超过小红书上限（10 个）') >= 0, notes);
    H.checkTrue('xhs：notes 说明命名预检失败', notes.indexOf('不符合平台命名限制') >= 0, notes);
    H.check('xhs：预检失败 / 超上限都不往正文追加', body.textContent, '正文');
    H.check('xhs：预检失败不点话题面板', w.__xhsTopicClicks, 0);
    H.check('xhs：预检失败不点 @ 用户列表', w.__xhsUserSuggestClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ④ X1：Web Intent 预填成功 → 只校验、**一次都不写**，发布键一次没点
  //
  // 2026-11-15 真机返工之后 X 的主路径：正文由 **X 自己的代码**从
  // `https://x.com/intent/post?text=…&hashtags=…` 填进发布框（假页的 PAGE_SCRIPT
  // 照真机行为造假：读 URL → 填框 → 末尾补一个尾空格），content-x.js 只回答
  // 「框里是不是已经是这篇正文」。程序化写入 DraftJS 整条路径已删——真机上每条路
  // 都能写进 DOM，而 X 点发布时用的是另一份内部状态（见 content-x.js 的 fillBody）。
  // ══════════════════════════════════════════════════════
  {
    const html = '钩子\n\n正文第一行\n正文第二行';
    const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
    // 先证明假页真的照 intent 填了框——否则后面全是空转。
    H.check('x：假页照 Web Intent 填了发布框（含 X 补的尾空格）',
      w.__prefilled, html);
    const execCalls = countExecCommand(w);

    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({ html: html, draftId: 'd-x-intent-ok' })
    });

    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 12000);
    H.checkTrue('x：面板显示「已填好，待发布」', !!ready);

    const bodyEl = w.document.getElementById('x-body');
    const bodyText = (bodyEl.textContent || '');
    H.checkTrue('x：预填正文在 composer 里（首行=折进来的标题）', bodyText.indexOf('钩子') >= 0, bodyText);
    H.checkTrue('x：预填正文在 composer 里（正文行）', bodyText.indexOf('正文第一行') >= 0, bodyText);
    H.checkTrue('x：预填正文在 composer 里（换行保留）', bodyText.indexOf('正文第二行') >= 0, bodyText);
    H.checkTrue('x：正文里没有 HTML 标签残留（纯文本化）', bodyText.indexOf('<') < 0, bodyText);

    const res = w.__pubkitX.results[0] || {};
    H.check('x：ok=true', res.ok, true);
    H.check('x：路径 = x:intent（X 自己预填，插件没写）', res.path, 'x:intent');
    H.checkTrue('x：面板详情写「正文来源 X 的 Web Intent 预填」',
      String(res.detail || '').indexOf('正文来源 X 的 Web Intent 预填') >= 0, res.detail);
    H.checkTrue('x：needsManual 没有置位', !res.needsManual, res.needsManual);

    // 红线中的红线：**一次 execCommand 都不调用**（不写 DraftJS）。
    H.check('x：execCommand 调用次数 = 0（绝不写 X 的编辑器）', execCalls(), 0);
    H.check('x：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
    H.check('x：正文命中层 = 语义·composer 可编辑框', layerOf(w, 'body'), '语义·composer 可编辑框');
    H.check('x：文件输入命中层 = 语义·图片文件输入', layerOf(w, 'file'), '语义·图片文件输入');

    const receipt = w.__sent.filter(m => m && m.type === 'draftResult');
    H.check('x：给 SW 回报了一条填入结果', receipt.length, 1);
    H.check('x：回执 ok=true', receipt.length ? receipt[0].payload.ok : null, true);
  }

  // ══════════════════════════════════════════════════════
  // ④-b X3：预填成功 + 带图片 → 图片照常上传（图片机制不返工）
  //
  // 图片上传**不在这次返工范围里**：2026-11-15 真机验证过 intent 预填页上
  // 「页面侧 new DataTransfer() → input.files = dt.files → dispatch change」
  // 这套插件自己的机制可用（setOk:true、缩略图命中 L3 `img[src^="blob:"]`、
  // `aria-label="Remove media"` 能移除）。增量判据由 F1/F2 单独钉。
  // ══════════════════════════════════════════════════════
  {
    const html = '钩子\n\n正文第一行\n正文第二行';
    const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
    const execCalls = countExecCommand(w);
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({
        html: html, draftId: 'd-x-intent-img',
        plan: { tags: [], images: [{ url: 'https://x.com/img/one.png' }], notes: [] }
      })
    });
    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 12000);
    H.checkTrue('x：预填 + 图片也能填好', !!ready);
    H.check('x：图片进了媒体区（缩略图 1 张）',
      w.document.querySelectorAll('.media-preview-list img').length, 1);
    H.check('x：带图片也一样零 execCommand', execCalls(), 0);
    H.check('x：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ⑤ X：正文超 280 字 → **不截断**，面板明确提示
  //
  // intent URL 里的 text 同样原样放（适配层不截断，见 xIntentUrl 的注释）：
  // 截了会让回读失配，面板报一个与实情不符的「没有预填成功」。
  // ══════════════════════════════════════════════════════
  {
    const long = '长'.repeat(300);
    // 超长稿在真机上走的也是 intent 页：X 预填全文，然后自己的字数环报超限。
    const w = makeEnv(X_HTML, PA.xIntentUrl(long), 42, SRC.x);
    const execCalls = countExecCommand(w);
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({ html: long, draftId: 'd-x-intent-long' })
    });
    const ready = await waitFor(() => statusOf(w).indexOf('超长') >= 0 ? true : null, 12000);
    H.checkTrue('x：超长时面板提示「超长，需你精简或拆条」', !!ready);
    H.check('x：超长提示文案', statusOf(w), '超长，需你精简或拆条');
    const bodyText = (w.document.getElementById('x-body').textContent || '');
    H.check('x：超长正文被原样填入（没有静默截断）', bodyText.trim().length, 300);
    H.check('x：超长时同样零 execCommand', execCalls(), 0);
    H.check('x：超长时发布键依然一次没点', w.__publishClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ⑩ X2：预填失败（发布框是空的）→ 明确失败 + 请用户手动粘贴
  //
  // 两种真实形态分开测：
  //   · /compose/post 且框空 = 手动模式（autoInject:false）——SW 那一档故意不把
  //     正文塞进 URL（「只画预览卡、等用户点一键填入」的语义不能破）；
  //   · /intent/post 但 X 没填上 = 平台侧变了 / 预填被拒。
  // 两种都不允许退回硬写（真机实测硬写能进 DOM、进不了 X 的内部状态）。
  // ══════════════════════════════════════════════════════
  {
    const w = makeEnv(X_HTML, X_URL, 42, SRC.x);
    const execCalls = countExecCommand(w);
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({
        html: '钩子\n\n正文第一行\n正文第二行', draftId: 'd-x-manual-empty'
      })
    });
    const ready = await waitFor(() => (statusOf(w) === '待你手动粘贴正文') ? true : null, 12000);
    H.checkTrue('x：预填失败时面板说「待你手动粘贴正文」（不说重试）', !!ready);
    const res = w.__pubkitX.results[0] || {};
    H.check('x：ok=false', res.ok, false);
    H.checkTrue('x：needsManual 置位', res.needsManual === true, res.needsManual);
    H.checkTrue('x：detail 说「没有预填成功」',
      String(res.detail || '').indexOf('没有预填成功') >= 0, res.detail);
    H.checkTrue('x：detail 让用户「手动」粘贴',
      String(res.detail || '').indexOf('手动') >= 0, res.detail);
    H.checkTrue('x：detail 报出期望/实际字数（期望 15 字，实际 0 字）',
      String(res.detail || '').indexOf('期望 15 字，实际 0 字') >= 0, res.detail);
    H.checkTrue('x：detail 说明为什么插件不自己写（另一份内部状态）',
      String(res.detail || '').indexOf('另一份内部状态') >= 0, res.detail);
    // 关键：失败也**一次都不写**。
    H.check('x：预填失败也零 execCommand（不硬写编辑器）', execCalls(), 0);
    H.check('x：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
    H.check('x：正文框还是空的（没有假成功）',
      (w.document.getElementById('x-body').textContent || ''), '');
    const receipt = w.__sent.filter(m => m && m.type === 'draftResult');
    H.check('x：回执 ok=false', receipt.length ? receipt[0].payload.ok : null, false);
  }

  // ══════════════════════════════════════════════════════
  // ⑩-b X2b：intent 页但 X 没填上 → 同样明确失败（等一轮预填之后）
  //
  // 裸 /intent/post（不带 ?text=）就是「X 承诺要预填却没填」的形态。
  // 注意 fillBody **只在 intent 页上轮询等待**（非 intent 页立即失败、不空等）——
  // 这条时序也在这里被钉住。
  // ══════════════════════════════════════════════════════
  {
    const w = makeEnv(X_HTML, 'https://x.com/intent/post', 42, SRC.x);
    const execCalls = countExecCommand(w);
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({ draftId: 'd-x-intent-empty' })
    });
    const ready = await waitFor(() => (statusOf(w) === '待你手动粘贴正文') ? true : null, 12000);
    H.checkTrue('x：intent 页没预填 → 面板说「待你手动粘贴正文」', !!ready);
    const res = w.__pubkitX.results[0] || {};
    H.check('x：ok=false', res.ok, false);
    H.check('x：路径是空的（没有 intent 也没有 execCommand）', res.path, '');
    H.check('x：轮询等预填也零 execCommand', execCalls(), 0);
    H.check('x：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ⑩-c X1b：compose 页上框里**本来就已经**是这篇正文 → 零写入成功，
  // 但路径名要说实话（不是 intent 预填的）
  //
  // 真实形态：手动模式下用户自己先粘了一遍，再点「一键填入」。
  // ══════════════════════════════════════════════════════
  {
    const html = '钩子\n\n正文第一行\n正文第二行';
    const w = makeEnv(X_HTML, X_URL, 42, SRC.x);
    w.document.getElementById('x-body').textContent = html;
    const execCalls = countExecCommand(w);
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({ html: html, draftId: 'd-x-prefilled' })
    });
    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 12000);
    H.checkTrue('x：框里已是这篇正文 → 填好', !!ready);
    const res = w.__pubkitX.results[0] || {};
    H.check('x：路径 = x:prefilled（不是 intent，但同样零写入）', res.path, 'x:prefilled');
    H.check('x：零 execCommand', execCalls(), 0);
    H.check('x：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ⑫ X4：话题只做校验、不点击任何东西
  //
  // X 的话题现在由 intent URL 的 hashtags 参数交给 **X 自己**追加（真机实测：
  // 发布框末尾出现 `#科技 #AI `），所以 applyTopics 不再往正文里写 #tag、
  // 也不再点联想下拉。侧栏「推荐关注」列表仍在（真机上它在空发布框上就命中
  // 宽松选择器），点击计数必须是 0——点错一个列表项可能导航走、可能点到 Follow。
  // ══════════════════════════════════════════════════════
  {
    const html = '钩子\n\n正文第一行';
    const w = makeEnv(X_HTML_SIDEBAR, PA.xIntentUrl(html, ['科技']), 42, SRC.x);
    let sidebarClicks = 0;
    Array.prototype.forEach.call(w.document.querySelectorAll('ul[role="list"] li'), (li) => {
      li.addEventListener('click', () => { sidebarClicks++; });
    });
    // 闸门本身还在（将来 X 真加了联想下拉还用得上），只是主路径不再调它。
    const shell = w.__PubKitPlatform;
    const before = shell.pickLayered(w.__pubkitXApi.SUGGEST_LAYERS, w.document);
    H.check('x：SUGGEST_LAYERS 解析不到侧栏「推荐关注」列表', before, null);
    H.check('x：SUGGEST_LAYERS 只剩两层（结构兜底层已删）',
      w.__pubkitXApi.SUGGEST_LAYERS.length, 2);
    H.checkTrue('x：hashtags 参数被 X 追加进了正文',
      (w.document.getElementById('x-body').textContent || '').indexOf('#科技') >= 0,
      w.document.getElementById('x-body').textContent);

    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({
        html: html, draftId: 'd-x-sidebar', plan: { tags: ['科技'], images: [], notes: [] }
      })
    });
    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 12000);
    H.checkTrue('x：页面上有侧栏列表也能填好', !!ready);

    H.check('x：侧栏「推荐关注」3 个 li 一个都没被点', sidebarClicks, 0);
    H.check('x：findSuggestion 仍然返回 null（没有可点的候选）',
      w.__pubkitXApi.findSuggestion(w.document, '科技'), null);
    const res = w.__pubkitX.results[0] || {};
    const notes = (res.notes || []).join('｜');
    H.checkTrue('x：不误报「话题没有出现在发布框里」',
      notes.indexOf('没有出现在发布框里') < 0, notes);
    H.checkTrue('x：面板详情写「话题 1/1 个」（记为 applied）',
      String(res.detail || '').indexOf('话题 1/1 个') >= 0, res.detail);
    H.checkTrue('x：正文里留下 #科技（X 的 hashtag 自动成链）',
      (w.document.getElementById('x-body').textContent || '').indexOf('#科技') >= 0,
      w.document.getElementById('x-body').textContent);
    H.check('x：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ⑫-b X4b：话题没进框 → 进 notes，且**不点任何东西**去补
  //
  // 反方向防「反正永远算 applied」：hashtags 参数没带这个话题时
  // （作者没在正文里写、适配层也没传），校验必须报 missing。
  // ══════════════════════════════════════════════════════
  {
    const html = '钩子\n\n正文第一行';
    const w = makeEnv(X_HTML_SIDEBAR, PA.xIntentUrl(html), 42, SRC.x);
    let sidebarClicks = 0;
    Array.prototype.forEach.call(w.document.querySelectorAll('ul[role="list"] li'), (li) => {
      li.addEventListener('click', () => { sidebarClicks++; });
    });
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({
        html: html, draftId: 'd-x-topic-missing',
        plan: { tags: ['科技'], images: [], notes: [] }
      })
    });
    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 12000);
    H.checkTrue('x：话题没进框也照样填好（话题缺失只进 notes）', !!ready);
    const res = w.__pubkitX.results[0] || {};
    H.checkTrue('x：notes 点名没出现的话题',
      (res.notes || []).join('｜').indexOf('以下话题没有出现在发布框里（Web Intent 的 hashtags 参数应该带上它们）：科技') >= 0,
      (res.notes || []).join('｜'));
    H.checkTrue('x：面板详情写「话题 0/1 个」',
      String(res.detail || '').indexOf('话题 0/1 个') >= 0, res.detail);
    H.check('x：侧栏列表一个都没被点（不点候选去补话题）', sidebarClicks, 0);
    H.check('x：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ⑬ X：联想下拉命中错容器时，文字不匹配就不点（第二道闸）
  //
  // 删掉结构兜底层只是关掉了「零区分度」的那一层；将来 X 真加了联想下拉、
  // 或者语义层漂到侧栏/趋势上，靠的就是 findSuggestion 里这道文字核对。
  // 规则刻意保守：项文字以话题开头或完全相等才算匹配；反方向（项 '#AI' 对上
  // 话题 '#AIGC'）一概不点。
  // ══════════════════════════════════════════════════════
  {
    const w = makeEnv(X_HTML_DECOY, X_URL, 42, SRC.x);
    let decoyClicks = 0;
    Array.prototype.forEach.call(w.document.querySelectorAll('.suggest-list li'), (li) => {
      li.addEventListener('click', () => { decoyClicks++; });
    });
    const shell = w.__PubKitPlatform;
    // 先证明 L1 命中的确实是那个错容器——否则后面的「返回 null」是空转的。
    const hit = shell.pickLayered(w.__pubkitXApi.SUGGEST_LAYERS, w.document);
    H.checkTrue('x：L1 命中的是那个错容器（保证用例不是空转）',
      !!hit && String(hit.el.className).indexOf('suggest-list') >= 0,
      hit ? hit.el.className : null);
    H.check('x：文字对不上话题 → findSuggestion 返回 null',
      w.__pubkitXApi.findSuggestion(w.document, '科技'), null);

    // 反方向不能命中：项 '#AI' 不因为话题是 '#AIGC' 就被点。
    const aiEl = w.document.querySelector('.suggest-list li');
    aiEl.textContent = '#AI';
    H.check('x：项 #AI 对不上话题 AIGC（反方向一概不点）',
      w.__pubkitXApi.findSuggestion(w.document, 'AIGC'), null);
    H.checkTrue('x：项 #AI 对得上话题 AI（前缀联想要放过）',
      w.__pubkitXApi.findSuggestion(w.document, 'AI') === aiEl);

    // 话题已经在正文里 → intent 的 hashtags 参数不该再带它（适配层
    // xHashtagParam 的规则），框里就是纯正文，applyTopics 靠 hasTopic 认它。
    const html = '钩子\n\n正文第一行 #科技';
    const w2 = makeEnv(X_HTML_DECOY, PA.xIntentUrl(html), 42, SRC.x);
    w2.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({
        html: html, draftId: 'd-x-decoy', plan: { tags: ['科技'], images: [], notes: [] }
      })
    });
    const ready = await waitFor(() => (statusOf(w2) === '已填好，待发布') ? true : null, 12000);
    H.checkTrue('x：联想下拉是错的也能填好', !!ready);
    H.check('x：错容器里的项一个都没被点', decoyClicks, 0);
    const res = w2.__pubkitX.results[0] || {};
    H.checkTrue('x：不误报「话题没有出现在发布框里」',
      (res.notes || []).join('｜').indexOf('没有出现在发布框里') < 0);
    H.check('x：发布按钮点击计数 = 0（绝不代发）', w2.__publishClicks, 0);
  }
  // ══════════════════════════════════════════════════════
  // ⑮ X：图片增量判据——框里已有图时，新图没进去必须报失败
  //
  // 绝对计数（`count >= files.length`）在空框上碰巧不出错，但框里已经有图时
  // **必然假成功**：基线早就 >= files.length，传没传进去都报「已填好」。
  // 真机上 X 的缩略图只有 blob/data 一层能计数（L3 `img[src^="blob:"]`，X 用哈希
  // 类名，L1/L2 恒 0），而用户草稿/重复填同一份槽都会让基线非 0。
  // F1/F2/F3 三个用例把判据钉住：F1 是「没进去 → 失败」，F2 是「真进去了
  // （同一帧）→ 成功」，F3 是「真进去了但缩略图迟到 2.5 秒 → 仍然成功」——
  // 最后一条钉的是**等待形状**：2026-11-17 真机上 X 的缩略图约 3 秒才长出来，
  // 插件原来固定睡 320ms 就回读，把成功的上传判成「图片没落稳」。
  // 三例都跑在 **intent 预填页**上（真机上图片就是在这个页面上传的）。
  // ══════════════════════════════════════════════════════
  {
    // F1：基线 1 张，change 处理器什么都不做 → 上传后还是 1 张。
    const body = '钩子\n\n正文第一行\n正文第二行';
    const w = makeEnv(X_HTML_HASIMG, PA.xIntentUrl(body), 42, SRC.x,
      { uploadLands: false });
    H.check('F1：上传前媒体区已经有 1 张图（基线 = 1）',
      w.document.querySelectorAll('.media-preview-list img').length, 1);

    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({
        html: body, draftId: 'd-x-img-stale',
        plan: { tags: [], images: [{ url: 'https://x.com/img/two.png' }], notes: [] }
      })
    });
    const ready = await waitFor(() => (statusOf(w) === '填入失败，可重试') ? true : null, 15000);
    H.checkTrue('F1：新图没进去 → 面板报失败（不是假成功）', !!ready);
    const res = w.__pubkitX.results[0] || {};
    H.check('F1：ok=false', res.ok, false);
    H.checkTrue('F1：detail 是增量形态（图片 1 → 1 / 应传 1 张）',
      String(res.detail || '').indexOf('图片 1 → 1 / 应传 1 张') >= 0, res.detail);
    H.checkTrue('F1：诊断说「图片没落稳：上传前 1 张、上传后 1 张」',
      (res.notes || []).join('｜').indexOf('图片没落稳：上传前 1 张、上传后 1 张') >= 0,
      (res.notes || []).join('｜'));
    H.check('F1：媒体区还是 1 张（新图确实没落地）',
      w.document.querySelectorAll('.media-preview-list img').length, 1);
    H.check('F1：正文本身是填好的（失败的只是图片门）',
      w.document.getElementById('x-body').textContent, body + ' ');
    H.check('F1：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  {
    // F2：同样基线 1 张，但 change 处理器真的追加一张 → 上传后 2 张。
    const body = '钩子\n\n正文第一行\n正文第二行';
    const w = makeEnv(X_HTML_HASIMG, PA.xIntentUrl(body), 42, SRC.x);
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({
        html: body, draftId: 'd-x-img-ok',
        plan: { tags: [], images: [{ url: 'https://x.com/img/two.png' }], notes: [] }
      })
    });
    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 15000);
    H.checkTrue('F2：新图真的进去了 → 填好', !!ready);
    const res = w.__pubkitX.results[0] || {};
    H.check('F2：ok=true', res.ok, true);
    H.checkTrue('F2：detail 是增量形态（图片 1 → 2 / 应传 1 张）',
      String(res.detail || '').indexOf('图片 1 → 2 / 应传 1 张') >= 0, res.detail);
    H.checkTrue('F2：不误报「图片没落稳」',
      (res.notes || []).join('｜').indexOf('图片没落稳') < 0, (res.notes || []).join('｜'));
    H.check('F2：媒体区变成 2 张（基线 1 + 新传 1）',
      w.document.querySelectorAll('.media-preview-list img').length, 2);
    H.check('F2：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  {
    // F3：缩略图迟到 2500ms 才长出来（真机约 3 秒）→ 必须等到它再判。
    // 这条是「固定睡眠」的形状回归：旧代码 setInputFiles 后只睡 320ms 就回读，
    // 读到的是上传前的 1 张 → 报「图片没落稳」→ 面板「填入失败，可重试」，
    // 而图片其实早就进发布框了（真机 p13/p14/p15 三个发布框全部如此）。
    const body = '钩子\n\n正文第一行\n正文第二行';
    const w = makeEnv(X_HTML_HASIMG, PA.xIntentUrl(body), 42, SRC.x,
      { uploadLandsAfter: 2500 });
    const t0 = Date.now();
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xSlot({
        html: body, draftId: 'd-x-img-late',
        plan: { tags: [], images: [{ url: 'https://x.com/img/two.png' }], notes: [] }
      })
    });
    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 15000);
    const took = Date.now() - t0;
    H.checkTrue('F3：缩略图迟到 2.5 秒 → 等到它，判填好（不误报「没落稳」）',
      !!ready, statusOf(w));
    H.check('F3：ok=true', (w.__pubkitX.results[0] || {}).ok, true);
    H.checkTrue('F3：detail 是增量形态（图片 1 → 2 / 应传 1 张）',
      String((w.__pubkitX.results[0] || {}).detail || '').indexOf('图片 1 → 2 / 应传 1 张') >= 0,
      (w.__pubkitX.results[0] || {}).detail);
    H.checkTrue('F3：真的等了（>= 2000ms），不是抢先读到上传前的基线',
      took >= 2000, took);
    H.check('F3：媒体区最终 2 张（基线 1 + 迟到的 1）',
      w.document.querySelectorAll('.media-preview-list img').length, 2);
    H.check('F3：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ⑯ X：两个 fileInput 时，选最大可见 dialog 里那个
  //
  // 真机上 /compose/post 有两个 fileInput（accept 一样、都 multiple、box 都
  // 0×0、isVisible 对两个都 true），分属两个 dialog：A 高 0（背后那条内联
  // 发布框）、B 是 600×289 的真正发布框。今天 `querySelector` 取文档顺序第一个，
  // 恰好是 B 里那个——**靠运气**。这里把运气变成判据，并钉住退回路径。
  // ══════════════════════════════════════════════════════
  {
    const w = makeEnv(X_HTML_TWO_FILES, X_URL, 42, SRC.x);
    const shell = w.__PubKitPlatform;
    const dialogA = w.document.querySelector('[data-probe-dialog="A"]');
    const dialogB = w.document.querySelector('[data-probe-dialog="B"]');
    stubRect(dialogA, 1282, 0);     // 真机：高度 0 的内联发布框
    stubRect(dialogB, 600, 289);    // 真机：真正的发布框

    // 先证明「为什么不能用 isVisible」：高度 0 的 dialog 它一样判可见。
    H.checkTrue('x：高度 0 的 dialog 也被 isVisible 判成可见（所以 L1 不能拿它当门）',
      shell.isVisible(dialogA));

    const hit = shell.pickLayered(w.__pubkitXApi.FILE_LAYERS, w.document);
    H.checkTrue('G1：L1 命中的是 dialog B 里那个 fileInput',
      !!hit && hit.layer === '语义·图片文件输入'
      && hit.el.getAttribute('data-probe') === 'B',
      hit ? (hit.layer + ' / data-probe=' + hit.el.getAttribute('data-probe')) : null);
    H.checkTrue('G1：doc 里确实有两个 fileInput（保证用例不是空转）',
      w.document.querySelectorAll('input[data-testid="fileInput"]').length === 2);

    // 退回路径：两个 dialog 面积都是 0 → 文档顺序第一个（= 现有行为）。
    stubRect(dialogA, 0, 0);
    stubRect(dialogB, 0, 0);
    const hit2 = shell.pickLayered(w.__pubkitXApi.FILE_LAYERS, w.document);
    H.checkTrue('G2：两个 dialog 都面积 0 → 退回文档顺序第一个（input A）',
      !!hit2 && hit2.el.getAttribute('data-probe') === 'A',
      hit2 ? 'data-probe=' + hit2.el.getAttribute('data-probe') : null);

    // 没有 dialog 的场景：X_HTML 里那个裸 fileInput 照样选中（现有行为没被破坏）。
    const w2 = makeEnv(X_HTML, X_URL, 42, SRC.x);
    const hit3 = w2.__PubKitPlatform.pickLayered(w2.__pubkitXApi.FILE_LAYERS, w2.document);
    H.checkTrue('G3：页面上没有 dialog → 还是选中那个裸 fileInput',
      !!hit3 && hit3.el.id === 'x-file',
      hit3 ? hit3.el.id : null);
    H.check('G3：没有 dialog 时发布键依然一次没点', w2.__publishClicks, 0);
  }

  // ══════════════════════════════════════════════════════
  // ⑰ 盲点一：intent URL 由**适配层的真函数**拼，内容脚本这条链看得见 hashtags
  //
  // 守的回归：适配层 xIntentUrl 少拼 / 拼错 hashtags 参数 → X 的话题整个丢了。
  // 这种回归在 t_platform_adapters.js 里是红的（它直接断言 xIntentUrl 的返回），
  // 但在内容脚本这条链（intent URL → X 预填 → 回读校验 → 面板）上原本完全隐形，
  // 因为本文件以前用的是自己抄的一份本地 xIntentUrl 造 URL——副本把适配层和内容
  // 脚本测试之间的线剪断了。已实测：删掉适配层的 `&hashtags=…` 段，
  // t_platform_adapters.js 红 5 条，而本文件全绿。
  //
  // 现在所有 URL 都走 PA.xIntentUrl（见文件顶部「盲点一的接线」），这条用例把接线
  // 本身钉成断言：导出表不能漂、参数拼法不能漂、拼出来的 URL 喂给假页必须真能
  // 把话题预填进发布框。
  // ══════════════════════════════════════════════════════
  {
    const html = '钩子\n\n正文第一行';

    // ① 接线本身：导出表里必须还有这两个函数。哪天有人把导出删了/改名了，
    //    本文件会静默退回「自己造 URL」，盲点一原地复活——所以先钉住。
    H.checkTrue('接线：适配层导出 xIntentUrl / xHashtagParam（测试与适配层没脱钩）',
      typeof PA.xIntentUrl === 'function' && typeof PA.xHashtagParam === 'function');

    // ② hashtags 参数必须真拼上，且是「去 #、去重、保序」之后的裸词。
    //    这正是盲点一守的那一段：少了它 X 就不会追加任何话题。
    const url = PA.xIntentUrl(html, ['科技', '#AI', '科技']);
    const hParam = /[?&]hashtags=([^&]*)/.exec(url);
    H.checkTrue('接线：URL 里带 hashtags 参数', !!hParam, url);
    H.check('接线：hashtags = 去#去重保序后的裸词（科技,AI）',
      hParam ? hParam[1] : null, encodeURIComponent('科技,AI'));

    // ③ text 原样编码、不截断（截了回读必失配，面板会报一个与实情不符的失败）。
    const tParam = /[?&]text=([^&]*)/.exec(url);
    H.check('接线：text = 正文原样编码', tParam ? tParam[1] : null, encodeURIComponent(html));

    // ④ 没有话题时不该出现空的 hashtags=（空参数会让 X 追加一个空话题）。
    H.checkTrue('接线：没有话题时 URL 不带 hashtags 参数',
      PA.xIntentUrl(html).indexOf('hashtags=') < 0, PA.xIntentUrl(html));

    // ⑤ 端到端：适配层拼的这个 URL 喂给假页，#科技 必须出现在发布框里。
    //    前面四条只是「函数返回对」，这一条才证明「URL → X 预填」真的通了。
    const w = makeEnv(X_HTML, url, 42, SRC.x);
    const bodyText = w.document.getElementById('x-body').textContent || '';
    H.checkTrue('接线：适配层拼的 URL 能让假页（X 自己的预填）把话题填进发布框',
      bodyText.indexOf('#科技') >= 0, bodyText);
    H.checkTrue('接线：第二个话题 #AI 也填进去了', bodyText.indexOf('#AI') >= 0, bodyText);
    H.checkTrue('接线：正文本身也填进去了', bodyText.indexOf('正文第一行') >= 0, bodyText);
  }

  // ══════════════════════════════════════════════════════
  // ⑱ X 把 intent 预填的换行压成空格 → 不许静默误报「已填好」
  //
  // 守的回归：platform-shell.js 的 sameText 比较前会把 `\n` 折叠成空格
  // （`replace(/\s+/g,' ')`），而 content-x.js 的 fillBody 正是用它判「预填成功」。
  // 于是只要 X 哪天把 intent 预填的换行全压成空格，sameText 仍判相等 → 面板报
  // 「已填好，待发布」，而用户的多段正文已经变成一段。**静默的内容损坏**，
  // 比明确失败糟得多。
  //
  // 防线怎么补的：fillBody 在 sameText 判等之后**再按块比一次段落结构**
  // （blocksOf 切块 + 丢空块 + 逐块比），不等就落到已有的 needsManual 分支——
  // 明确失败 + 面板「待你手动粘贴正文」。为什么不改 sameText：XHS 的填入也在
  // 用它，改共有行为（换行从「不算差异」变成「算差异」）会让 XHS 侧所有
  // <br>/<p> 形状的读回开始失配，风险不对等。
  //
  // 为什么是「按块比」而不是「比换行条数」（2026-11-17 真机实测，旧结论作废）：
  // 旧判据 `wantLines === gotLines` 在真机上是**假阴性**——DraftJS 每个段落一个
  // 块，`innerText` 在块界会多插换行，同一篇稿期望 18 个换行、读回 27 个，
  // 而段落其实完好。于是正常预填被打成失配 → needsManual → fillSlot 提前返回，
  // 图片上传整段没跑。改成 `>=` 又会放过「段落真的丢了」，所以换成块数组逐段比：
  //   · 块数变少 = 段落丢失或被压平（X5 变异组 A/B 钉住）；
  //   · 块数变多 = 段落被拆碎；
  //   · 某块内容不同 = 段落内容变了或顺序错；
  //   · 块界多插换行、行尾多一个空格 → 不算差异（X5 对照组 + 变异组 C 钉住，
  //     变异组 C 就是真机读回的形状：块与块之间多一个换行）。
  //
  // 对照组（换行保留）必须仍然绿——它是「真机现状」的钉子：哪天这道判据写成
  // 「永远失败」或者方向写反，先红的是对照组。哨兵两条（读回逐字符相同、
  // 换行条数相等）不依赖判据形式，改不改都成立，留着防回归。
  //
  // 怎么取读回：fillBody 的返回值里才有 readback（debug.results 里那条不回填它），
  // 而 __pubkitXApi 把这个函数导出来正是为了拆出来断言（见 content-x.js 尾部注释），
  // 所以这里直接调它。
  // ══════════════════════════════════════════════════════
  {
    const html = '钩子\n\n正文第一行\n正文第二行';
    const want = html;   // 没有话题时期望读回就是稿件正文本身
    const nl = (s) => (String(s || '').match(/\n/g) || []).length;

    // 对照组：真机现状（换行保留）。先证明基线是好的，否则下面的「绿」是空转。
    {
      const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
      const execCalls = countExecCommand(w);
      const r = await w.__pubkitXApi.fillBody(
        w, w.document.getElementById('x-body'), html);
      H.check('X5 对照：fillBody 判成功', r.ok, true);
      H.check('X5 对照：路径 = intent', r.path, 'intent');
      H.checkTrue('X5 对照：needsManual 没有置位', !r.needsManual, r.needsManual);
      H.checkTrue('X5 对照：读回里换行还在（真机现状，x-intent-29.txt）',
        String(r.readback || '').indexOf('\n') >= 0, r.readback);
      H.check('X5 对照：fillBody 一次都没写编辑器', execCalls(), 0);

      // ── 哨兵 ──
      // sameText 看不见换行丢失（\n 折成空格后仍相等），所以「换行还在不在」
      // 只能在 sameText 之外逐字钉。尾空白忽略（真机上 X 会补一个尾空格，
      // sameText 与既有用例都对这个尾空格免疫），但中间的 \n 一个都不能少。
      H.check('X5：读回与期望逐字符相同——换行一个都没丢（sameText 折叠换行，只能这样钉）',
        String(r.readback || '').replace(/\s+$/, ''), want);
      // 同一件事的读数形态：换行数必须相等。写给将来改判据的人看的——
      // 把 fillBody 的判据换成对换行敏感的形式时，这两条仍然成立。
      H.check('X5：读回与期望的换行数相等', nl(r.readback), nl(want));
    }

    // 变异组 A：X 把换行全压成空格（PAGE_SCRIPT 的 __flattenNewlines 开关）。
    // 这一组钉的是**这道判据守着什么**：sameText 判得过、块比判不过 → 必须
    // 明确失败（ok=false 或 needsManual），面板必须改口说「待你手动粘贴正文」。
    // 同时它做三件事：证明开关真的会毁掉换行（否则对照组的绿是空转的）、证明
    // 插件把被压平的回读**如实**报出来（损坏因此可观测，没有被判据洗掉）、
    // 以及把 sameText 折叠换行这个共有行为钉住（XHS 也在用，要改必须连带评估）。
    {
      const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x, { flattenNewlines: true });
      const execCalls = countExecCommand(w);

      // 反空转：先证明假页真的压了。
      const prefill = w.document.getElementById('x-body').textContent || '';
      H.checkTrue('X5：假页真的把换行压成了空格（保证对照组不是空转）',
        prefill.indexOf('\n') < 0 && prefill.indexOf('钩子') >= 0, prefill);

      const r = await w.__pubkitXApi.fillBody(
        w, w.document.getElementById('x-body'), html);

      // 如实报告：读回必须是被压平后的真实现场（含 X 补的尾空格），
      // 不能因为判据失败就把读回「修」成期望值——那是把证据抹掉。
      H.check('X5：被压平的回读被如实报出来（损坏可观测，没被洗掉）',
        String(r.readback || ''), html.replace(/\n/g, ' ') + ' ');

      // 共有行为：sameText 把 \n 当空白。这就是「为什么光靠 sameText 不够」的
      // 机理，钉住它——哪天有人为了 X 去改 sameText，这里会红，逼他连带评估 XHS。
      H.checkTrue('X5：sameText 把 \\n 当空白折叠（换行判据存在的理由，XHS 共用所以不改）',
        w.__PubKitPlatform.sameText('甲\n乙', '甲 乙'));

      // 判据本身：sameText 在压平的回读上判得过（上面那条已经证明），所以
      // 「不许静默谎报」全靠块结构这一道。ok=false / needsManual 二者有其一
      // 即算明确失败——都是 fillBody 里那条已有的 needsManual 分支。
      H.checkTrue('X5：压换行时 fillBody 必须明确失败（ok=false 或 needsManual=true）',
        r.ok === false || r.needsManual === true,
        'ok=' + r.ok + ' needsManual=' + r.needsManual + ' readback=' + JSON.stringify(r.readback));
      // 失配原因要说清是哪种：期望 3 段、实际 1 段。文案跟既有失配
      // 「期望 N 字，实际 M 字」同一套说法，用户才知道自己丢的是段落。
      H.checkTrue('X5：失配原因说清段落被压平（期望 3 段，实际 1 段）',
        String(r.detail || '').indexOf('期望 3 段，实际 1 段') >= 0
        && String(r.detail || '').indexOf('多段正文可能被并成了一段') >= 0, r.detail);
      // 失败路径也必须零写入：判据变严不等于给它一条「顺手修一下」的写入口。
      H.check('X5：判失败时 fillBody 同样一次都没写编辑器', execCalls(), 0);

      // 用户可见的后果，走完整管线钉：面板状态、回执 ok、发布键。
      const w2 = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x, { flattenNewlines: true });
      const execCalls2 = countExecCommand(w2);
      w2.chrome.storage.local.set({
        'mp_injector_pending:42': xSlot({ html: html, draftId: 'd-x-nl-flat' })
      });
      const done = await waitFor(() => (w2.__pubkitX.results.length > 0) ? true : null, 12000);
      H.checkTrue('X5：压换行时完整管线也跑完', !!done);
      const r2 = w2.__pubkitX.results[0] || {};
      H.checkTrue('X5：压换行时面板改口说「待你手动粘贴正文」（不再是「已填好，待发布」）',
        statusOf(w2) === '待你手动粘贴正文' && r2.ok === false,
        'status=' + JSON.stringify(statusOf(w2)) + ' ok=' + r2.ok);
      H.checkTrue('X5：面板详情把段落失配说清楚（期望 3 段，实际 1 段）',
        String(r2.detail || '').indexOf('期望 3 段，实际 1 段') >= 0, r2.detail);
      H.check('X5：判失败时一样零 execCommand', execCalls2(), 0);
      H.check('X5：判失败时发布键依然一次没点', w2.__publishClicks, 0);
    }

    // 变异组 B：段落**内容丢失**（不是压平）——块比必须抓住，`>=` 那种松弛
    // 写法会漏掉它。这一组证明判据不是「换行越多越合格」。
    {
      const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
      const lost = '钩子\n\n正文第二行';          // 「正文第一行」整段不见了
      w.document.getElementById('x-body').textContent = lost + ' ';
      const r = await w.__pubkitXApi.fillBody(
        w, w.document.getElementById('x-body'), html);
      H.checkTrue('X5-B：段落整段丢失时必须明确失败',
        r.ok === false || r.needsManual === true,
        'ok=' + r.ok + ' needsManual=' + r.needsManual);
      H.checkTrue('X5-B：失配原因报出期望 3 段、实际 2 段',
        String(r.detail || '').indexOf('期望 3 段，实际 2 段') >= 0, r.detail);
    }

    // 变异组 C：块界多插换行 + 行尾多一个空格 = **真机读回的形状**
    // （DraftJS 每段一块，innerText 在块界多一个 \n）。旧判据
    // `wantLines === gotLines` 在这里假阴性，块比必须判成功——这一组就是
    // 2026-11-17 真机那次「期望 18 个换行、读回 27 个而段落完好」的复现。
    {
      const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
      const real = '钩子\n\n\n正文第一行\n\n\n正文第二行 ';   // 每个块界多一个 \n
      w.document.getElementById('x-body').textContent = real;
      const r = await w.__pubkitXApi.fillBody(
        w, w.document.getElementById('x-body'), html);
      H.check('X5-C：块界多插换行 + 尾空格 → 仍判成功（真机读回形状）', r.ok, true);
      H.check('X5-C：路径仍是 intent', r.path, 'intent');
      H.checkTrue('X5-C：换行数确实比期望多（证明这组不是空转）',
        nl(r.readback) > nl(want), 'nl=' + nl(r.readback));
    }

    // 变异组 D：段落顺序错（内容一块没少，只是换了位置）——块比按序逐块比，
    // 必须抓住。这也是「比换行条数」看不见的一种损坏。
    {
      const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
      w.document.getElementById('x-body').textContent = '正文第一行\n\n钩子\n\n正文第二行 ';
      const r = await w.__pubkitXApi.fillBody(
        w, w.document.getElementById('x-body'), html);
      H.checkTrue('X5-D：段落顺序错时必须明确失败',
        r.ok === false || r.needsManual === true,
        'ok=' + r.ok + ' needsManual=' + r.needsManual);
      H.checkTrue('X5-D：失配原因报出段数相同但内容不同（期望 3 段，实际 3 段）',
        String(r.detail || '').indexOf('期望 3 段，实际 3 段') >= 0, r.detail);
    }

    // blocksOf / blocksEqual 直接钉：块界归一的语义（空块丢掉、块内空白折叠、
    // 尾空白不算差异）是这个判据的全部依据，改判据的人先看这里。
    {
      const api = w0Api();
      H.check('X5：blocksOf 丢空块 + 折块内空白',
        JSON.stringify(api.blocksOf('甲\n\n\n乙  丙 \n\n')),
        JSON.stringify(['甲', '乙 丙']));
      H.check('X5：blocksOf 把 CRLF 当同一个块界',
        JSON.stringify(api.blocksOf('甲\r\n乙')), JSON.stringify(['甲', '乙']));
      H.check('X5：blocksEqual 逐块比、顺序敏感',
        api.blocksEqual(['甲', '乙'], ['甲', '乙']), true);
      H.check('X5：blocksEqual 段数不同即不等',
        api.blocksEqual(['甲', '乙'], ['甲']), false);
      H.check('X5：blocksEqual 同段数但内容不同即不等（顺序错也抓）',
        api.blocksEqual(['甲', '乙'], ['乙', '甲']), false);
    }
  }

  // 供上一组末尾直接拿 api 用（不再新开一个 makeEnv）。
  function w0Api() {
    if (!w0Api._w) {
      w0Api._w = makeEnv(X_HTML, X_URL, 42, SRC.x);
    }
    return w0Api._w.__pubkitXApi;
  }
  // 同一个 window 里的共用外壳（platform-shell.js）——扩展名兜底那几条判据要它。
  function w0Shell() {
    if (!w0Api._w) w0Api();
    return w0Api._w.__PubKitPlatform;
  }

  // ══════════════════════════════════════════════════════
  // ⑲ pickLayered 这道门自己等预填（2026-11-17 真机实测记下的竞争）
  //
  // 守的回归：槽是 SW 开页后**立刻**写进 storage 的，而 X 的 composer 与预填
  // 都是客户端渲染，两者没有先后保证。真机上就这么败过一次（receipt：
  // 「页面上找不到：发布正文框、图片文件输入框」），而同一个 URL 过几秒再点
  // 「重新填入」一切都好——因为按钮那条路会重新跑一遍 pickLayered。
  //
  // 旧代码把「等预填」的轮询放在 fillBody 里，那是这道门的**下游**：门只跑一次，
  // 门跑的时候框还没渲染出来，直接就是硬失败，下游轮询一次都没机会跑。
  // 现在门自己等（awaitLayered）：元素出现，且（intent 页 + 有正文时）框里
  // 已经有字。非 intent 页没有「X 会预填」的承诺，空框仍然立即失败不空等。
  //
  // 这一组钉三件事：① 框晚到也能填好（含图片——图片上传在 fillSlot 后半段，
  //    以前被这个竞争连累得从来没跑到过）；② 框永远不来时等待是**有界**的，
  //    且报的是「页面上找不到」而不是「没有预填成功」；③ 非 intent 页不空等。
  // ══════════════════════════════════════════════════════
  {
    const html = '钩子\n\n正文第一行\n正文第二行';

    // ① 框晚到 600ms：门等它，然后正文 + 图片都照常填好。
    {
      const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
      // 先证明假页真的照 intent 填了框（否则后面的「等」是空转）。
      H.check('x：假页照 Web Intent 填了发布框', w.__prefilled, html);
      const execCalls = countExecCommand(w);
      // 把整个 composer 摘掉：模拟「SW 写槽时 X 还没渲染出发布框」。
      const root = w.document.querySelector('.compose-root');
      const parent = root.parentNode;
      parent.removeChild(root);
      H.checkTrue('x19：摘掉 composer 后页面上真的没有正文框了（保证用例不是空转）',
        !w.document.querySelector('[contenteditable="true"]'));

      w.chrome.storage.local.set({
        'mp_injector_pending:42': xSlot({
          html: html, draftId: 'd-x-gate-late',
          plan: { tags: [], images: [{ url: 'https://x.com/img/one.png' }], notes: [] }
        })
      });
      // 中途把 composer 放回去（内容还是 PAGE_SCRIPT 预填的那份）。
      setTimeout(() => { parent.appendChild(root); }, 600);

      const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 12000);
      H.checkTrue('x19：composer 晚到也能填好（门自己等）', !!ready, statusOf(w));
      const res = w.__pubkitX.results[0] || {};
      H.check('x19：ok=true', res.ok, true);
      H.check('x19：路径 = x:intent', res.path, 'x:intent');
      H.check('x19：图片也上传了（以前被这个竞争连累得从来没跑到）',
        w.document.querySelectorAll('.media-preview-list img').length, 1);
      H.check('x19：等预填期间同样零 execCommand', execCalls(), 0);
      H.check('x19：发布按钮点击计数 = 0', w.__publishClicks, 0);
      H.checkTrue('x19：面板没说「页面上找不到」',
        String(res.detail || '').indexOf('页面上找不到') < 0, res.detail);
    }

    // ② 框永远不来：等待有界，报「页面上找不到」，且**不是** needsManual
    //    （那一档是说「框在、字没预填上」，会让用户去手动粘贴一个并不存在的框）。
    {
      const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
      const root = w.document.querySelector('.compose-root');
      root.parentNode.removeChild(root);
      const t0 = Date.now();
      w.chrome.storage.local.set({
        'mp_injector_pending:42': xSlot({ html: html, draftId: 'd-x-gate-never' })
      });
      const done = await waitFor(() => (w.__pubkitX.results.length > 0) ? true : null, 20000);
      const waited = Date.now() - t0;
      H.checkTrue('x19：composer 永远不来时也会收尾（不会挂死）', !!done);
      const res = w.__pubkitX.results[0] || {};
      H.check('x19：ok=false', res.ok, false);
      H.checkTrue('x19：needsManual 不置位（框压根不在，不是「没预填上」）',
        !res.needsManual, res.needsManual);
      H.checkTrue('x19：报的是「页面上找不到：发布正文框」',
        String(res.detail || '').indexOf('页面上找不到：发布正文框') >= 0, res.detail);
      H.checkTrue('x19：等待是有界的（门内轮询，不是立刻失败）', waited >= 4000, waited + 'ms');
      H.check('x19：发布按钮点击计数 = 0', w.__publishClicks, 0);
    }

    // ③ 非 intent 页（手动模式的 /compose/post）不空等：空框就是空框，
    //    立即走 needsManual。等下去没有意义——那一档 X 没有承诺要预填。
    {
      const w = makeEnv(X_HTML, X_URL, 42, SRC.x);
      const t0 = Date.now();
      w.chrome.storage.local.set({
        'mp_injector_pending:42': xSlot({ html: html, draftId: 'd-x-gate-manual' })
      });
      const done = await waitFor(() => (w.__pubkitX.results.length > 0) ? true : null, 12000);
      const waited = Date.now() - t0;
      H.checkTrue('x19：手动模式空框立即失败', !!done);
      const res = w.__pubkitX.results[0] || {};
      H.checkTrue('x19：needsManual 置位（待用户手动粘贴）', res.needsManual === true, res.needsManual);
      H.checkTrue('x19：没有空等（远小于门内轮询的总时长）', waited < 3000, waited + 'ms');
      H.check('x19：发布按钮点击计数 = 0', w.__publishClicks, 0);
    }

    // ④ 元素已在场时零等待：门不能给正常路径加延迟。
    {
      const w = makeEnv(X_HTML, PA.xIntentUrl(html), 42, SRC.x);
      const t0 = Date.now();
      const hit = await w.__pubkitXApi.awaitLayered(
        w.__pubkitXApi.BODY_LAYERS, w.document, { needText: true });
      H.checkTrue('x19：awaitLayered 当场就返回（不加延迟）', !!hit, hit && hit.layer);
      H.checkTrue('x19：耗时远小于一轮轮询', Date.now() - t0 < 150, (Date.now() - t0) + 'ms');
      H.check('x19：命中层 = 语义·composer 可编辑框', hit && hit.layer, '语义·composer 可编辑框');
    }
  }

  // ══════════════════════════════════════════════════════
  // ⑳ 小红书图片上传链路（2026-11-18 真机实测定位的两个 bug 的回归）
  //
  // 背景（ego lite 只读注入探测，`~/ego/xhs-upload-inject-20261118/` round-01…08）：
  //   Bug 1（主因）：注入的 File 名字没有扩展名。同一个注入机制（DataTransfer →
  //         直接赋值 input.files → 派发 change；Vue 3 页面**不需要**原生 setter、
  //         也不需要 drop 路径），名字 `pubkit-image-1` → 无任何反应 + 一条 toast
  //         「检测到原图为gif格式，不支持gif及其转化的图片」（1.4s 弹 / 3.5s 消）；
  //         改名 `card-1.png` → 1–2s 内 `1/18` + 标题框 + ProseMirror 全出。
  //         `.png` 的字节命名成 `.jpg` 也收——平台只认扩展名在白名单里，不校验魔数。
  //   Bug 2（让修好名字后仍然假失败）：fillImages 只固定睡 320ms 就数一次缩略图，
  //         而小红书要 1–3 秒才渲染 → 320ms 时计数还没变，out.ok 恒 false。
  //         另外上传成功后 input.upload-input 会从 DOM 里被移除，每次都要重新查。
  //
  // 这一组钉四件事：H0 扩展名兜底（做在 shell，一处修好两侧 + 两条兜底路全覆盖）；
  // H1 缩略图迟到也要等到（假阴性回归）；H2 input 被平台重建后重新查；
  // H3 「格式被拒」与「平台改版」在面板上能分开（toast 进 notes）；
  // H4 上传区还没渲染出来时那道门自己等（真机 2026-11-18 的渲染竞争）。
  // ══════════════════════════════════════════════════════
  {
  {
    // H0：扩展名兜底的纯函数判据（platform-shell.js 的 ensureImageExt）。
    const shell = w0Shell();
    H.check('H0：无扩展名 + image/png → 补 .png',
      shell.ensureImageExt('pubkit-image-1', 'image/png'), 'pubkit-image-1.png');
    H.check('H0：无扩展名 + image/jpeg → 补 .jpg',
      shell.ensureImageExt('pubkit-image-2', 'image/jpeg'), 'pubkit-image-2.jpg');
    H.check('H0：无扩展名 + image/webp → 补 .webp',
      shell.ensureImageExt('pubkit-image-3', 'image/webp'), 'pubkit-image-3.webp');
    H.check('H0：无扩展名 + image/gif → 补 .gif（白名单外，但名字说得上是什么）',
      shell.ensureImageExt('pubkit-image-4', 'image/gif'), 'pubkit-image-4.gif');
    H.check('H0：已有扩展名的合法名字原样返回（行为不变）',
      shell.ensureImageExt('card-1.png', 'image/png'), 'card-1.png');
    H.check('H0：已有 .jpg 的名字不因为 MIME 是 png 被改写',
      shell.ensureImageExt('card-1.jpg', 'image/png'), 'card-1.jpg');
    H.check('H0：MIME 认不出来时从来源 URL 路径取扩展名',
      shell.ensureImageExt('pubkit-image-5', '', 'https://x.com/img/two.png?size=big'),
      'pubkit-image-5.png');
    H.check('H0：MIME 和 URL 都认不出来 → 原样返回（不瞎编一个）',
      shell.ensureImageExt('pubkit-image-6', 'application/octet-stream', 'https://x.com/a?b=1'),
      'pubkit-image-6');
    H.check('H0：空名字退化成 image + 扩展名（旧默认值那一档也有扩展名了）',
      shell.ensureImageExt('', 'image/png'), 'image.png');
    H.check('H0：hasExt 认末段 .xxx，不认中间的点点',
      [shell.hasExt('a.png'), shell.hasExt('pubkit-image-1'), shell.hasExt('a.b/c')],
      [true, false, false]);

    // H0-b：走完整条 imageEntryToFile（fetchImage → dataUrlToFile）出来的 File
    // **名字带扩展名**。这条是 Bug 1 的端到端判据——扩展名兜底做在 shell 里，
    // 所以 xhs / x 两侧、dataUrl / fetchDirect 两条路都覆盖。
    {
      const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
      const f = await w.__PubKitPlatform.imageEntryToFile(
        w, { url: 'https://creator.xiaohongshu.com/img/one.png' }, 'pubkit-image-1');
      H.checkTrue('H0-b：imageEntryToFile 产出的 File 存在', !!f);
      H.check('H0-b：File 名字 = pubkit-image-1.png（无扩展名被兜底补上）',
        f && f.name, 'pubkit-image-1.png');
      H.check('H0-b：File 的 MIME 没被改坏', f && f.type, 'image/png');
      const f2 = await w.__PubKitPlatform.imageEntryToFile(w, { url: 'https://x.com/a.jpg' }, 'card-9.jpg');
      H.check('H0-b：已有扩展名的名字一路原样（不重复补）', f2 && f2.name, 'card-9.jpg');
      // H0-c：SW 的 fetchImage 可能把 file:// 的 Content-Type 报成
      // application/octet-stream（本地封面图走的就是这条路）——MIME 认不出来时
      // 还有「来源路径末段的扩展名」这一级兜底，所以 url 要一路传进 dataUrlToFile。
      const f3 = w.__PubKitPlatform.dataUrlToFile(
        w, 'data:application/octet-stream;base64,iVBORw0KGgo=',
        'pubkit-image-7', 'file:///C:/pubkit-fixture/landing/article-img/gen/card-1.png');
      H.check('H0-c：MIME 认不出来 → 从来源 URL 路径补 .png', f3 && f3.name, 'pubkit-image-7.png');
      const f4 = w.__PubKitPlatform.dataUrlToFile(
        w, 'data:application/octet-stream;base64,iVBORw0KGgo=', 'pubkit-image-8');
      H.check('H0-c：MIME 和来源都没有 → 原样返回（不瞎编）', f4 && f4.name, 'pubkit-image-8');
    }
  }

  {
    // H1：缩略图迟到 2500ms 才长出来（真机 1–3 秒）→ 必须等到它再判。
    // 这条是「固定睡眠假阴性」的形状回归：旧代码 setInputFiles 后只睡 320ms 就回读，
    // 读到的是上传前的 0 张 → out.ok 恒 false → 面板「填入失败，可重试」，而图其实
    // 早就进发布页了（用户照着提示重试，只会再往发布页里塞一张）。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs, { uploadLandsAfter: 2500 });
    const t0 = Date.now();
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xhsSlot({
        html: '第一段正文\n第二段正文', draftId: 'd-xhs-late',
        plan: { tags: [], images: [{ url: 'https://creator.xiaohongshu.com/img/one.png' }], notes: [] }
      })
    });
    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 15000);
    const took = Date.now() - t0;
    H.checkTrue('H1：缩略图迟到 2.5 秒 → 等到它，判填好（不误报失败）', !!ready, statusOf(w));
    const res = w.__pubkitXhs.results[0] || {};
    H.check('H1：ok=true', res.ok, true);
    H.checkTrue('H1：真的等了（>= 2000ms），不是抢先读到上传前的基线', took >= 2000, took + 'ms');
    H.checkTrue('H1：detail 是增量形态（图片 0 → 1 / 应传 1 张）',
      String(res.detail || '').indexOf('图片 0 → 1 / 应传 1 张') >= 0, res.detail);
    H.checkTrue('H1：detail 写出实际等了多久（量出来的，不是猜的）',
      /缩略图等待 \d+ ms/.test(res.detail || ''), res.detail);
    H.checkTrue('H1：notes 也写出轮询实际等待（含上限）',
      /缩略图轮询实际等待 \d+ ms（上限 6000 ms）/.test((res.notes || []).join('｜')),
      (res.notes || []).join('｜'));
    H.checkTrue('H1：没有误报「图片没有进去」',
      (res.notes || []).join('｜').indexOf('图片没有进去') < 0, (res.notes || []).join('｜'));
    H.check('H1：缩略图最终 1 张', w.document.querySelectorAll('.upload-preview-list img').length, 1);
    H.checkTrue('H1：标题/正文照常填入',
      (w.document.getElementById('xhs-title').value || '') === '标题'
      && (w.document.getElementById('xhs-body').textContent || '').indexOf('第一段正文') >= 0,
      w.document.getElementById('xhs-title').value);
    // Bug 1 的端到端判据：注入的那个 File 名字带 .png（真机上没扩展名会被整个拒收）。
    H.check('H1：注入的 File 名字带扩展名（pubkit-image-1.png）',
      JSON.stringify(w.__lastUploadNames), JSON.stringify(['pubkit-image-1.png']));
    H.check('H1：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }

  {
    // H2：上传成功后平台把 input.upload-input 从 DOM 里移除、再建一个新的
    // （2026-11-18 真机实测）。所以 fillImages 不能拿调用方给的那个元素直接塞文件
    // ——缓存的节点已经脱离页面，change 没有一个监听者，页面什么反应都没有。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    const stale = w.document.getElementById('xhs-file');
    const area = stale.parentNode;
    area.removeChild(stale);                       // 平台重建前的动作：先移除旧的
    const fresh = w.document.createElement('input');
    fresh.id = 'xhs-file-2';
    fresh.type = 'file';
    fresh.accept = 'image/*';
    fresh.multiple = true;
    area.appendChild(fresh);                       // 再建一个新的
    H.checkTrue('H2：旧 input 真的不在 DOM 里了（保证用例不是空转）',
      !stale.isConnected && !!w.document.getElementById('xhs-file-2'));

    const res = await w.__pubkitXhsApi.fillImages(
      w, stale, [{ url: 'https://creator.xiaohongshu.com/img/one.png' }], 18);
    H.checkTrue('H2：input 被重建后照样传成功（重新查到新的那个）', res.ok, JSON.stringify(res));
    H.check('H2：新 input 收到了文件', fresh.files ? fresh.files.length : -1, 1);
    H.check('H2：已经脱离页面的旧 input 一个文件都没收到（没往缓存节点上塞）',
      stale.files ? stale.files.length : -1, 0);
    H.check('H2：增量判据仍然成立（0 → 1）', res.count, 1);
  }

  {
    // H3：格式被拒 → 平台的 toast 读进 notes，让「格式被拒」和「平台改版」在面板上
    // 分开。真机上小红书的拒绝方式就是「弹一条 toast 然后什么都不做」。
    const XHS_HTML_TOAST = XHS_HTML.replace(
      '  <button id="xhs-publish"',
      '  <div class="toast-message" id="xhs-toast">检测到原图为gif格式，不支持gif及其转化的图片</div>\n'
      + '  <button id="xhs-publish"');
    const w = makeEnv(XHS_HTML_TOAST, XHS_URL, 42, SRC.xhs, { uploadLands: false });
    w.chrome.storage.local.set({
      'mp_injector_pending:42': xhsSlot({
        html: '第一段正文\n第二段正文', draftId: 'd-xhs-reject',
        plan: { tags: [], images: [{ url: 'https://creator.xiaohongshu.com/img/one.png' }], notes: [] }
      })
    });
    const done = await waitFor(
      () => (statusOf(w) === '填入失败，可重试') ? true : null, 15000);
    H.checkTrue('H3：图被拒 → 面板如实报失败（不假成功）', !!done, statusOf(w));
    const res = w.__pubkitXhs.results[0] || {};
    H.check('H3：ok=false', res.ok, false);
    H.checkTrue('H3：notes 里带着平台 toast 原文（格式被拒看得见）',
      (res.notes || []).join('｜').indexOf('平台提示：检测到原图为gif格式，不支持gif及其转化的图片') >= 0,
      (res.notes || []).join('｜'));
    H.checkTrue('H3：notes 仍说清「图片没有进去」+ 轮询了多久 + 两种已知成因',
      /图片没有进去：上传前页面上有 0 张图，上传后是 0 张（轮询 6000 ms 仍没多出来，这次要传 1 张）/
        .test((res.notes || []).join('｜'))
      && (res.notes || []).join('｜').indexOf('已知成因两种') >= 0,
      (res.notes || []).join('｜'));
    H.check('H3：缩略图确实没有变多（还是 0）',
      w.document.querySelectorAll('.upload-preview-list img').length, 0);
    H.check('H3：标题/正文照常填入（失败是图片专属的）',
      w.document.getElementById('xhs-title').value, '标题');
    H.check('H3：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);

    // H3-b：读不到 toast 也不因此失败——照实写「没读到」，别把猜测当事实。
    const w2 = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs, { uploadLands: false });
    w2.chrome.storage.local.set({
      'mp_injector_pending:42': xhsSlot({
        html: '第一段正文\n第二段正文', draftId: 'd-xhs-notoast',
        plan: { tags: [], images: [{ url: 'https://creator.xiaohongshu.com/img/one.png' }], notes: [] }
      })
    });
    const done2 = await waitFor(
      () => (statusOf(w2) === '填入失败，可重试') ? true : null, 15000);
    H.checkTrue('H3-b：没有 toast 的页面也照实收尾', !!done2, statusOf(w2));
    const res2 = w2.__pubkitXhs.results[0] || {};
    H.check('H3-b：ok=false', res2.ok, false);
    H.checkTrue('H3-b：notes 明写「没读到 toast」（不编一个平台提示）',
      (res2.notes || []).join('｜').indexOf('页面上没读到提示 toast') >= 0,
      (res2.notes || []).join('｜'));
    H.check('H3-b：发布按钮点击计数 = 0（绝不代发）', w2.__publishClicks, 0);
  }

  {
    // H4：上传区还没渲染出来 → 那道门自己等，不立刻报「找不到图片文件输入框」。
    // 真机形状（2026-11-18，回执 20261118-123132-0702）：SW 开页后约 2 秒内容脚本
    // 就跑完了 fill，而发布页的上传区是客户端渲染、那一刻还没出现——旧代码只跑一次
    // pickLayered，于是硬失败，而同一个 URL 过几秒点「重新填入」一切正常。
    const w = makeEnv(XHS_HTML, XHS_URL, 42, SRC.xhs);
    // 把整个上传区摘掉：模拟「SW 写槽时平台还没渲染出上传区」。
    const area = w.document.querySelector('.upload-area');
    const parent = area.parentNode;
    parent.removeChild(area);
    H.checkTrue('H4：摘掉上传区后页面上真的没有文件输入了（保证用例不是空转）',
      !w.document.querySelector('input[type="file"]'));

    w.chrome.storage.local.set({
      'mp_injector_pending:42': xhsSlot({
        html: '第一段正文\n第二段正文', draftId: 'd-xhs-latearea',
        plan: { tags: [], images: [{ url: 'https://creator.xiaohongshu.com/img/one.png' }], notes: [] }
      })
    });
    // 中途把上传区放回去（真机上就是平台自己渲染出来的）。
    setTimeout(() => { parent.appendChild(area); }, 900);

    const ready = await waitFor(() => (statusOf(w) === '已填好，待发布') ? true : null, 15000);
    H.checkTrue('H4：上传区晚到也能填好（门自己等）', !!ready, statusOf(w));
    const res = w.__pubkitXhs.results[0] || {};
    H.check('H4：ok=true', res.ok, true);
    H.checkTrue('H4：面板没说「页面上找不到」',
      String(res.detail || '').indexOf('页面上找不到') < 0, res.detail);
    H.check('H4：缩略图最终 1 张', w.document.querySelectorAll('.upload-preview-list img').length, 1);
    H.check('H4：标题/正文照常填入',
      w.document.getElementById('xhs-title').value, '标题');
    H.check('H4：发布按钮点击计数 = 0（绝不代发）', w.__publishClicks, 0);
  }
  }

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
