// ──────────────────────────────────────────────────────
// X（Twitter）发布页调研探针（PubKit）v1
//
// 背景：plugin/content/content-x.js 的四组选择器（composer / 文件输入 /
// 话题联想下拉 / 登录态）原本是**分层猜的**，只在本地假发布页上验证过。
// 这个探针把这几件事一次问清。
//
// ⚠️ 2026-11-15 返工之后，「往 DraftJS 里程序化写入」这个问题已经**结案**：
// 每一条程序化写入路径都不可靠（合成 paste / execCommand('insertText') /
// insertHTML / 合成 input / beforeinput / composition / textContent，
// 全部真机实测排除，一条都不要复活）；X 唯一的正文路径是**官方 Web Intent**
// （`https://x.com/intent/post?text=…&hashtags=…`，由 X 自己的代码预填），
// `content-x.js` 对正文一个字节都不写，只回读校验。
// 权威记录：docs/X_DOM_ANALYSIS.md §四.3 / §四.4。
//
// 所以本探针的可选写操作步骤（writeTest）现在是**历史留档**：它复刻的正是
// 已被证伪的三级路径，留着只为记录「当时量到了什么」，**别再拿它的结论改代码**。
// 判据也换了——唯一有效的是 X 自己的字数环，Post 按钮解禁不算（见下方第 5 步）。
//
// 用法（照做即可；只读部分全程不会点任何按钮、不会发布）：
//   1. 在**已登录** x.com 的浏览器里打开发布页：
//      https://x.com/compose/post
//      （没登录就先登录，登录完刷新一次发布页）
//   2. 按 F12 开开发者工具 → 切到 Console（控制台）→ 把本文件**整段**粘进去 → 回车
//   3. 只读部分会立刻打出【S1】~【S8】。接着按屏幕提示做两件事（都是你自己操作）：
//      a. 点一下发布框，随便打几个字，再删掉（看清字数计数器长什么样、在哪儿）
//      b. 在发布框里打一个「#」加一个字母，等联想下拉弹出，点第一项，再删掉
//      —— 注意：**不要点「Post」**，任何情况下都不要点
//   4. 90 秒后自动打出【S9】完整报告并尝试复制到剪贴板；
//      把【S1】到【S9】整段回贴给 PubKit 会话
//
// ── 可选的第 5 步（历史步骤：复刻已被证伪的三级落值，只为留档）──
//   在控制台粘贴这一行并回车：
//       window.__xProbe.writeTest()
//   **注意这个函数是探针自己装的**（见下面 `window.__xProbe = {…}`），
//   不是插件的函数——`content-x.js` 里的 `__xProbe` / `writeTest` /
//   `firstWorkingLevel` 在 2026-11-15 返工时已经全部删除。
//   它会往**空的**发布框里依次试三级落值（粘贴 → execCommand → 逐字），
//   每级之间读回 DOM 字数、**X 自己的字数环**、Post 按钮状态，然后把框清空。
//
//   ⚠️ **判据已换：「Post 按钮从禁用变可用」不是「内部状态跟上」的有效信号。**
//   框里非空它就解禁，它只证明「非空」，证明不了「X 认的是这份文字」。
//   唯一有效的判据是 **X 自己的字数环**——`[role="progressbar"]` 的
//   `aria-valuenow`，映射 `floor(len/280*100)`（已用 7 个真键盘标定点确认，
//   见 docs/X_DOM_ANALYSIS.md §四.3）。**只看 Post 按钮会得出错误结论。**
//   汇总里的 `firstWorkingLevel` 用的正是那个已作废的判据，**保留但降级为
//   历史参考**——它可能指向一条其实不可靠的路径；真结论看 `ringVerdict`。
//   发布框里如果还有你自己写的东西，它会拒绝运行（不动你的草稿）。
//   全程**不点任何按钮、不提交、不发布**。
//
// 安全声明：本脚本只读观测——不点击任何按钮、不提交任何内容、不调用任何发布
// 接口。唯一的例外是上面第 5 步那个**可选**的 writeTest：它只往一个已确认
// 为空的 composer 里写几个测试字符再清空，依旧不点任何按钮。
// 网络捕获只记录 URL / 方法 / 请求头**名字** / 负载形态，**不记录 cookie /
// token 的值**。脚本跑完会把 fetch / XHR 的猴补丁还原。
//
// 实现说明（重要，改代码前先读）：
//   · 下面的分层定义是**从 plugin/content/content-x.js 逐字复制**的。
//     DevTools 控制台跑在页面**主世界**，读不到 content script 隔离世界里的
//     globalThis.__pubkitX，所以探针必须自带一份分层定义。
//     **改了 content-x.js 的选择器，必须同步改这里。**
//   · 分层复制来源：plugin/content/content-x.js（基线 commit 249bda1 / f004055，
//     复制日期 2026-11-14）
// ──────────────────────────────────────────────────────
(function () {
  'use strict';

  var BANNER = '=== X-PROBE v1 ===';
  if (window.__xProbeInstalled) {
    console.warn(BANNER, '探针已在运行，刷新页面可重跑');
    return;
  }
  window.__xProbeInstalled = true;

  // 平台契约镜像（值逐字对齐 plugin/background/platform-adapters.js 的
  // PLATFORM_TABLE，**别改值**——改了就等于和真相源漂移）。
  //
  // ⚠️ 两处返工后的语义落差，读这份镜像时必须知道（2026-11-15）：
  //   · `url`：表里这个静态值只用于**不带正文**的开页——popup 的「打开发布页」
  //     按钮、t_pubkit_skill.js 的镜像比对、以及手动档（autoInject:false）。
  //     **带正文的稿件不走它**，走 routeForPlatform 现拼的官方 Web Intent
  //     `https://x.com/intent/post?text=…&hashtags=…`（X_INTENT_BASE / xIntentUrl）。
  //   · `topicMode: 'inline'`：这个值描述的是「话题最终以什么形态出现在正文里」，
  //     **不是「插件怎么送」**。返工后 X 的话题经 intent 的 `hashtags` 参数交给
  //     X 自己展开成正文末尾的 `#科技 #AI `，content-x.js 的 applyTopics 只做
  //     校验（这个话题在不在框里），不再往正文里写 #tag、也不再点联想下拉。
  var report = {
    banner: BANNER,
    url: location.href,
    ts: new Date().toISOString(),
    loggedInGuess: null,
    loginVerdict: null,
    // 值未动（与 PLATFORM_TABLE 逐字一致）；语义落差见上方那段 ⚠️ 注释。
    contract: { url: 'https://x.com/compose/post', titleLimit: 0, textLimit: 280, imageLimit: 4, topicMode: 'inline' },
    dom: {
      inputs: [], editors: [], buttons: [], publishControls: [], counters: [],
      uploadHints: [], images: [], stateGlobals: [], cookieNames: [], truncated: {}
    },
    layerVerdicts: [],
    candidates: {},
    thumbLayers: [],
    suggestions: [],
    interactions: [],
    net: [],
    capabilities: {},
    writeTests: []
  };

  var CAP = 80;   // 每个原始快照数组的上限（时间线页元素上万，不能无限灌）

  // ── 工具（语义与 platform-shell.js 逐字对齐）──────────────
  function cssPath(el) {
    if (!(el instanceof Element)) return String(el);
    var parts = [];
    while (el && el.nodeType === 1 && parts.length < 8) {
      var seg = el.tagName.toLowerCase();
      if (el.id) { seg += '#' + el.id; parts.unshift(seg); break; }
      var tid = el.getAttribute && el.getAttribute('data-testid');
      if (tid) seg += '[data-testid="' + tid + '"]';
      var cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 3);
      if (cls.length) seg += '.' + cls.join('.');
      var p = el.parentElement;
      if (p) {
        var same = Array.prototype.filter.call(p.children, function (c) { return c.tagName === el.tagName; });
        if (same.length > 1) seg += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
      }
      parts.unshift(seg);
      el = p;
    }
    return parts.join(' > ');
  }

  function describe(el) {
    if (!el || el.nodeType !== 1) return null;
    var r = { x: 0, y: 0, w: 0, h: 0, area: 0 };
    try {
      var b = el.getBoundingClientRect();
      r = { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), area: Math.round(b.width * b.height) };
    } catch (e) { /* 忽略 */ }
    return {
      selector: cssPath(el),
      tag: el.tagName.toLowerCase(),
      visible: isVisible(el),
      id: el.id || null,
      testid: (el.getAttribute && el.getAttribute('data-testid')) || null,
      classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 6),
      placeholder: el.getAttribute('placeholder') || null,
      maxlength: el.getAttribute('maxlength') || null,
      name: el.getAttribute('name') || null,
      type: el.getAttribute('type') || null,
      accept: el.getAttribute('accept') || null,
      multiple: el.getAttribute('multiple') != null,
      contentEditable: el.getAttribute('contenteditable') || null,
      role: el.getAttribute('role') || null,
      ariaLabel: el.getAttribute('aria-label') || null,
      ariaDisabled: el.getAttribute('aria-disabled') || null,
      disabled: el.disabled != null ? !!el.disabled : null,
      spellcheck: el.getAttribute('spellcheck') || null,
      rect: r,
      text: (el.textContent || '').trim().slice(0, 40) || null
    };
  }

  // 与 platform-shell.js 的 isVisible 同一套判据：祖先链 display/visibility +
  // getClientRects。真机上 getClientRects 是权威判据。
  function isVisible(el) {
    if (!el) return false;
    if (el.hidden) return false;
    try {
      var win = el.ownerDocument && el.ownerDocument.defaultView;
      for (var node = el; node && node.nodeType === 1; node = node.parentElement) {
        var cs = win && win.getComputedStyle ? win.getComputedStyle(node) : null;
        if (cs) {
          if (cs.display === 'none') return false;
          if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
        }
      }
    } catch (e) { /* 判据退化：不因此报错 */ }
    try {
      if (el.isConnected && el.getClientRects().length > 0) return true;
    } catch (e2) { /* 同上 */ }
    return true;
  }

  function pickLargest(cands) {
    var best = null, bestArea = -1;
    for (var i = 0; i < cands.length; i++) {
      var el = cands[i];
      if (!el) continue;
      var area = 0;
      try { var r = el.getBoundingClientRect(); area = (r.width || 0) * (r.height || 0); } catch (e) { area = 0; }
      if (area > bestArea) { bestArea = area; best = el; }
    }
    return best;
  }

  // ── 以下分层定义：从 plugin/content/content-x.js 逐字复制 ──
  var LOGIN_TEXT = /(log in|sign up|sign in|登录|注册)/i;

  var BODY_LAYERS = [
    {
      name: '语义·composer 可编辑框',
      why: 'contenteditable + role=textbox（DraftJS 的标准标记）',
      find: function (scope) {
        var cands = Array.prototype.slice.call(
          scope.querySelectorAll('[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label]'));
        cands = cands.filter(function (el) { return isVisible(el); });
        return pickLargest(cands);
      }
    },
    {
      name: '语义·tweetTextarea 容器内',
      why: 'data-testid=tweetTextarea_0 是 X 发布框的稳定标记',
      find: function (scope) {
        var host = scope.querySelector('[data-testid^="tweetTextarea"]')
          || scope.querySelector('[data-testid="tweetTextarea_0"]');
        if (!host) return null;
        var el = host.querySelector('[contenteditable="true"]');
        return el && isVisible(el) ? el : null;
      }
    },
    {
      name: '类名·DraftJS 编辑器',
      why: 'public-DraftEditor-content 是 DraftJS 的根类名',
      find: function (scope) {
        var cands = Array.prototype.slice.call(
          scope.querySelectorAll('.public-DraftEditor-content[contenteditable="true"], [class*="DraftEditor-content" i]'));
        cands = cands.filter(function (el) { return isVisible(el); });
        return pickLargest(cands);
      }
    },
    {
      name: '结构·发布表单里最大的可编辑区',
      why: '页面上最大的可见 contenteditable',
      find: function (scope) {
        var cands = Array.prototype.slice.call(scope.querySelectorAll('[contenteditable="true"]'));
        cands = cands.filter(function (el) { return isVisible(el); });
        return pickLargest(cands);
      }
    }
  ];

  var FILE_LAYERS = [
    {
      name: '语义·图片文件输入',
      why: 'data-testid=fileInput / accept 里带 image',
      sel: 'input[data-testid="fileInput"], input[type="file"][accept*="image"]'
    },
    {
      name: '类名·上传文件输入',
      why: '带 upload / media 类名',
      sel: 'input[type="file"][class*="upload" i], input[type="file"][class*="media" i]'
    },
    {
      name: '结构·页面里唯一的文件输入',
      why: '页面上唯一的 input[type=file]',
      find: function (scope) {
        var inputs = scope.querySelectorAll('input[type="file"]');
        for (var i = 0; i < inputs.length; i++) {
          if (isVisible(inputs[i])) return inputs[i];
        }
        return inputs.length ? inputs[0] : null;
      }
    }
  ];

  var SUGGEST_LAYERS = [
    {
      name: '语义·话题候选列表',
      why: 'role=listbox / hashtag / suggest 类名',
      sel: '[role="listbox"], [data-testid*="hashtag" i], [class*="suggest" i]'
    },
    {
      name: '类名·下拉菜单',
      why: 'dropdown / popover 类名',
      sel: '[class*="dropdown" i], [class*="popover" i]'
    },
    {
      name: '结构·页面里的候选列表',
      why: '可见且带候选项的 ul/ol',
      find: function (scope) {
        var lists = Array.prototype.slice.call(scope.querySelectorAll('ul, ol, [role="list"]'));
        for (var i = 0; i < lists.length; i++) {
          if (isVisible(lists[i]) && lists[i].querySelectorAll('li, [role="option"]').length) {
            return lists[i];
          }
        }
        return null;
      }
    }
  ];

  var LOGIN_LAYERS = [
    {
      name: '语义·登录遮罩',
      why: '可见的登录容器 / 登录表单',
      sel: '[data-testid="loginButton"], [class*="login" i][class*="modal" i], [class*="qrcode" i]'
    },
    {
      name: '类名·登录面板',
      why: '带 login / signin 类名的容器',
      sel: '[class*="login" i], [class*="signin" i]'
    }
  ];

  // 缩略图计数的三层（countThumbnails 的复刻）——回读「图片真的进去了吗」。
  var THUMB_LAYERS = [
    {
      name: '语义·文件输入所在容器',
      why: '媒体区里已经出现的缩略图',
      count: function () {
        var fi = fileWinner();
        if (!fi) return 0;
        var c = null;
        try {
          c = fi.closest('form, [class*="media" i], [class*="upload" i], [class*="preview" i]');
        } catch (e) { c = null; }
        return c ? c.querySelectorAll('img').length : 0;
      }
    },
    {
      name: '类名·预览/缩略图容器',
      why: '页面上带 preview / thumb / media 类名的图片',
      count: function () {
        return document.querySelectorAll('[class*="preview" i] img, [class*="thumb" i] img, [class*="media" i] img').length;
      }
    },
    {
      name: '结构·新出现的 blob/data 图片',
      why: '上传后页面新增的图片',
      count: function () {
        return document.querySelectorAll('img[src^="blob:"], img[src^="data:"]').length;
      }
    }
  ];

  // ── pickLayered 复刻（platform-shell.js 的语义：命中即停 + 跳过不可见）──
  function rawFind(L, root) {
    if (!L) return null;
    try {
      if (typeof L.find === 'function') return L.find(root);
      if (L.sel) return root.querySelector(L.sel);
    } catch (e) { return null; }
    return null;
  }

  function pickLayered(layers, scope) {
    var root = scope || document;
    for (var i = 0; i < layers.length; i++) {
      var L = layers[i];
      if (!L) continue;
      var el = null;
      try { el = rawFind(L, root); } catch (e) { el = null; }
      if (!el) continue;
      if (L.match) { try { if (!L.match(el, root)) continue; } catch (e2) { continue; } }
      if (!isVisible(el)) continue;
      return { el: el, layer: L.name, why: L.why || '', selector: L.sel || '(结构兜底)' };
    }
    return null;
  }

  // 逐层记录：这一层有没有东西、东西可不可见、是不是最终赢家。
  // `hit` = 这一层单独跑能命中；`winner` = pickLayered 命中即停后真正被采用的那层。
  // winner 之后还 hit=true 的层，说明「前面层失效时它能接住」——改选择器时的重要信息。
  function verdict(group, layers, scope) {
    var root = scope || document;
    var out = { group: group, layerCount: layers.length, layers: [], winner: null };
    var winnerEl = null;
    for (var i = 0; i < layers.length; i++) {
      var L = layers[i];
      var entry = {
        index: i + 1,
        name: L.name,
        why: L.why || '',
        selector: L.sel || '(结构兜底 find)',
        matchCount: 0,
        candidates: [],
        rawFound: false,
        rawVisible: false,
        hit: false,
        el: null
      };
      var all = [];
      try { all = L.sel ? Array.prototype.slice.call(root.querySelectorAll(L.sel)) : []; } catch (e) { all = []; }
      entry.matchCount = all.length;
      entry.candidates = all.slice(0, 6).map(describe).filter(Boolean);
      var raw = rawFind(L, root);
      entry.rawFound = !!raw;
      entry.rawVisible = raw ? isVisible(raw) : false;
      if (raw && entry.rawVisible) {
        entry.hit = true;
        entry.el = describe(raw);
        if (!out.winner) { out.winner = entry; winnerEl = raw; }
      }
      out.layers.push(entry);
    }
    var real = pickLayered(layers, root);
    out.pickLayeredWinner = real ? real.layer : null;
    out.consistent = (!real === !out.winner) && (!real || !winnerEl || real.el === winnerEl);
    return out;
  }

  function findBodyElement(scope) {
    var hit = pickLayered(BODY_LAYERS, scope || document);
    return hit ? hit.el : null;
  }

  function fileWinner() {
    var hit = pickLayered(FILE_LAYERS, document);
    return hit ? hit.el : null;
  }

  function coversViewport(el, win) {
    try {
      var r = el.getBoundingClientRect();
      var w = win.innerWidth || 0, h = win.innerHeight || 0;
      if (!w || !h) return false;
      return (r.width * r.height) >= (w * h * 0.5);
    } catch (e) { return false; }
  }

  function detectLogin() {
    var win = window;
    try {
      var u = String(win.location && win.location.href || '');
      if (/\/i\/flow\/login|\/login|\/signup/i.test(u)) {
        return { hit: { layer: '语义·URL 含 login', why: u }, cover: true, via: 'url' };
      }
    } catch (e) { /* 忽略 */ }
    var hit = pickLayered(LOGIN_LAYERS, document);
    if (!hit) {
      var bodyText = '';
      try { bodyText = (document.body && document.body.textContent) || ''; } catch (e2) { bodyText = ''; }
      if (bodyText && bodyText.length < 4000 && LOGIN_TEXT.test(bodyText)) {
        return {
          hit: { layer: '语义·页面登录文案', why: '页面上出现「Log in / Sign up」' },
          cover: false, via: 'text',
          bodyTextPrefix: bodyText.slice(0, 200)
        };
      }
      return null;
    }
    var editor = findBodyElement(document);
    var cover = coversViewport(hit.el, win);
    if (editor && !cover) return null;
    return { hit: { layer: hit.layer, why: hit.why, el: describe(hit.el) }, cover: cover, via: 'layer' };
  }

  // ── S1 能力探测（纯查询，不改页面）──
  function probeCapabilities() {
    var out = {};
    try { out.execCommand = typeof document.execCommand; } catch (e) { out.execCommand = 'throws'; }
    try { out.queryCommandSupported_insertText = document.queryCommandSupported ? document.queryCommandSupported('insertText') : null; } catch (e) { out.queryCommandSupported_insertText = 'throws'; }
    try { out.DataTransfer = typeof window.DataTransfer; } catch (e) { out.DataTransfer = 'throws'; }
    try { out.ClipboardEvent = typeof window.ClipboardEvent; } catch (e) { out.ClipboardEvent = 'throws'; }
    return out;
  }

  // ── Post 按钮只读快照（**只看不点**）──────────────────────
  // 这里只读 disabled / aria-disabled / class，绝不点击。
  // ⚠️ 别把「从禁用变可用」当「DraftJS 内部状态跟上」的信号——2026-11-15 真机
  // 返工已证伪（框里非空它就解禁）。真判据是 X 自己的字数环，见 readCharRing。
  var PUBLISH_TEXT = /(发布|发表|立即发布|确认发布|投稿|post|publish|tweet)/i;
  function snapshotPublishControls() {
    var out = [];
    var sels = '[data-testid="tweetButton"], [data-testid="tweetButtonInline"], button[type="submit"], button, [role="button"]';
    document.querySelectorAll(sels).forEach(function (el) {
      if (out.length >= CAP) { report.dom.truncated.publishControls = true; return; }
      var t = (el.textContent || '').trim();
      var aria = (el.getAttribute('aria-label') || '').trim();
      var looksPublish = (t && t.length <= 12 && PUBLISH_TEXT.test(t))
        || (aria && aria.length <= 24 && PUBLISH_TEXT.test(aria))
        || (el.getAttribute('data-testid') || '').indexOf('tweetButton') === 0;
      if (!looksPublish) return;
      out.push({
        selector: cssPath(el),
        testid: el.getAttribute('data-testid') || null,
        text: t.slice(0, 24) || null,
        ariaLabel: aria || null,
        disabled: el.disabled != null ? !!el.disabled : null,
        ariaDisabled: el.getAttribute('aria-disabled'),
        classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 6),
        visible: isVisible(el),
        // platform-shell 的 isPublishControl 会拒点它——这里只标注，不点
        wouldBeRefusedBySafeClick: looksPublish
      });
    });
    return out;
  }

  // ── 字数计数器候选（X 的计数规则与我们的 text.length 不一致，这段量真实值）──
  function snapshotCounters() {
    var out = [];
    var seen = {};
    function add(el, why) {
      if (!el || el.nodeType !== 1) return;
      var key = cssPath(el);
      if (seen[key]) return;
      seen[key] = true;
      if (out.length >= 30) return;
      out.push({
        why: why,
        selector: key,
        testid: el.getAttribute('data-testid') || null,
        role: el.getAttribute('role') || null,
        ariaLabel: el.getAttribute('aria-label') || null,
        ariaLive: el.getAttribute('aria-live') || null,
        text: (el.textContent || '').trim().slice(0, 30) || null,
        visible: isVisible(el)
      });
    }
    document.querySelectorAll('[data-testid*="count" i], [data-testid*="char" i], [data-testid*="limit" i], [role="status"], [role="progressbar"], [aria-live]').forEach(function (el) { add(el, '语义：testid/role/aria-live'); });
    document.querySelectorAll('[aria-label*="character" i], [aria-label*="字" i]').forEach(function (el) { add(el, 'aria-label 提到字符数'); });
    // composer 容器里文本为纯数字的小元素
    var body = findBodyElement(document);
    if (body) {
      var scope = body.closest('form, [class*="compose" i], [data-testid="toolBar"], [role="dialog"]') || body.parentElement;
      if (scope) {
        scope.querySelectorAll('*').forEach(function (el) {
          var t = (el.textContent || '').trim();
          if (t && /^\d{1,4}$/.test(t) && el.children.length === 0) add(el, 'composer 附近纯数字文本');
        });
      }
    }
    return out;
  }

  // ── S2 DOM 快照（原始素材）──
  function snapshotDom() {
    var dom = report.dom;
    function fill(key, list, mapper) {
      var arr = dom[key];
      for (var i = 0; i < list.length && arr.length < CAP; i++) {
        var d = describe(list[i]);
        if (d) arr.push(mapper ? mapper(d, list[i]) : d);
      }
      if (arr.length >= CAP) dom.truncated[key] = true;
    }
    fill('inputs', document.querySelectorAll('input, textarea'));
    fill('editors', document.querySelectorAll('[contenteditable=""], [contenteditable="true"], [role="textbox"]'));
    document.querySelectorAll('button, [role="button"]').forEach(function (el) {
      if (dom.buttons.length >= CAP) { dom.truncated.buttons = true; return; }
      var t = (el.textContent || '').trim();
      if (t && t.length < 20) dom.buttons.push(describe(el));
    });
    document.querySelectorAll('input[type="file"]').forEach(function (el) {
      if (dom.uploadHints.length >= CAP) { dom.truncated.uploadHints = true; return; }
      dom.uploadHints.push(Object.assign(describe(el), { type: 'file-input' }));
    });
    fill('images', document.querySelectorAll('img'), function (d, el) {
      var src = '';
      try { src = el.currentSrc || el.src || ''; } catch (e) { src = ''; }
      d.srcKind = /^blob:/.test(src) ? 'blob' : (/^data:/.test(src) ? 'data' : (/^https?:/.test(src) ? 'http' : (src ? 'other' : 'empty')));
      return d;
    });
    dom.publishControls = snapshotPublishControls();
    dom.counters = snapshotCounters();
    try {
      (document.cookie || '').split(';').forEach(function (kv) {
        var n = kv.split('=')[0].trim();
        if (n) dom.cookieNames.push(n);
      });
    } catch (e) { /* 忽略 */ }
    Object.keys(window).forEach(function (k) {
      if (/__INITIAL|__STATE|__NUXT|__APP|_SSR|INITIAL_STATE/i.test(k)) {
        var v;
        try { v = typeof window[k]; } catch (e) { v = 'throws'; }
        dom.stateGlobals.push({ key: k, type: v });
      }
    });
  }

  // ── S6 候选元素明细 ──
  function snapshotCandidates() {
    var out = { truncated: {} };
    // 所有可编辑区：pickLargest 到底在跟谁比（多 composer 页面的翻车点）
    out.editables = [];
    document.querySelectorAll('[contenteditable], [role="textbox"]').forEach(function (el) {
      if (out.editables.length >= CAP) { out.truncated.editables = true; return; }
      var b = { w: 0, h: 0, area: 0 };
      try { var r = el.getBoundingClientRect(); b = { w: Math.round(r.width), h: Math.round(r.height), area: Math.round(r.width * r.height) }; } catch (e) { /* 忽略 */ }
      var blocks = 0;
      try { blocks = el.querySelectorAll('[data-block="true"], [data-contents="true"]').length; } catch (e2) { blocks = -1; }
      out.editables.push({
        selector: cssPath(el),
        visible: isVisible(el),
        area: b.area,
        rect: b,
        contentEditable: el.getAttribute('contenteditable'),
        role: el.getAttribute('role'),
        ariaLabel: el.getAttribute('aria-label'),
        placeholder: el.getAttribute('placeholder') || null,
        testid: el.getAttribute('data-testid') || null,
        classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5),
        isDraftJSRoot: /DraftEditor-content/.test(el.getAttribute('class') || ''),
        draftBlockCount: blocks,
        textLen: ((el.textContent || '').trim()).length
      });
    });
    // 所有文件输入（「一页几个 fileInput」是真机高频翻车点）
    out.fileInputs = [];
    document.querySelectorAll('input[type="file"]').forEach(function (el) {
      if (out.fileInputs.length >= CAP) { out.truncated.fileInputs = true; return; }
      var host = null;
      try {
        var c = el.closest('form, [class*="media" i], [class*="compose" i], [role="dialog"], [data-testid="tweet"], article');
        host = c ? cssPath(c) : (el.parentElement ? cssPath(el.parentElement) : null);
      } catch (e) { host = null; }
      out.fileInputs.push(Object.assign(describe(el), { hostSelector: host }));
    });
    // 话题联想下拉相关容器（打 # 之前通常是空的，这段证明「真的没有」）
    out.suggestHosts = [];
    document.querySelectorAll('[role="listbox"], [role="option"], [class*="suggest" i], [class*="dropdown" i], [class*="popover" i], [class*="typeahead" i], [class*="hashtag" i], ul, ol').forEach(function (el) {
      if (!isVisible(el)) return;
      if (out.suggestHosts.length > 40) return;
      var items = el.querySelectorAll('[role="option"], li, [class*="item" i]').length;
      out.suggestHosts.push({
        selector: cssPath(el),
        itemCount: items,
        role: el.getAttribute('role'),
        testid: el.getAttribute('data-testid') || null,
        classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5),
        text: (el.textContent || '').trim().slice(0, 60) || null
      });
    });
    // 图片 src 形态汇总（完整清单在 S9 的 dom.images）——缩略图第 3 层认不认，看这个
    out.imageSummary = { total: 0, blob: 0, data: 0, http: 0, other: 0, empty: 0 };
    document.querySelectorAll('img').forEach(function (el) {
      var src = '';
      try { src = el.currentSrc || el.src || ''; } catch (e) { src = ''; }
      var kind = /^blob:/.test(src) ? 'blob' : (/^data:/.test(src) ? 'data' : (/^https?:/.test(src) ? 'http' : (src ? 'other' : 'empty')));
      out.imageSummary.total++;
      out.imageSummary[kind]++;
    });
    return out;
  }

  function probeThumbLayers() {
    var out = [];
    for (var i = 0; i < THUMB_LAYERS.length; i++) {
      var n = 0, err = null;
      try { n = THUMB_LAYERS[i].count(); } catch (e) { err = String(e && e.message || e); }
      out.push({ index: i + 1, name: THUMB_LAYERS[i].name, why: THUMB_LAYERS[i].why, count: n, error: err });
    }
    return out;
  }

  // ── 只读观察：用户操作页面时记一笔 ──
  function watchInteractions() {
    document.addEventListener('focusin', function (e) {
      var t = e.target;
      if (!t || t.nodeType !== 1) return;
      if (!/input|textarea/i.test(t.tagName) && !t.getAttribute('contenteditable')) return;
      report.interactions.push({ t: Date.now(), type: 'focus', selector: cssPath(t), tag: t.tagName.toLowerCase() });
      if (report.interactions.length > 200) report.interactions = report.interactions.slice(-200);
    }, true);
    document.addEventListener('input', function (e) {
      var t = e.target;
      if (!t || t.nodeType !== 1) return;
      report.interactions.push({
        t: Date.now(), type: 'input', selector: cssPath(t),
        valueLen: (t.value != null ? String(t.value).length : ((t.textContent || '').trim()).length)
      });
      if (report.interactions.length > 200) report.interactions = report.interactions.slice(-200);
    }, true);
    var lastBodyText = '';
    setInterval(function () {
      var el = findBodyElement(document);
      if (!el) { lastBodyText = ''; return; }
      var txt = '';
      try { txt = (el.innerText || el.textContent || '').trim(); } catch (e) { txt = ''; }
      if (txt !== lastBodyText) {
        lastBodyText = txt;
        var chips = -1;
        try { chips = el.querySelectorAll('[data-testid*="hashtag" i], [class*="hashtag" i], [class*="topic" i]').length; } catch (e2) { chips = -1; }
        report.interactions.push({
          t: Date.now(), type: 'body-text', selector: cssPath(el),
          textLen: txt.length, prefix: txt.slice(0, 60), chipCount: chips,
          counterSnapshot: snapshotCounters().slice(0, 5)
        });
        if (report.interactions.length > 200) report.interactions = report.interactions.slice(-200);
      }
    }, 400);
  }

  // ── 话题联想下拉监视：打 # 之后冒出来的容器逐个留档 ──
  function watchSuggestions() {
    var seen = {};
    setInterval(function () {
      var hosts = document.querySelectorAll(
        '[role="listbox"], [class*="suggest" i], [class*="dropdown" i], [class*="popover" i], [class*="typeahead" i], [role="option"], [data-testid*="hashtag" i], [class*="hashtag" i]');
      for (var i = 0; i < hosts.length; i++) {
        var el = hosts[i];
        if (!isVisible(el)) continue;
        var key = cssPath(el);
        if (seen[key]) continue;
        seen[key] = true;
        var items = Array.prototype.slice.call(el.querySelectorAll('[role="option"], li, [class*="item" i]')).filter(isVisible);
        report.suggestions.push({
          t: Date.now(),
          container: describe(el),
          itemCount: items.length,
          firstItems: items.slice(0, 5).map(describe),
          matchedLayers: SUGGEST_LAYERS.filter(function (L) {
            try { return L.sel ? !!el.matches(L.sel) : false; } catch (e) { return false; }
          }).map(function (L) { return L.name; })
        });
      }
      if (report.suggestions.length > 40) report.suggestions = report.suggestions.slice(-40);
    }, 300);
  }

  // ── 网络捕获（只记形态，不记 cookie/token 的值）──
  function redact(k) { return /cookie|authorization|token|sign|xsrf|csrf|guest/i.test(k) ? '<redacted>' : '<present>'; }
  function bodyKind(b) {
    if (!b) return null;
    if (b instanceof FormData) {
      var keys = []; b.forEach(function (v, k) { keys.push(k + ':' + (v instanceof File ? 'File(' + (v.name || '') + ',' + (v.size || 0) + 'B)' : typeof v)); });
      return { kind: 'FormData', entries: keys.slice(0, 20) };
    }
    if (b instanceof File || b instanceof Blob) return { kind: (b.name ? 'File(' + b.name + ')' : 'Blob'), size: b.size };
    if (typeof b === 'string') return { kind: 'string', len: b.length, prefix: b.slice(0, 80) };
    return { kind: typeof b };
  }
  function record(entry) {
    report.net.push(entry);
    if (/upload|image|media|tweet|CreateTweet|graphql/i.test(entry.url)) {
      console.log(BANNER, '★ 媒体/发布相关请求：', JSON.stringify(entry));
    }
    if (report.net.length > 200) report.net = report.net.slice(-200);
  }
  var of = window.fetch;
  window.fetch = function (input, init) {
    try {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      record({ via: 'fetch', url: url, method: (init && init.method) || 'GET', body: bodyKind(init && init.body), ts: Date.now() });
    } catch (e) { /* 忽略 */ }
    return of.apply(this, arguments);
  };
  var oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send, osh = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__p = { method: m, url: u, headers: {} };
    return oo.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    try { if (this.__p) this.__p.headers[k] = redact(k); } catch (e) { /* 忽略 */ }
    return osh.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      record({ via: 'xhr', url: this.__p ? this.__p.url : '', method: this.__p ? this.__p.method : '', headers: this.__p ? this.__p.headers : {}, body: bodyKind(body), ts: Date.now() });
    } catch (e) { /* 忽略 */ }
    return os.apply(this, arguments);
  }

  // ── 可选的写操作探针（唯一会改页面的地方；默认不跑）─────────
  //
  // ⚠️ 历史步骤（2026-11-15 返工后）。它复刻的是 platform-shell.js 的落值路径，
  // 也就是**已被真机证伪**的三级回退（粘贴 → execCommand → 逐字）。留着只为留档：
  // 「当时量到了什么」有原始记录可查。**别再拿它的结论改代码**——X 唯一的正文
  // 路径是官方 Web Intent 预填，程序化写入每一条路都不可靠
  // （docs/X_DOM_ANALYSIS.md §四.3 / §四.4）。
  //
  // 判据（本步骤唯一要看的）：**X 自己的字数环**，不是 Post 按钮。
  // Post 按钮只要框里非空就解禁，它只证明「非空」；字数环才证明「X 认多少字」。
  //
  // 硬约束：
  //   · **不点击任何按钮**（包括 Post）——只读按钮的 disabled / aria-disabled
  //   · **不提交、不发布**——只往 composer 里塞字符
  //   · 只在 composer 为**空**时运行（有你的草稿就拒绝，不动你的东西）
  //   · 每级跑完都清空，并把清空结果回读出来
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function safeText(el) {
    try { return (el.innerText || el.textContent || ''); } catch (e) { return ''; }
  }
  function textToHtml(value) {
    var s = String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return s.replace(/\r\n|\r|\n/g, '<br>');
  }
  function fireInput(el, data, inputType) {
    try {
      var ev = new window.InputEvent('input', { bubbles: true, cancelable: false, inputType: inputType || 'insertText', data: data == null ? null : data });
      el.dispatchEvent(ev);
    } catch (e) { /* 忽略 */ }
  }
  function selectAll(el) {
    try {
      var sel = window.getSelection();
      var range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch (e) { return false; }
  }
  function placeCaretEnd(el) {
    try {
      if (el.focus) el.focus();
      var sel = window.getSelection();
      var range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch (e) { return false; }
  }
  function sameText(a, b) {
    return String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim();
  }
  // ── X 自己的字数环：唯一有效的「X 认不认这段文字」判据 ──────────
  //
  // 2026-11-15 真机返工的结论（docs/X_DOM_ANALYSIS.md §四.3）：
  //   · **DOM 读回正确 ≠ X 点发布时用的那份内部状态正确。** DraftJS 的
  //     textContent / data-block 是**渲染输出**，可以被外部写入污染；
  //     X 发布时读的是 editor state，它不跟着走。
  //   · **Post 按钮解禁同样不是有效信号**：框里非空它就解禁，只证明「非空」。
  //   · 唯一能区分「DOM 有字」与「X 认这份字」的外部信号是 composer 上方的
  //     **字数环**：`[role="progressbar"]` 的 `aria-valuenow`。
  //
  // 映射已用 7 个真键盘标定点确认：`floor(len / 280 * 100)`
  //   （真键盘 10 字 → 环 3；27 字 → 环 9；`aria-valuemax` 恒 100）
  //
  // 真机实测（同一条 execCommand 路径，换成这个判据之后）：
  //   塌缩到末尾 + insertText  → DOM 28 字 / 环 6（≈17 字）
  //   全选 + insertText        → DOM 28 字 / 环 6
  //   textContent 兜底         → DOM 28 字 / **环压根不存在**（编辑器未注册）
  //
  // 取法（2026-11-15 真机编目回来后加了一层，原来只有「距离最近」）：
  //   L1 `strategy:'scoped'`  —— `[data-testid="countdown-circle"] [role="progressbar"]`。
  //     真机编目（docs/X_DOM_ANALYSIS.md §3.5.2 第 14 行）：字数环 20×20，在
  //     toolBar 右端、Post 之前，**正文非空才出现**。限定在 testid 里取，天然
  //     碰不到页面顶部那条加载条，所以它是首选。
  //   L2 `strategy:'nearest'` —— L1 没命中才走：所有可见 `[role="progressbar"]`
  //     里按 |dy| 再 |dx| 取离 composer 中心最近的。保留为兜底：countdown-circle
  //     这个 testid 哪天被改名/换结构，距离法还能接住。
  //   两层都没命中 → `found:false` + 明确 reason。
  //
  // **L2 的尺寸否决（新判据）**：页面上带 `[role="progressbar"]` 的不止字数环，
  // 还有一条**顶部加载条**——`[data-testid="progressBar-bar"]` 所在的那个
  // `[role="progressbar"]`，600×3。**空框时只有它**（字数环压根不渲染）。裸
  // querySelectorAll 一定把它收进来，而空框时 composer 附近没有别的环，距离法会
  // 「顺利」选中它——于是「编辑器未注册」被报成一个看起来完全合法的环读数。
  // 这正是这个工具本该防的东西。判据：字数环是 20×20 的圆环，任何一边 ≤4px 的
  // 基本不可能是它（加载条 h=3 就是这一类），这种直接判 found:false，理由写明
  // 「只找到顶部加载条」——这跟「页面上一个环都没有」是两种不同的诊断，别混。
  //
  // 环**不出现**也是一种结论，不是失败：真机上 textContent 兜底那条路会把
  // 编辑器打死，环压根不渲染。
  //
  // ── 下面三个是 readCharRing 的帮手 ───────────────────────────
  // 一条 [role="progressbar"] 的规范化记录。L1（scoped）与 L2（nearest）共用，
  // 保证两条路记下来的形状一致、可以互相核对。
  function ringRecord(r) {
    var b = { x: 0, y: 0, w: 0, h: 0 };
    try { var rect = r.getBoundingClientRect(); b = { x: rect.x, y: rect.y, w: rect.width, h: rect.height }; } catch (e) { /* 忽略 */ }
    return {
      selector: cssPath(r),
      testid: r.getAttribute('data-testid') || null,
      ariaLabel: r.getAttribute('aria-label') || null,
      ariaValueNow: r.getAttribute('aria-valuenow'),
      ariaValueMax: r.getAttribute('aria-valuemax'),
      ariaValueText: r.getAttribute('aria-valuetext') || null,
      text: (r.textContent || '').trim().slice(0, 40) || null,
      box: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) }
    };
  }

  // 「这一看就不是字数环」——真机加载条 600×3，字数环 20×20。
  // 任何一边 ≤4px 都不可能是要看出进度的圆环。理由见 readCharRing 上方注释。
  function isBarNotRing(rec) {
    return !rec || !rec.box || rec.box.h <= 4 || rec.box.w <= 4;
  }

  // 选中一个环之后的收尾：读数 + 与 expected 比对 + 写 reason。L1/L2 共用，
  // 避免两条路在同一件事上给出不同措辞。
  function finishRing(out, rec, domLen) {
    var now = parseInt(rec.ariaValueNow, 10);
    out.ariaValueNow = isNaN(now) ? null : now;
    out.ariaValueMax = parseInt(rec.ariaValueMax, 10);
    if (isNaN(out.ariaValueMax)) out.ariaValueMax = null;
    out.found = true;
    if (out.ariaValueNow == null) {
      out.reason = out.strategy === 'scoped'
        ? '字数环（countdown-circle）里没有可读的 aria-valuenow'
        : '最近的环没有可读的 aria-valuenow';
      return out;
    }
    out.agree = out.ariaValueNow === out.expected;
    if (!out.agree) {
      out.reason = '环 ' + out.ariaValueNow + ' ≠ 期望 ' + out.expected
        + '（DOM ' + domLen + ' 字）——X 内部不认这段文字';
    }
    return out;
  }

  function readCharRing(el) {
    var out = {
      found: false,
      reason: '',
      strategy: null,
      domLen: 0,
      expected: null,
      ariaValueNow: null,
      ariaValueMax: null,
      agree: null,
      nearest: null,
      visibleRings: []
    };
    if (!el) { out.reason = '没有 composer 可对齐'; return out; }
    var domLen = 0;
    try { domLen = safeText(el).replace(/\s+/g, ' ').trim().length; } catch (e) { /* 忽略 */ }
    out.domLen = domLen;
    out.expected = Math.floor(domLen / 280 * 100);

    var rings = [];
    try {
      Array.prototype.forEach.call(document.querySelectorAll('[role="progressbar"]'), function (r) {
        if (!isVisible(r)) return;
        rings.push(ringRecord(r));
      });
    } catch (e) { /* 忽略 */ }

    if (!rings.length) {
      out.reason = '页面上没有可见的 [role="progressbar"]——真机上这意味编辑器没注册（textContent 兜底那条路就是这个形态）';
      return out;
    }
    out.visibleRings = rings.slice(0, 6);

    var cx = 0, cy = 0;
    try { var cr = el.getBoundingClientRect(); cx = cr.x + cr.width / 2; cy = cr.y + cr.height / 2; } catch (e) { /* 忽略 */ }
    var best = null;
    rings.forEach(function (r) {
      var rcx = r.box.x + r.box.w / 2, rcy = r.box.y + r.box.h / 2;
      var cand = { dy: Math.abs(Math.round(rcy - cy)), dx: Math.abs(Math.round(rcx - cx)), ring: r };
      if (!best || cand.dy < best.dy || (cand.dy === best.dy && cand.dx < best.dx)) best = cand;
    });
    out.nearest = { dy: best.dy, dx: best.dx, ring: best.ring };

    // ── L1：字数环的稳定标记（真机编目，§3.5.2 第 14 行）──────────
    var scoped = null;
    try {
      Array.prototype.forEach.call(
        document.querySelectorAll('[data-testid="countdown-circle"] [role="progressbar"]'),
        function (r) { if (!scoped && isVisible(r)) scoped = ringRecord(r); });
    } catch (e) { /* 判据退化：落 L2 */ }
    // 顺带按尺寸核一遍：countdown-circle 里真出现一条 ≤4px 的，那也是加载条之类
    // 的东西混进来了，不认。
    if (scoped && !isBarNotRing(scoped)) {
      out.strategy = 'scoped';
      return finishRing(out, scoped, domLen);
    }

    // ── L2：距离兜底（L1 没命中才走）+ 尺寸否决 ─────────────────
    if (isBarNotRing(best.ring)) {
      out.reason = '只找到顶部加载条，字数环未渲染（正文为空？）';
      return out;
    }
    out.strategy = 'nearest';
    return finishRing(out, best.ring, domLen);
  }

  // Post 按钮的可用性。**注意：这不是「DraftJS 内部状态跟上没有」的有效信号**
  // （2026-11-15 返工证伪）——框里非空它就解禁，只证明「非空」。这里仍读它，
  // 只为与 2026-11-15 之前的历史回贴对齐；判结论请看字数环（readCharRing）。
  // 只读 disabled / aria-disabled，**绝不点击**。
  function postEnabled() {
    var cs = snapshotPublishControls();
    for (var i = 0; i < cs.length; i++) {
      var c = cs[i];
      if (!c.visible) continue;
      var disabled = c.disabled === true || c.ariaDisabled === 'true';
      if (!disabled) return { enabled: true, via: c.testid || c.selector };
    }
    return { enabled: cs.length ? false : null, via: cs.length ? 'all-disabled' : 'no-control-found' };
  }
  function composerState(el) {
    var blocks = 0;
    try { blocks = el.querySelectorAll('[data-block="true"], [data-contents="true"]').length; } catch (e) { blocks = -1; }
    return {
      textLen: safeText(el).trim().length,
      textPrefix: safeText(el).trim().slice(0, 40),
      htmlPrefix: (el.innerHTML || '').slice(0, 160),
      draftBlockCount: blocks,
      post: postEnabled(),
      postControls: snapshotPublishControls().map(function (p) {
        return { testid: p.testid, disabled: p.disabled, ariaDisabled: p.ariaDisabled, visible: p.visible };
      }),
      counters: snapshotCounters().slice(0, 6).map(function (c) {
        return { selector: c.selector, text: c.text, ariaLabel: c.ariaLabel };
      }),
      // X 自己的字数环——**唯一有效的判据**（Post 按钮不是，见 readCharRing 注释）
      ring: readCharRing(el)
    };
  }
  // 清空 composer：先 selectAll + execCommand('delete')（走编辑器自己的路径），
  // 读回不空才退到直接写 textContent（并补 input 事件）。
  function clearComposer(el) {
    var via = 'none';
    try { if (el.focus) el.focus(); } catch (e) { /* 忽略 */ }
    selectAll(el);
    try { if (document.execCommand && document.execCommand('delete')) via = 'execCommand-delete'; } catch (e) { /* 忽略 */ }
    if (safeText(el).trim()) {
      try { el.textContent = ''; fireInput(el, '', 'deleteContentBackward'); via = 'textContent'; } catch (e2) { /* 忽略 */ }
    }
    return { via: via, residualLen: safeText(el).trim().length, empty: safeText(el).trim() === '' };
  }

  var WRITE_MARKERS = { paste: 'pubkit-probe-A', exec: 'pubkit-probe-B', type: 'pubkit' };

  async function writeTest() {
    var el = findBodyElement(document);
    if (!el) {
      var r0 = { ok: false, reason: '页面上找不到 composer（BODY_LAYERS 四层全落空），无法跑写操作探针' };
      report.writeTests.push(r0);
      console.log(BANNER, 'writeTest：', JSON.stringify(r0));
      return r0;
    }
    var before = safeText(el).trim();
    if (before) {
      var r1 = {
        ok: false,
        reason: 'composer 里已经有 ' + before.length + ' 字内容。为不动你的草稿，写操作探针拒绝运行。请先手动清空发布框再跑 window.__xProbe.writeTest()。'
      };
      report.writeTests.push(r1);
      console.log(BANNER, 'writeTest 已拒绝：', JSON.stringify(r1));
      return r1;
    }
    var result = {
      ok: true,
      composer: cssPath(el),
      levels: [],
      cleanup: null,
      note: '全程未点击任何按钮、未提交任何内容',
      criterion: '判据是 X 自己的字数环（[role="progressbar"] 的 aria-valuenow ≈ floor(len/280*100)）；'
        + 'Post 按钮解禁不是有效判据（框非空即解禁），firstWorkingLevel 已降级为历史参考'
    };
    console.log(BANNER, 'writeTest 开始：只往这个发布框写测试字符再清空，不点任何按钮、不发布。');

    // ① 粘贴：ClipboardEvent + text/html（text/plain 留空）——与 shell.pasteHtml 逐字一致
    var lv = { level: '① paste（ClipboardEvent text/html）', marker: WRITE_MARKERS.paste, before: composerState(el) };
    var dispatched = false;
    try {
      if (window.ClipboardEvent && window.DataTransfer) {
        var dt = new window.DataTransfer();
        dt.setData('text/html', textToHtml(WRITE_MARKERS.paste));
        dt.setData('text/plain', '');
        var ev = new window.ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        if (el.focus) el.focus();
        el.dispatchEvent(ev);
        dispatched = true;
      }
    } catch (e) { lv.error = String(e && e.message || e); }
    lv.dispatched = dispatched;
    await sleep(200);
    lv.after = composerState(el);
    lv.readback = safeText(el).trim();
    lv.landed = lv.readback.indexOf(WRITE_MARKERS.paste) >= 0;
    lv.cleanup = clearComposer(el);
    result.levels.push(lv);

    // ② execCommand('insertText')——与 shell.setEditableText 逐字一致（含 textContent 回退）
    var lv2 = { level: '② execCommand(insertText)', marker: WRITE_MARKERS.exec, before: composerState(el) };
    var used = 'none';
    try { if (el.focus) el.focus(); } catch (e) { /* 忽略 */ }
    selectAll(el);
    var ok2 = false;
    try { ok2 = !!(document.execCommand && document.execCommand('insertText', false, WRITE_MARKERS.exec)); } catch (e) { ok2 = false; }
    used = ok2 ? 'execCommand' : 'returned-false';
    if (!ok2 || !sameText(safeText(el), WRITE_MARKERS.exec)) {
      // 产品代码的兜底分支：直接写 textContent + 补 input 事件。
      // 对 DraftJS 来说这一支**DOM 有字但内部状态没更新**——正是要抓的现象。
      try {
        el.textContent = WRITE_MARKERS.exec;
        if (el.style) el.style.whiteSpace = 'pre-wrap';
        fireInput(el, WRITE_MARKERS.exec, 'insertText');
        used = ok2 ? 'execCommand' : 'textContent-兜底';
      } catch (e2) { /* 忽略 */ }
    }
    lv2.execResult = used;
    await sleep(120);
    lv2.after = composerState(el);
    lv2.readback = safeText(el).trim();
    lv2.landed = lv2.readback.indexOf(WRITE_MARKERS.exec) >= 0;
    lv2.cleanup = clearComposer(el);
    result.levels.push(lv2);

    // ③ 逐字敲键盘（最后一个回退路径，字符少一点免得等太久）
    var lv3 = { level: '③ typeText（逐字键盘）', marker: WRITE_MARKERS.type, before: composerState(el) };
    placeCaretEnd(el);
    for (var i = 0; i < WRITE_MARKERS.type.length; i++) {
      var ch = WRITE_MARKERS.type.charAt(i);
      try { el.dispatchEvent(new window.KeyboardEvent('keydown', { key: ch, keyCode: ch.charCodeAt(0), which: ch.charCodeAt(0), bubbles: true, cancelable: true })); } catch (e) { /* 忽略 */ }
      fireInput(el, ch, 'insertText');
      try { el.dispatchEvent(new window.KeyboardEvent('keyup', { key: ch, bubbles: true })); } catch (e2) { /* 忽略 */ }
    }
    await sleep(150);
    lv3.after = composerState(el);
    lv3.readback = safeText(el).trim();
    lv3.landed = lv3.readback.indexOf(WRITE_MARKERS.type) >= 0;
    lv3.cleanup = clearComposer(el);

    result.cleanup = lv3.cleanup;
    result.levels.push(lv3);
    result.summary = result.levels.map(function (l) {
      var post = l.after && l.after.post ? l.after.post : null;
      var ring = l.after && l.after.ring ? l.after.ring : null;
      var ringText;
      if (!ring) ringText = '环：没读到';
      else if (!ring.found) {
        // found=false 有两种形态，别让「编辑器未注册」把「正文为空」也一起代表了
        // （2026-11-15 编目：空框时页面上只有顶部加载条，字数环压根不渲染）。
        ringText = '环：不存在（' + (/顶部加载条/.test(ring.reason) ? '只找到顶部加载条' : '编辑器未注册') + '）';
      }
      else if (ring.ariaValueNow == null) ringText = '环：有但读不到 aria-valuenow';
      else ringText = '环 ' + ring.ariaValueNow + '（期望 ' + ring.expected + '）'
        + (ring.agree ? ' ✓一致' : ' ✗不一致');
      var desync = !!l.landed && !!post && post.enabled === false;
      return l.level + ' → ' + (l.landed ? 'DOM 有字' : '没落上')
        + '（读回 ' + (l.readback ? l.readback.length : 0) + ' 字）'
        + '｜' + ringText
        + '｜Post ' + (post ? (post.enabled ? '已可用' : '仍禁用') : '未知')
        + (desync ? '｜⚠️ DOM 有字但 Post 仍禁用 = DraftJS 内部状态没跟上' : '');
    });
    // 按字数环算的真结论。这是本步骤唯一该看的东西。
    result.ringVerdict = result.levels.map(function (l) {
      var ring = l.after && l.after.ring ? l.after.ring : null;
      var v = { level: l.level, domLen: l.readback ? l.readback.length : 0 };
      if (!ring) { v.verdict = '没读到环'; return v; }
      v.expected = ring.expected;
      // 哪一层选中了这个环：'scoped'（countdown-circle，首选）/'nearest'（距离兜底）。
      v.strategy = ring.strategy;
      // reason 一律带出来——found=false 的两种形态靠它区分。
      if (ring.reason) v.reason = ring.reason;
      if (!ring.found) {
        v.verdict = /顶部加载条/.test(ring.reason)
          ? '环不存在（只找到顶部加载条，字数环未渲染——正文为空？）——比「不一致」更糟'
          : '环不存在（编辑器未注册）——比「不一致」更糟';
        return v;
      }
      v.actual = ring.ariaValueNow;
      v.verdict = ring.agree
        ? '环与 DOM 一致（这是唯一可用的成功形态）'
        : '环 ' + ring.ariaValueNow + ' ≠ 期望 ' + ring.expected + '——X 不认这段文字';
      return v;
    });
    // 第一级「既落上字、又让 Post 可用」的。
    // ⚠️ **历史字段，已降级**：它的判据是「Post 解禁」，而 2026-11-15 真机返工证明
    // 这个判据无效（框非空即解禁，证明不了内部状态与 DOM 逐字一致）。字段保留只为
    // 与返工之前的历史回贴对得上号，**它会指向一条其实不可靠的路径，别拿它下结论**。
    // 真结论看上面按字数环算的 ringVerdict。
    var first = null;
    for (var k = 0; k < result.levels.length; k++) {
      var L = result.levels[k];
      if (L.landed && L.after && L.after.post && L.after.post.enabled !== false) { first = L.level; break; }
    }
    result.firstWorkingLevel = first || '三级都没让 Post 变可用（真机上要走别的路，需人工介入）';
    result.firstWorkingLevelIsStaleCriterion = true;
    result.firstWorkingLevelNote = '判据是「Post 解禁」，2026-11-15 已证伪（框非空即解禁）。'
      + '保留只为对历史回贴；结论看 ringVerdict（字数环）。';
    report.writeTests.push(result);
    console.log(BANNER, 'writeTest 结果（DOM 字数｜字数环｜Post）：', JSON.stringify(result.summary));
    console.log(BANNER, 'writeTest 按字数环的真结论：', JSON.stringify(result.ringVerdict));
    console.log(BANNER, 'writeTest 历史字段 firstWorkingLevel（判据已作废，别当结论）：', result.firstWorkingLevel);
    console.log(BANNER, 'writeTest 明细（已并入 S9 报告）：', JSON.stringify(result));
    if (!result.cleanup.empty) {
      console.log(BANNER, '⚠️ 发布框没能自动清空（残留 ' + result.cleanup.residualLen + ' 字），请手动全选删除，或按 Ctrl+Z 撤销。');
    } else {
      console.log(BANNER, '发布框已清空。若屏幕上还留着联想下拉，请按 Esc 或点页面空白处关掉。');
    }
    return result;
  }

  // 话题联想探针（可选）：往**空的** composer 里追加 '#p'，抓联想下拉。
  //
  // ⚠️ **历史留档，输出不能当结论**（2026-11-15 返工之后）：
  //   ① 它的写入路径是 `execCommand('insertText', false, '#p')`（失败则退
  //      `textContent`）——这两条**都已被真机证伪**（见上面 readCharRing 的注释
  //      与 docs/X_DOM_ANALYSIS.md §四.3），所以"追加成功"这件事本身就不代表
  //      X 内部认这段文字；
  //   ② 它要抓的目标容器（话题联想下拉）在真机上**压根不出现过**——观察探针扫了
  //      五个时点（空框 / 写完正文 / 输入 #AI / #AI 加空格 / 话题后继续写字），
  //      前两层选择器一次都没命中（X_DOM_ANALYSIS.md §三.3、§六 第 7 条）。
  //      跑这个探针得到空 `snapshots` 是**预期的正确结果**，不是"没抓到、要再试"。
  // 逻辑保持原样不改，留着只为记录"当时量到了什么"。X 的话题现在走 intent 的
  // `hashtags` 参数交给 X 自己展开，`applyTopics` 只做校验、不再点任何下拉。
  async function hashtagTest() {
    var el = findBodyElement(document);
    if (!el) {
      var r0 = { ok: false, reason: '页面上找不到 composer，无法跑话题探针' };
      report.writeTests.push(r0);
      console.log(BANNER, 'hashtagTest：', JSON.stringify(r0));
      return r0;
    }
    var before = safeText(el).trim();
    if (before) {
      var r1 = { ok: false, reason: 'composer 里已经有 ' + before.length + ' 字内容。为不动你的草稿，话题探针拒绝运行。请先手动清空发布框。' };
      report.writeTests.push(r1);
      console.log(BANNER, 'hashtagTest 已拒绝：', JSON.stringify(r1));
      return r1;
    }
    var result = { ok: true, composer: cssPath(el), appended: '#p', snapshots: [], note: '只往 composer 追加字符，未点击任何按钮、未提交任何内容' };
    console.log(BANNER, 'hashtagTest 开始：往发布框追加「#p」并抓联想下拉，不点任何按钮、不发布。');
    placeCaretEnd(el);
    var inserted = false;
    try { inserted = document.execCommand && document.execCommand('insertText', false, '#p'); } catch (e) { /* 忽略 */ }
    if (!inserted || safeText(el).indexOf('#p') < 0) {
      try { el.textContent = safeText(el) + '#p'; fireInput(el, '#p', 'insertText'); } catch (e2) { /* 忽略 */ }
    }
    result.appendVia = inserted ? 'execCommand' : 'textContent';
    for (var i = 0; i < 25; i++) {
      await sleep(100);
      var hosts = Array.prototype.slice.call(document.querySelectorAll(
        '[role="listbox"], [class*="suggest" i], [class*="dropdown" i], [class*="popover" i], [class*="typeahead" i], [role="option"], [data-testid*="hashtag" i], [class*="hashtag" i]'))
        .filter(isVisible);
      if (!hosts.length) continue;
      var items = [];
      hosts.forEach(function (h) {
        Array.prototype.slice.call(h.querySelectorAll('[role="option"], li, [class*="item" i]')).filter(isVisible).slice(0, 5).forEach(function (it) {
          items.push(describe(it));
        });
      });
      result.snapshots.push({
        at: Date.now(),
        containers: hosts.slice(0, 4).map(describe),
        itemCount: items.length,
        firstItems: items.slice(0, 5),
        matchedLayers: SUGGEST_LAYERS.filter(function (L) {
          try { return L.sel ? hosts.some(function (h) { return h.matches(L.sel); }) : false; } catch (e) { return false; }
        }).map(function (L) { return L.name; })
      });
      if (result.snapshots.length >= 3) break;
    }
    result.readback = safeText(el).trim();
    result.cleanup = clearComposer(el);
    report.writeTests.push(result);
    console.log(BANNER, 'hashtagTest 结果：', JSON.stringify({
      appendVia: result.appendVia, snapshots: result.snapshots.length, readback: result.readback, cleanup: result.cleanup
    }));
    console.log(BANNER, 'hashtagTest 明细（已并入 S9 报告）：', JSON.stringify(result));
    if (!result.cleanup.empty) {
      console.log(BANNER, '⚠️ 发布框没能自动清空（残留 ' + result.cleanup.residualLen + ' 字），请手动全选删除。');
    } else {
      console.log(BANNER, '发布框已清空。若屏幕上还留着联想下拉，请按 Esc 或点页面空白处关掉。');
    }
    return result;
  }

  // ── 跑 ──
  report.capabilities = probeCapabilities();
  snapshotDom();
  report.candidates = snapshotCandidates();
  report.thumbLayers = probeThumbLayers();
  report.loggedInGuess = /\/i\/flow\/login|\/login|\/signup/i.test(location.href) ? 'NO(在登录页)' : 'MAYBE(不在登录页，请人工确认)';
  report.loginVerdict = detectLogin();
  report.loginLayers = verdict('登录态', LOGIN_LAYERS, document);
  report.layerVerdicts = [
    verdict('正文 composer（BODY_LAYERS）', BODY_LAYERS, document),
    verdict('图片文件输入（FILE_LAYERS）', FILE_LAYERS, document),
    verdict('话题联想下拉（SUGGEST_LAYERS）', SUGGEST_LAYERS, document)
  ];
  watchInteractions();
  watchSuggestions();

  // 挂上可选写操作探针（用户不调用就永远不跑）
  window.__xProbe = {
    writeTest: writeTest,
    hashtagTest: hashtagTest,
    report: report,
    layers: { BODY_LAYERS: BODY_LAYERS, FILE_LAYERS: FILE_LAYERS, SUGGEST_LAYERS: SUGGEST_LAYERS, LOGIN_LAYERS: LOGIN_LAYERS }
  };

  function emit() {
    console.log(BANNER, '【S1 契约 / 登录态 / 能力】', JSON.stringify({
      url: report.url,
      loggedInGuess: report.loggedInGuess,
      loginVerdict: report.loginVerdict,
      loginLayers: report.loginLayers,
      capabilities: report.capabilities,
      cookieNames: report.dom.cookieNames,
      stateGlobals: report.dom.stateGlobals,
      contractExpected: report.contract
    }, null, 1));
    console.log(BANNER, '【S2 分层命中·composer】', JSON.stringify(report.layerVerdicts[0], null, 1));
    console.log(BANNER, '【S3 分层命中·文件输入】', JSON.stringify(report.layerVerdicts[1], null, 1));
    console.log(BANNER, '【S4 分层命中·话题下拉】', JSON.stringify(report.layerVerdicts[2], null, 1));
    console.log(BANNER, '【S5 Post 按钮 / 字数计数器】', JSON.stringify({
      publishControls: report.dom.publishControls,
      counters: report.dom.counters,
      note: '这段是只读快照——探针没有点过任何按钮'
    }, null, 1));
    console.log(BANNER, '【S6 候选元素明细】', JSON.stringify(report.candidates, null, 1));
    console.log(BANNER, '【S7 缩略图三层计数】', JSON.stringify(report.thumbLayers, null, 1));
    console.log(BANNER, '【S8 观察到的联想下拉 / 交互 / 网络】', JSON.stringify({
      suggestions: report.suggestions, interactions: report.interactions, net: report.net, truncated: report.dom.truncated
    }, null, 1));
  }

  emit();
  console.log(BANNER, '登录态判断：', report.loggedInGuess, '（真机以 S1 的 loginVerdict 为准）');
  console.log(BANNER, '【第 3 步】只读部分已完成（S1–S8）。请在页面上操作（都是你自己点，探针只记录）：');
  console.log(BANNER, '  a. 点发布框 → 随便打几个字 → 看清字数计数器出现在哪、长什么样 → 删掉');
  console.log(BANNER, '  b. 在发布框里打 # 加一个字母 → 等联想下拉弹出 → 点第一项 → 删掉');
  console.log(BANNER, '  ⚠️ 全程不要点「Post」。探针不会点任何按钮，也不会提交任何内容。');
  console.log(BANNER, '【第 3.5 步·可选·历史留档】想复量「程序化写入到底落不落」就再粘一行：window.__xProbe.writeTest()');
  console.log(BANNER, '  （这个问题 2026-11-15 已结案：三条路都不可靠，唯一可用的是官方 Web Intent 预填）');
  console.log(BANNER, '  （⚠️ 判据是字数环，**不是** Post 按钮解禁——只看 Post 会得出错误结论；firstWorkingLevel 是历史字段）');
  console.log(BANNER, '  （它会往**空的**发布框写几个测试字符再清空；框里有你的草稿时会拒绝运行）');
  console.log(BANNER, '  （想单独看话题联想下拉就粘：window.__xProbe.hashtagTest()）');
  console.log(BANNER, '【第 4 步】90 秒后自动输出【S9】完整报告并尝试复制到剪贴板；没跑可选步骤也能直接回贴 S1–S8。');

  setTimeout(function () {
    snapshotDom();
    report.candidates = snapshotCandidates();
    report.thumbLayers = probeThumbLayers();
    report.layerVerdicts = [
      verdict('正文 composer（BODY_LAYERS）', BODY_LAYERS, document),
      verdict('图片文件输入（FILE_LAYERS）', FILE_LAYERS, document),
      verdict('话题联想下拉（SUGGEST_LAYERS）', SUGGEST_LAYERS, document)
    ];
    report.loginVerdict = detectLogin();
    report.loginLayers = verdict('登录态', LOGIN_LAYERS, document);

    var json = JSON.stringify(report, null, 1);
    console.log(BANNER, '【S9 完整报告（复制下面整个对象回贴）】');
    console.log(json);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(json).then(function () { console.log(BANNER, '已尝试复制到剪贴板（若失败请手动全选复制）'); }, function () {});
    }
    try { window.fetch = of; } catch (e) { /* 忽略 */ }
    try { XMLHttpRequest.prototype.open = oo; XMLHttpRequest.prototype.send = os; XMLHttpRequest.prototype.setRequestHeader = osh; } catch (e) { /* 忽略 */ }
    console.log(BANNER, '完成。刷新页面可重跑。');
  }, 90000);
})();
