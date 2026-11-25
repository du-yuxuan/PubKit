// ──────────────────────────────────────────────────────
// 小红书发布页调研探针（PubKit）v2
//
// 背景：plugin/content/content-xhs.js 的五组选择器（标题 / 正文 / 文件输入 /
// 话题联想下拉 / 缩略图计数 / 登录态）是**分层猜的**，只在本地假发布页上验证过。
// 这个探针就是去真机上把「每一层到底有没有命中、命中的是哪个元素」问清楚，
// 让主控能拿着输出直接改选择器——不用再猜。
//
// 用法（照做即可；全程只读，不会点任何按钮、不会发布）：
//   1. 在**已登录**小红书创作服务平台的浏览器里打开发布页：
//      https://creator.xiaohongshu.com/publish/publish?target=image
//      （必须带 ?target=image：裸 /publish/publish 会落在「上传视频」tab，标题/正文
//        选择器全部落空；带它才落在「上传图文」tab。没登录就先登录，登录后刷新一次）
//   2. 按 F12 开开发者工具 → 切到 Console（控制台）→ 把本文件**整段**粘进去 → 回车
//   3. 屏幕上会打出【第 2 步】提示，照着在页面上做四件事（都是你自己操作）：
//      a. 点一下标题框，随便打几个字，再删掉
//      b. 点一下正文框，随便打几个字
//      c. 点上传区域，选一张图片
//      d. 在正文里打一个「#」再打一个字母，等联想下拉弹出来，点一下第一项，
//         然后把刚打的字删掉
//      —— 注意：**不要点「发布」**，任何情况下都不要点
//   4. 90 秒后自动打出完整报告（标记【S9】）并尝试复制到剪贴板；
//      把控制台里【S1】到【S9】的输出整段回贴给 PubKit 会话
//
// 安全声明：本脚本只读观测——**不点击任何按钮、不提交任何内容、不改页面**、
// 不调用任何发布接口。网络捕获只记录 URL / 方法 / 请求头**名字** / 负载形态，
// **不记录 cookie / token 的值**。脚本跑完会把 fetch / XHR 的猴补丁还原。
//
// 实现说明（重要，改代码前先读）：
//   · 下面的分层定义是**从 plugin/content/content-xhs.js 逐字复制**的。
//     DevTools 控制台跑在页面**主世界**，读不到 content script 隔离世界里的
//     globalThis.__pubkitXhs，所以探针必须自带一份分层定义。
//     **改了 content-xhs.js 的选择器，必须同步改这里**，否则探针答的就不是
//     线上代码真在问的问题。
//   · 分层复制来源：plugin/content/content-xhs.js（基线 commit 249bda1 / f004055，
//     复制日期 2026-11-14；**2026-11-15 随真机结论再同步一次**——FILE_LAYERS 第 1 层
//     改成认图片扩展名，因为真机 accept 是 `.jpg,.jpeg,.png,.webp`、不含 "image" 子串）
// ──────────────────────────────────────────────────────
(function () {
  'use strict';

  var BANNER = '=== XHS-PROBE v2 ===';
  if (window.__xhsProbeInstalled) {
    console.warn(BANNER, '探针已在运行，刷新页面可重跑');
    return;
  }
  window.__xhsProbeInstalled = true;

  var report = {
    banner: BANNER,
    url: location.href,
    ts: new Date().toISOString(),
    loggedInGuess: null,
    loginVerdict: null,
    contract: null,
    dom: {
      inputs: [], editors: [], buttons: [], uploadHints: [], stateGlobals: [],
      images: [], cookieNames: [], entryLinks: [], truncated: {}
    },
    layerVerdicts: [],
    candidates: {},
    thumbLayers: [],
    suggestions: [],
    interactions: [],
    net: [],
    capabilities: {}
  };

  var CAP = 60;   // 每个原始快照数组的上限（真机 SPA 页面元素可能上万）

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
    try { var b = el.getBoundingClientRect(); r = { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), area: Math.round(b.width * b.height) }; } catch (e) { /* 忽略 */ }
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

  // 面积最大者优先（内容脚本用同一个裁决器挑「哪个可编辑区是正文」）。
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

  // ── 以下分层定义：从 plugin/content/content-xhs.js 逐字复制 ──
  var LOGIN_TEXT = /(扫码登录|登录后|请先登录|立即登录|手机号登录)/;

  var TITLE_LAYERS = [
    {
      name: '语义·标题输入框',
      why: 'placeholder / aria-label 里带「标题」',
      sel: 'input[placeholder*="标题"], textarea[placeholder*="标题"], input[aria-label*="标题"]'
    },
    {
      name: '语义·maxlength=20',
      why: '小红书标题框的硬上限就是 20 字',
      sel: 'input[maxlength="20"], textarea[maxlength="20"]'
    },
    {
      name: '语义·标题类 name/aria',
      why: '表单字段名叫 title',
      sel: 'input[name*="title" i], textarea[name*="title" i]'
    },
    {
      name: '类名·title-input',
      why: '常见的标题框类名',
      sel: 'input[class*="title" i], textarea[class*="title" i], .title-input, .d-text[placeholder*="标题"]'
    },
    {
      name: '结构·正文区上方的输入框',
      why: '标题框在正文编辑区上方，同一个表单里',
      find: function (scope) {
        var body = findBodyElement(scope);
        if (!body) return null;
        var host = body.closest('form')
          || body.closest('[class*="publish" i]')
          || body.parentElement;
        if (!host) return null;
        var inputs = host.querySelectorAll('input[type="text"], input:not([type]), textarea');
        for (var i = 0; i < inputs.length; i++) {
          if (host === inputs[i]) continue;
          if (body.contains(inputs[i])) continue;
          if (isVisible(inputs[i])) return inputs[i];
        }
        return null;
      }
    }
  ];

  var BODY_LAYERS = [
    {
      name: '语义·contenteditable 正文区',
      why: '正文区是可见的 contenteditable',
      find: function (scope) {
        var cands = Array.prototype.slice.call(scope.querySelectorAll('[contenteditable="true"]'));
        cands = cands.filter(function (el) {
          if (!isVisible(el)) return false;
          if (isTitleish(el)) return false;
          return true;
        });
        return pickLargest(cands);
      }
    },
    {
      name: '类名·富文本编辑器',
      why: 'quill / draft / editor 类名',
      find: function (scope) {
        var cands = Array.prototype.slice.call(
          scope.querySelectorAll('.ql-editor, .contentEditable, .draft-editor, [class*="editor-kit" i]')
        );
        cands = cands.filter(function (el) { return isVisible(el) && !isTitleish(el); });
        return pickLargest(cands);
      }
    },
    {
      name: '结构·发布表单里最大的可编辑区',
      why: '页面上最大的可见 contenteditable',
      find: function (scope) {
        var cands = Array.prototype.slice.call(scope.querySelectorAll('[contenteditable]'));
        cands = cands.filter(function (el) {
          if (el.getAttribute('contenteditable') !== 'true') return false;
          if (!isVisible(el)) return false;
          if (isTitleish(el)) return false;
          return true;
        });
        return pickLargest(cands);
      }
    }
  ];

  // 图文 tab 文件输入的 accept 选择器（与 content-xhs.js 的 IMAGE_FILE_SEL 逐字一致；
  // 改一处必须改两处，否则探针答的不是线上代码在问的问题）。
  // 认扩展名的原因：真机实测小红书的 accept 是 `.jpg,.jpeg,.png,.webp`，不含 "image" 子串。
  var IMAGE_FILE_SEL = 'input[type="file"][accept*="jpg" i], input[type="file"][accept*="jpeg" i], '
    + 'input[type="file"][accept*="png" i], input[type="file"][accept*="webp" i], '
    + 'input[type="file"][accept*="image" i], input[type="file"][accept*="picture" i]';

  var FILE_LAYERS = [
    {
      name: '语义·图片文件输入',
      why: 'type=file 且 accept 里带图片扩展名（.jpg/.jpeg/.png/.webp）或 image',
      sel: IMAGE_FILE_SEL
    },
    {
      name: '类名·上传文件输入',
      why: '带 upload / image / picture 类名',
      sel: 'input[type="file"][class*="upload" i], input[type="file"][class*="image" i], input[type="file"][class*="picture" i]'
    },
    {
      name: '结构·发布表单里的文件输入',
      why: '页面里唯一的文件输入',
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
      name: '语义·候选列表',
      why: 'role=listbox / suggest / mention 类名',
      sel: '[role="listbox"], [class*="suggest" i], [class*="mention" i]'
    },
    {
      name: '类名·下拉菜单',
      why: 'dropdown / popover 类名',
      sel: '[class*="dropdown" i], [class*="popover" i], .semi-dropdown-menu'
    },
    {
      name: '结构·正文区附近的浮层',
      why: '正文区上下最近的可点击列表',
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
      why: '可见的登录容器 / 二维码',
      sel: '.login-container, .login-mask, [class*="qrcode" i], [class*="login" i][class*="mask" i]'
    },
    {
      name: '类名·登录面板',
      why: '带 login 类名的容器',
      sel: '[class*="login" i]'
    }
  ];

  // 缩略图计数的三层（countThumbnails 的复刻）——回读「图片真的进去了吗」。
  var THUMB_LAYERS = [
    {
      name: '语义·文件输入所在容器',
      why: '上传区里已经出现的缩略图',
      count: function () {
        var fi = fileWinner();
        if (!fi) return 0;
        var c = null;
        try {
          c = fi.closest('form, [class*="upload" i], [class*="preview" i], [class*="media" i], [class*="image" i]');
        } catch (e) { c = null; }
        return c ? c.querySelectorAll('img').length : 0;
      }
    },
    {
      name: '类名·预览/缩略图容器',
      why: '页面上带 preview / thumb / upload 类名的图片',
      count: function () {
        return document.querySelectorAll('[class*="preview" i] img, [class*="thumb" i] img, [class*="upload" i] img').length;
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

  function isTitleish(el) {
    if (!el) return false;
    try { if (el.closest('[class*="title" i]')) return true; } catch (e) { /* 忽略 */ }
    try { var ph = el.getAttribute('placeholder') || ''; if (ph.indexOf('标题') >= 0) return true; } catch (e2) { /* 忽略 */ }
    return false;
  }

  function findBodyElement(scope) {
    var hit = pickLayered(BODY_LAYERS, scope);
    return hit ? hit.el : null;
  }

  function fileWinner() {
    var hit = pickLayered(FILE_LAYERS, document);
    return hit ? hit.el : null;
  }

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
  // 这就是「选择器分层哪一层命中」的真机答案。
  // 注意：`hit` 表示「这一层单独跑是能命中的」；`winner` 才是 pickLayered
  // 命中即停之后真正被采用的那一层。winner 之后的 hit=true 只是说明
  // 「假如前面的层失效，这层能接住」——这是改选择器时的重要信息。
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
      try {
        all = L.sel ? Array.prototype.slice.call(root.querySelectorAll(L.sel)) : [];
      } catch (e) { all = []; }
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
    // 交叉验证：直接跑一遍复刻的 pickLayered，确认与逐层记录一致。
    var real = pickLayered(layers, root);
    out.pickLayeredWinner = real ? real.layer : null;
    out.consistent = (!real === !out.winner) && (!real || !winnerEl || real.el === winnerEl);
    return out;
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
      if (/\/login|\/sign_?in/i.test(u)) return { hit: { layer: '语义·URL 含 login', why: u }, cover: true, via: 'url' };
    } catch (e) { /* 忽略 */ }
    var hit = pickLayered(LOGIN_LAYERS, document);
    if (!hit) {
      var bodyText = '';
      try { bodyText = (document.body && document.body.textContent) || ''; } catch (e2) { bodyText = ''; }
      if (bodyText && bodyText.length < 4000 && LOGIN_TEXT.test(bodyText)) {
        return { hit: { layer: '语义·页面登录文案', why: '页面上出现「扫码登录/请先登录」' }, cover: false, via: 'text' };
      }
      return null;
    }
    var editor = findBodyElement(document);
    var cover = coversViewport(hit.el, win);
    if (editor && !cover) return null;
    return { hit: { layer: hit.layer, why: hit.why, el: describe(hit.el) }, cover: cover, via: 'layer' };
  }

  // ── S0 能力探测（决定写入路径能不能用；纯查询，不改页面）──
  function probeCapabilities() {
    var out = {};
    try { out.execCommand = typeof document.execCommand; } catch (e) { out.execCommand = 'throws'; }
    try { out.queryCommandSupported_insertText = document.queryCommandSupported ? document.queryCommandSupported('insertText') : null; } catch (e) { out.queryCommandSupported_insertText = 'throws'; }
    try { out.DataTransfer = typeof window.DataTransfer; } catch (e) { out.DataTransfer = 'throws'; }
    try { out.ClipboardEvent = typeof window.ClipboardEvent; } catch (e) { out.ClipboardEvent = 'throws'; }
    try { out.documentCookieCount = document.cookie ? document.cookie.split(';').length : 0; } catch (e) { out.documentCookieCount = 'throws'; }
    return out;
  }

  // ── S1 DOM 快照（原始素材，便于主控手工复核分层之外的细节）──
  function snapshotDom() {
    var dom = report.dom;
    // 统一带容量上限地灌一个数组（真机 SPA 页面元素可能上万，不能无限灌）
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
    // 上传线索：file input + 含「上传/图片/封面」字样的叶子元素
    document.querySelectorAll('input[type="file"]').forEach(function (el) {
      if (dom.uploadHints.length >= CAP) { dom.truncated.uploadHints = true; return; }
      dom.uploadHints.push(Object.assign(describe(el), { type: 'file-input' }));
    });
    document.querySelectorAll('*').forEach(function (el) {
      if (el.children.length) return;
      if (dom.uploadHints.length >= CAP) { dom.truncated.uploadHints = true; return; }
      var t = (el.textContent || '').trim();
      if (t && /上传|图片|封面/.test(t) && t.length < 15) dom.uploadHints.push(Object.assign(describe(el), { type: 'text-hint' }));
    });
    // 已出现的图片（缩略图计数的素材）
    fill('images', document.querySelectorAll('img'), function (d, el) {
      var src = '';
      try { src = el.currentSrc || el.src || ''; } catch (e) { src = ''; }
      d.srcKind = /^blob:/.test(src) ? 'blob' : (/^data:/.test(src) ? 'data' : (/^https?:/.test(src) ? 'http' : (src ? 'other' : 'empty')));
      d.alt = el.getAttribute('alt') || null;
      return d;
    });
    // cookie **名字**（不带值）：回答「登录态靠哪个域、content script 能不能常驻」
    try {
      (document.cookie || '').split(';').forEach(function (kv) {
        var n = kv.split('=')[0].trim();
        if (n) dom.cookieNames.push(n);
      });
    } catch (e) { /* 忽略 */ }
    // 发布入口链接（回答「登录后发布页的精确 URL」）
    document.querySelectorAll('a[href]').forEach(function (a) {
      var t = (a.textContent || '').trim();
      if (t && t.length < 12 && /发布|创作|写文章|图文/.test(t)) {
        dom.entryLinks.push({ text: t, href: a.getAttribute('href') });
      }
    });
    // SPA 状态全局（平台常把初始状态挂 window 上）
    Object.keys(window).forEach(function (k) {
      if (/__INITIAL|__STATE|__NUXT|__APP|_SSR|INITIAL_STATE/i.test(k)) {
        var v;
        try { v = typeof window[k]; } catch (e) { v = 'throws'; }
        dom.stateGlobals.push({ key: k, type: v });
      }
    });
  }

  // ── S6 候选元素明细（分层「猜错」的风险全靠这段定位）──
  function snapshotCandidates() {
    var out = { truncated: {} };
    // 所有可编辑区：pickLargest 到底在跟谁比
    out.editables = [];
    document.querySelectorAll('[contenteditable], [role="textbox"]').forEach(function (el) {
      if (out.editables.length >= CAP) { out.truncated.editables = true; return; }
      var b = { w: 0, h: 0, area: 0 };
      try { var r = el.getBoundingClientRect(); b = { w: Math.round(r.width), h: Math.round(r.height), area: Math.round(r.width * r.height) }; } catch (e) { /* 忽略 */ }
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
        titleish: isTitleish(el),
        textLen: ((el.textContent || '').trim()).length
      });
    });
    // 所有文本输入框（标题层的候选池）
    out.textInputs = [];
    document.querySelectorAll('input, textarea').forEach(function (el) {
      if (out.textInputs.length >= CAP) { out.truncated.textInputs = true; return; }
      if ((el.getAttribute('type') || 'text') === 'file') return;
      out.textInputs.push(describe(el));
    });
    // 所有文件输入（「一页几个 file input」是真机高频翻车点）
    out.fileInputs = [];
    document.querySelectorAll('input[type="file"]').forEach(function (el) {
      if (out.fileInputs.length >= CAP) { out.truncated.fileInputs = true; return; }
      var host = null;
      try {
        var c = el.closest('form, [class*="upload" i], [class*="publish" i], [class*="dialog" i], [class*="modal" i]');
        host = c ? cssPath(c) : (el.parentElement ? cssPath(el.parentElement) : null);
      } catch (e) { host = null; }
      out.fileInputs.push(Object.assign(describe(el), { hostSelector: host }));
    });
    // 话题联想下拉相关的容器（打 # 之前通常是空的，这段证明「真的没有」）
    out.suggestHosts = [];
    document.querySelectorAll('[role="listbox"], [role="option"], [class*="suggest" i], [class*="mention" i], [class*="dropdown" i], [class*="popover" i], .semi-dropdown-menu, ul, ol').forEach(function (el) {
      if (!isVisible(el)) return;
      var items = el.querySelectorAll('[role="option"], li, [class*="item" i]').length;
      out.suggestHosts.push({
        selector: cssPath(el),
        visible: true,
        itemCount: items,
        role: el.getAttribute('role'),
        testid: el.getAttribute('data-testid') || null,
        classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5),
        text: (el.textContent || '').trim().slice(0, 60) || null
      });
    });
    if (out.suggestHosts.length > 40) out.suggestHosts = out.suggestHosts.slice(0, 40);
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

  // ── S7 缩略图三层各自能数到几张 ──
  function probeThumbLayers() {
    var out = [];
    for (var i = 0; i < THUMB_LAYERS.length; i++) {
      var n = 0, err = null;
      try { n = THUMB_LAYERS[i].count(); } catch (e) { err = String(e && e.message || e); }
      out.push({ index: i + 1, name: THUMB_LAYERS[i].name, why: THUMB_LAYERS[i].why, count: n, error: err });
    }
    return out;
  }

  // ── 只读观察：用户操作页面时记一笔（证明「用户真的点了那个框」）──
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
    // 正文区文本变化（话题 chip 是否被渲染成 DOM、上传后正文是否被清等）
    var lastBodyText = '';
    setInterval(function () {
      var el = findBodyElement(document);
      if (!el) { lastBodyText = ''; return; }
      var txt = '';
      try { txt = (el.innerText || el.textContent || '').trim(); } catch (e) { txt = ''; }
      if (txt !== lastBodyText) {
        lastBodyText = txt;
        var chips = -1;
        try {
          chips = el.querySelectorAll('[class*="topic" i], [class*="tag" i], [class*="hashtag" i]').length;
        } catch (e2) { chips = -1; }
        report.interactions.push({
          t: Date.now(), type: 'body-text', selector: cssPath(el),
          textLen: txt.length, prefix: txt.slice(0, 60), chipCount: chips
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
        '[role="listbox"], [class*="suggest" i], [class*="mention" i], [class*="dropdown" i], [class*="popover" i], .semi-dropdown-menu, [role="option"], [class*="hashtag" i], [class*="topic" i]');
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
          // 这一层是不是 SUGGEST_LAYERS 的某一层能命中的
          matchedLayers: SUGGEST_LAYERS.filter(function (L) {
            try { return L.sel ? !!el.matches(L.sel) : false; } catch (e) { return false; }
          }).map(function (L) { return L.name; })
        });
      }
      if (report.suggestions.length > 40) report.suggestions = report.suggestions.slice(-40);
    }, 300);
  }

  // ── 网络捕获（只记形态，不记 cookie/token 的值）──
  function redact(k) { return /cookie|authorization|token|sign|xsrf|csrf/i.test(k) ? '<redacted>' : '<present>'; }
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
    if (/upload|image|material|file|publish|note/i.test(entry.url)) {
      console.log(BANNER, '★ 上传/发布相关请求：', JSON.stringify(entry));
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

  // ── 跑 ──
  report.capabilities = probeCapabilities();
  snapshotDom();
  report.candidates = snapshotCandidates();
  report.thumbLayers = probeThumbLayers();

  report.loggedInGuess = /login|passport/i.test(location.href) ? 'NO(在登录页)' : 'MAYBE(不在登录页，请人工确认)';
  report.loginVerdict = detectLogin();
  report.loginLayers = verdict('登录态', LOGIN_LAYERS, document);

  report.layerVerdicts = [
    verdict('标题输入框（TITLE_LAYERS）', TITLE_LAYERS, document),
    verdict('正文编辑区（BODY_LAYERS）', BODY_LAYERS, document),
    verdict('图片文件输入（FILE_LAYERS）', FILE_LAYERS, document),
    verdict('话题联想下拉（SUGGEST_LAYERS）', SUGGEST_LAYERS, document)
  ];

  watchInteractions();
  watchSuggestions();

  // 输出分段，主控按段回答问题；每段都能单独复制。
  function emit() {
    console.log(BANNER, '【S1 契约 / 登录态 / 能力】', JSON.stringify({
      url: report.url,
      loggedInGuess: report.loggedInGuess,
      loginVerdict: report.loginVerdict,
      loginLayers: report.loginLayers,
      capabilities: report.capabilities,
      cookieNames: report.dom.cookieNames,
      entryLinks: report.dom.entryLinks,
      stateGlobals: report.dom.stateGlobals,
      // ⚠️ 契约副本警告：下面这行是平台契约的**第四处**副本，只出现在 S1 输出里
      // 给人对照，**没有任何测试锁它**（t_probe_x_publish.js 不碰这个字面量）。
      // 事实源是 plugin/background/platform-adapters.js 的 PLATFORM_TABLE，
      // skill/pubkit/lib/platforms.js 是逐字镜像（有跨文件锁），plugin/popup/popup.js
      // 是残缺镜像（id/label/short/url，也有锁）。所以：改 PLATFORM_TABLE 的任何一个
      // 值（url / titleLimit / textLimit / imageLimit / topicMode）时，**记得同步这里**，
      // 否则探针会拿旧口径当真机结论对照，而它不会红。
      // 本次不修（超出范围）：探针 S1 只是给人看的对照表，不是判据来源。
      contractExpected: { url: 'https://creator.xiaohongshu.com/publish/publish?target=image', titleLimit: 20, textLimit: 1000, imageLimit: 18, topicMode: 'inline' }
    }, null, 1));
    console.log(BANNER, '【S2 分层命中·标题】', JSON.stringify(report.layerVerdicts[0], null, 1));
    console.log(BANNER, '【S3 分层命中·正文】', JSON.stringify(report.layerVerdicts[1], null, 1));
    console.log(BANNER, '【S4 分层命中·文件输入】', JSON.stringify(report.layerVerdicts[2], null, 1));
    console.log(BANNER, '【S5 分层命中·话题下拉】', JSON.stringify(report.layerVerdicts[3], null, 1));
    console.log(BANNER, '【S6 候选元素明细】', JSON.stringify(report.candidates, null, 1));
    console.log(BANNER, '【S7 缩略图三层计数】', JSON.stringify(report.thumbLayers, null, 1));
    console.log(BANNER, '【S8 观察到的联想下拉 / 交互 / 网络】', JSON.stringify({
      suggestions: report.suggestions, interactions: report.interactions, net: report.net, truncated: report.dom.truncated
    }, null, 1));
  }

  emit();
  console.log(BANNER, '登录态判断：', report.loggedInGuess, '（真机以 S1 的 loginVerdict 为准）');
  console.log(BANNER, '【第 3 步】只读部分已完成（S1–S8）。请在页面上依次操作（都是你自己点，探针只记录）：');
  console.log(BANNER, '  a. 点标题框 → 随便打几个字 → 删掉');
  console.log(BANNER, '  b. 点正文框 → 随便打几个字');
  console.log(BANNER, '  c. 点上传区域 → 选一张图片');
  console.log(BANNER, '  d. 在正文里打 # 加一个字母 → 等联想下拉弹出 → 点第一项 → 删掉刚打的字');
  console.log(BANNER, '  ⚠️ 全程不要点「发布」。探针不会点任何按钮，也不会提交任何内容。');
  console.log(BANNER, '【第 4 步】90 秒后自动输出【S9】完整报告并尝试复制到剪贴板；等不及也可以现在就回贴 S1–S8。');

  setTimeout(function () {
    // 收尾：再采一次（用户操作后 DOM 变了，缩略图/下拉要以终态为准）
    snapshotDom();
    report.candidates = snapshotCandidates();
    report.thumbLayers = probeThumbLayers();
    report.layerVerdicts = [
      verdict('标题输入框（TITLE_LAYERS）', TITLE_LAYERS, document),
      verdict('正文编辑区（BODY_LAYERS）', BODY_LAYERS, document),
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
    // 还原猴补丁，不在页面上留探针
    try { window.fetch = of; } catch (e) { /* 忽略 */ }
    try { XMLHttpRequest.prototype.open = oo; XMLHttpRequest.prototype.send = os; XMLHttpRequest.prototype.setRequestHeader = osh; } catch (e2) { /* 忽略 */ }
    console.log(BANNER, '完成。刷新页面可重跑。');
  }, 90000);
})();
