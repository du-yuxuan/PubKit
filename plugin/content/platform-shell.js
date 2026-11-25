// ──────────────────────────────────────────────────────
// PubKit 多平台内容脚本**共用外壳**（platform-shell.js）
//
// 为什么有这个文件：
//   content-xhs.js 与 content-x.js 要做同一件事——在发布页挂面板、消费
//   storage 里的产物槽、画预览卡、给「一键填入」按钮、每步回读校验、报失败、
//   幂等去重。这套骨架在微信的 content.js 里已经跑通（6000+ 行），但那一份
//   绑死了公众号编辑器的 DOM 与官方 JSAPI，**一行都不许改**（红线）。
//   把骨架复制两份到平台脚本里 = 同一份逻辑三处维护，改一处忘两处。
//   所以把「与平台无关的那部分」抽到这里，两个平台脚本只留各自的
//   **选择器分层**与**填入动作**。
//
// 与微信的关系：**不共享**。content.js 一行没动；这里另起炉灶的一套
// （面板结构、样式、状态机都简化过，只服务 xhs / x）。
//
// 加载方式：
//   · 浏览器：manifest 的 content_scripts 里排在 content-xhs.js / content-x.js
//     **之前**，同一条 content_scripts 的 js 数组 → 同一个隔离世界、同一份全局；
//     本文件把 API 挂在 globalThis.__PubKitPlatform 上。
//   · node（单测）：require 本文件 → 末尾的 module.exports。
//
// 边界：本文件**不含任何平台知识**（不知道小红书的长什么样，也不知道 X 的
// composer 是 DraftJS）。平台知识一律在各自的 content-x*.js 里。
// ──────────────────────────────────────────────────────

(function () {
  'use strict';

  var VERSION = '1.0.0';
  var ROOT_ID = 'pubkit-platform-root';
  var PENDING_KEY = 'mp_injector_pending';
  var PENDING_PREFIX = 'mp_injector_pending:';
  // 同一条产物从两条路径到达（storage.onChanged 与启动期快照）时的去重窗口。
  var DEDUP_MS = 5000;
  // 「已填过」的槽指纹留存上限（幂等用；长期编辑会话里无限攒着只是白占内存）。
  var FILLED_KEEP = 50;

  // ── 小工具 ──────────────────────────────────────────────
  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms || 0); });
  }
  function text(v) { return v == null ? '' : String(v); }
  function trim(s) { return text(s).replace(/^\s+|\s+$/g, ''); }
  function arr(v) { return Array.isArray(v) ? v : (v == null ? [] : [v]); }
  function has(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  // 「绝不代发」的红线：以下控件**永不点击**。
  //
  // 为什么要有这道闸：填入流程里确实需要点击（话题联想下拉的第一项），
  // 而这两个页面上「发布」按钮和普通按钮长得一样。万一某一步的选择器
  // 漂移到了发布按钮上，就是一次**真发布**——这是本项目最严重的红线。
  // 所以点击只有一个入口（safeClick），它先问一句「这是不是发布控件」。
  var PUBLISH_SELECTORS = [
    '[data-testid="tweetButton"]',
    '[data-testid="tweetButtonInline"]',
    'button[type="submit"]'
  ];
  var PUBLISH_TEXT = /(发布|发表|立即发布|确认发布|投稿|post|publish|tweet)/i;

  // ── 可见性 ──────────────────────────────────────────────
  //
  // 与微信 content.js 的 _isVisible 同一套判据（祖先链 display/visibility +
  // getClientRects）。为什么不能只看元素自身：一个 display:none 的容器里
  // 藏着一个 contenteditable，只查自身会把它当成可编辑区（微信的已发布文章页
  // 就是这个坑）。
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
      // 真实浏览器里这是权威判据（display:none 与游离节点都是空 rect 列表）；
      // jsdom 没有布局引擎，恒为空 → 落到下面的兜底。
      if (el.isConnected && el.getClientRects().length > 0) return true;
    } catch (e) { /* 同上 */ }
    return true;
  }

  // ── 分层选择器 ──────────────────────────────────────────
  //
  // 每一层形如 {name, why, sel?, find?, match?}：
  //   name  这一层的名字（失败提示里要写出来，用户看得懂）
  //   why   为什么这一层能代表目标（同样写进失败提示）
  //   sel   CSS 选择器
  //   find  自定义查找函数（结构兜底层用）
  //   match 命中后的额外校验（例如「不能是标题框」）
  //
  // 返回 {el, layer, why, selector}：**layer/why 是自解释的关键**——平台改版后
  // 唯一能救命的线索就是「它命中了哪一层、按什么理由命中的」。
  function pickLayered(layers, scope, opts) {
    var root = scope || (typeof document !== 'undefined' ? document : null);
    if (!root) return null;
    var o = opts || {};
    for (var i = 0; i < layers.length; i++) {
      var L = layers[i];
      if (!L) continue;
      var el = null;
      try {
        if (typeof L.find === 'function') el = L.find(root);
        else if (L.sel) el = root.querySelector(L.sel);
      } catch (e) { el = null; }
      if (!el) continue;
      if (L.match) {
        try { if (!L.match(el, root)) continue; } catch (e2) { continue; }
      }
      if (o.visibleOnly !== false && !isVisible(el)) continue;
      return {
        el: el,
        layer: L.name,
        why: L.why || '',
        selector: L.sel || (L.find ? '(结构兜底)' : '')
      };
    }
    return null;
  }

  // 从一组候选里挑「最像正文区」的那个：面积最大者优先。
  // （同一页可能有多个 contenteditable：标题、话题输入、隐藏模板。）
  function pickLargest(cands) {
    var best = null, bestArea = -1;
    for (var i = 0; i < cands.length; i++) {
      var el = cands[i];
      if (!el) continue;
      var area = 0;
      try {
        var r = el.getBoundingClientRect();
        area = (r.width || 0) * (r.height || 0);
      } catch (e) { area = 0; }
      // jsdom / 无布局时面积为 0 → 退化成「取最后一个」（DOM 序上正文区通常在标题之后）。
      if (area === 0) area = 0.0001 * (cands.length - i);
      if (area > bestArea) { bestArea = area; best = el; }
    }
    return best;
  }

  // ── 事件 ────────────────────────────────────────────────
  function fire(win, el, type, init) {
    if (!el) return false;
    var o = init || {};
    var ev = null;
    try {
      ev = new win.Event(type, { bubbles: o.bubbles !== false, cancelable: !!o.cancelable });
    } catch (e) { ev = null; }
    if (!ev) {
      try {
        ev = el.ownerDocument.createEvent('Event');
        ev.initEvent(type, true, false);
      } catch (e2) { return false; }
    }
    try { el.dispatchEvent(ev); } catch (e3) { return false; }
    return true;
  }

  function fireInput(win, el, data, inputType) {
    if (!el) return false;
    var ev = null;
    try {
      if (win.InputEvent) {
        ev = new win.InputEvent('input', {
          bubbles: true, cancelable: false,
          inputType: inputType || 'insertText',
          data: data == null ? null : data
        });
      }
    } catch (e) { ev = null; }
    if (!ev) return fire(win, el, 'input', { bubbles: true });
    try { el.dispatchEvent(ev); } catch (e2) { return fire(win, el, 'input', { bubbles: true }); }
    return true;
  }

  function fireKey(win, el, key, keyCode) {
    if (!el) return false;
    var ev = null;
    try {
      if (win.KeyboardEvent) {
        ev = new win.KeyboardEvent('keydown', {
          bubbles: true, cancelable: true, key: key,
          keyCode: keyCode || 0, which: keyCode || 0
        });
      }
    } catch (e) { ev = null; }
    if (!ev) return fire(win, el, 'keydown', { bubbles: true });
    try { el.dispatchEvent(ev); } catch (e2) { return false; }
    return true;
  }

  // ── 读值 ────────────────────────────────────────────────
  function readInputValue(el) {
    if (!el) return '';
    try {
      if (el.value != null) return String(el.value);
    } catch (e) { /* 继续 */ }
    return readEditableText(el);
  }

  // contenteditable 的可见文本。
  // innerText 是「渲染后的文本」（<br> → 换行），最接近用户看到的；jsdom 没有
  // 实现 innerText → 退回 textContent。
  function readEditableText(el) {
    if (!el) return '';
    var s = '';
    try { if (typeof el.innerText === 'string') s = el.innerText; } catch (e) { s = ''; }
    if (!s) { try { s = el.textContent || ''; } catch (e2) { s = ''; } }
    return s;
  }

  // 归一化后比较（换行/连续空白不算差异）。
  function sameText(a, b) {
    return String(a || '').replace(/\s+/g, ' ').trim()
      === String(b || '').replace(/\s+/g, ' ').trim();
  }

  // ── 写值 ────────────────────────────────────────────────
  //
  // input / textarea：用原生 setter 写值（React 受控组件只认 setter 路径，
  // 直接 el.value = x 会被 React 的状态回滚），再派发 input + change。
  function nativeValueSetter(win, el) {
    try {
      var proto = el.tagName === 'TEXTAREA'
        ? win.HTMLTextAreaElement.prototype
        : win.HTMLInputElement.prototype;
      var d = Object.getOwnPropertyDescriptor(proto, 'value');
      return (d && d.set) ? d.set : null;
    } catch (e) { return null; }
  }

  function setInputValue(win, el, value) {
    if (!el) return { ok: false, value: '' };
    var setter = nativeValueSetter(win, el);
    if (setter) { try { setter.call(el, value); } catch (e) { el.value = value; } }
    else { el.value = value; }
    fireInput(win, el, value, 'insertText');
    fire(win, el, 'change', { bubbles: true });
    return { ok: true, value: readInputValue(el) };
  }

  function selectAll(win, el) {
    try {
      var sel = win.getSelection();
      var range = win.document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch (e) { return false; }
  }

  function placeCaretEnd(win, el) {
    try {
      if (el.focus) el.focus();
      var sel = win.getSelection();
      var range = win.document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch (e) { return false; }
  }

  // 往 contenteditable 里写一整段文本。
  //
  // 主路径：focus + 全选 + execCommand('insertText')——这是唯一能让受控编辑器
  // （ProseMirror / Quill / DraftJS）真正接受文本的路径（它们的内部状态靠
  // beforeinput/input 事件同步）。
  // 回退路径：直接写 textContent（jsdom、以及不支持 execCommand 的环境）。
  // 回退时补 white-space:pre-wrap，否则换行会被渲染成空格。
  function setEditableText(win, el, value) {
    if (!el) return { ok: false, path: 'none', value: '' };
    if (el.focus) { try { el.focus(); } catch (e) { /* 忽略 */ } }
    selectAll(win, el);
    var used = 'execCommand';
    var ok = false;
    try {
      if (win.document && win.document.execCommand) {
        ok = !!win.document.execCommand('insertText', false, value);
      }
    } catch (e) { ok = false; }
    if (!ok || !sameText(readEditableText(el), value)) {
      used = 'textContent';
      try {
        el.textContent = value;
        if (el.style) el.style.whiteSpace = 'pre-wrap';
      } catch (e2) { /* 忽略 */ }
      fireInput(win, el, value, 'insertText');
    }
    return { ok: true, path: used, value: readEditableText(el) };
  }

  // 在光标处追加一段文本（话题 token 用这个路径追加）。
  function appendEditableText(win, el, value) {
    if (!el) return { ok: false, value: '' };
    placeCaretEnd(win, el);
    var ok = false;
    try {
      if (win.document && win.document.execCommand) {
        ok = !!win.document.execCommand('insertText', false, value);
      }
    } catch (e) { ok = false; }
    var now = readEditableText(el);
    if (!ok || now.indexOf(value) < 0) {
      try {
        el.textContent = now + value;
        if (el.style) el.style.whiteSpace = 'pre-wrap';
      } catch (e2) { /* 忽略 */ }
      fireInput(win, el, value, 'insertText');
      now = readEditableText(el);
    }
    return { ok: true, value: now };
  }

  // 逐字输入（最后的回退路径：粘贴与 execCommand 都不生效时）。
  function typeText(win, el, value) {
    if (!el) return false;
    placeCaretEnd(win, el);
    for (var i = 0; i < value.length; i++) {
      var ch = value.charAt(i);
      var code = ch.charCodeAt(0);
      fireKey(win, el, ch, code);
      fireInput(win, el, ch, 'insertText');
      fire(win, el, 'keyup', { bubbles: true });
    }
    return true;
  }

  // 用 ClipboardEvent 粘贴 HTML 片段。
  //
  // 为什么还留着这条路（2026-11-15 按真机实测改正，旧注释把方向写反了）：
  // X 的 composer 是 DraftJS 的 contenteditable（真机确认 data-contents /
  // DraftEditor-root / data-block / data-offset-key 都在）。实测三级落值里，
  // **execCommand('insertText') 才是能落进 DraftJS 内部状态的那一级**——结构被
  // DraftJS 自己保留并重渲染，Post 按钮从 disabled 解禁；而本函数这条 paste 路
  // （ClipboardEvent + text/html）在真机上**没落上**：事件派发成功、读回 0 字、
  // 结构原样不动、Post 保持禁用。所以旧注释里「直接 textContent 或 insertText
  // 会让内部状态与 DOM 脱节、粘贴是 DraftJS 唯一可靠路径」是反的，已作废。
  //
  // 那为什么 fillBody 仍先试它：顺序是 paste → execCommand → 逐字，**每级之后都
  // 回读校验**。真机上粘贴不落上 → 读回 0 字 → 自动落到 execCommand 那一级，
  // 顺序因此依旧成立，代价只是多一次 200ms 的探测。假页（verify23.js ③组）里
  // 命中的恰恰是 paste，所以哪条路由真能落上由回读决定，不在这里拍板。
  //
  // text/plain 置空的来历：DraftJS 优先读 text/html，留空可避免它走纯文本分支
  // 把换行吃成空格（假页实测保留了 \n\n）。真机上粘贴根本没落上，所以这条
  // 目前只是假页侧的理由，不是真机结论。
  function pasteHtml(win, el, html) {
    if (!el) return false;
    try {
      if (!win.ClipboardEvent || !win.DataTransfer) return false;
      var dt = new win.DataTransfer();
      try { dt.setData('text/html', html); } catch (e) { /* 忽略 */ }
      try { dt.setData('text/plain', ''); } catch (e2) { /* 忽略 */ }
      var ev = new win.ClipboardEvent('paste', {
        clipboardData: dt, bubbles: true, cancelable: true
      });
      if (el.focus) { try { el.focus(); } catch (e3) { /* 忽略 */ } }
      el.dispatchEvent(ev);
      return true;
    } catch (e) { return false; }
  }

  // 纯文本 → HTML 片段（粘贴路径用）。转义 + 换行 → <br>。
  function textToHtml(value) {
    var s = text(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return s.replace(/\r\n|\r|\n/g, '<br>');
  }

  // ── 点击守卫 ────────────────────────────────────────────
  function isPublishControl(el) {
    if (!el) return false;
    try {
      if (el.matches) {
        for (var i = 0; i < PUBLISH_SELECTORS.length; i++) {
          if (el.matches(PUBLISH_SELECTORS[i])) return true;
        }
      }
    } catch (e) { /* 忽略 */ }
    var t = '';
    try { t = trim(el.textContent); } catch (e2) { t = ''; }
    if (t && t.length <= 12 && PUBLISH_TEXT.test(t)) return true;
    var aria = '';
    try { aria = trim(el.getAttribute('aria-label')); } catch (e3) { aria = ''; }
    if (aria && aria.length <= 24 && PUBLISH_TEXT.test(aria)) return true;
    return false;
  }

  // 唯一的点击入口。发布控件一律拒绝。
  function safeClick(win, el) {
    if (!el) return false;
    if (isPublishControl(el)) {
      console.warn('[pubkit] 拒绝点击：这是发布控件（绝不代发）');
      return false;
    }
    try { el.click(); return true; } catch (e) { return false; }
  }

  // ── 图片 ────────────────────────────────────────────────
  //
  // 本地路径 → file:// 直取（**同微信机制**）：页面是 https 时，content script
  // 自己 fetch('file:///…') 会被浏览器拒（CORS + file 不可跨源取），
  // 所以走 service worker 的 fetchImage 通道（SW 有 file:///* 主机权限），
  // 拿回 dataURL 再转成 File。
  function pathToFileUrl(p) {
    var s = text(p);
    if (!s) return '';
    if (s.indexOf('file://') === 0) return s;
    if (/^[a-zA-Z]:[\\/]/.test(s)) return 'file:///' + s.split('\\').join('/');
    if (/^\\\\/.test(s)) return 'file://' + s.split('\\').join('/').slice(2);
    return 'file://' + s;
  }

  // ── 文件名扩展名兜底 ───────────────────────────────────
  //
  // **真机实测（2026-11-18，ego lite，小红书发布页）**：平台按**文件名扩展名**
  // 判格式（`input.upload-input` 的 accept 是 `.jpg,.jpeg,.png,.webp`，**不含 gif**），
  // 而且**不校验文件内容的魔数**——把 PNG 的字节命名成 `card-1.jpg` 照样收得下。
  // 反过来，File 名字里**没有扩展名**（内容脚本原来传的是 `pubkit-image-1`）会被
  // 整个拒收：只弹一条 toast「检测到原图为gif格式，不支持gif及其转化的图片」
  // （约 1.4s 弹出、3.5s 消失），没有缩略图、没有标题框、没有 ProseMirror。
  //
  // 所以这层兜底做在**共用外壳**里，而不是在 xhs / x 两个调用点各写一遍
  // （三处各写一遍正是「改了这处忘了那处」的漂移源头）：传入的 name 没有扩展名时
  // 按 blob 的 MIME 补，MIME 也认不出来时从来源 URL 的路径取。**已经有扩展名的
  // 名字原样返回**——调用方给的合法名字行为不变，本层不推翻它。
  var IMAGE_EXT_BY_MIME = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/pjpeg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
    'image/x-ms-bmp': '.bmp',
    'image/avif': '.avif',
    'image/tiff': '.tif',
    'image/svg+xml': '.svg'
  };

  // 「这个名字已经有扩展名了吗」——末段是 `.` + 2–5 位字母数字就算有。
  // 不校验扩展名是不是图片：那是调用方给的合法名字，兜底层不推翻它。
  function hasExt(name) {
    return /\.[A-Za-z0-9]{2,5}$/.test(text(name));
  }

  // 从 URL 的路径末段取扩展名（查询串 / 哈希先剥掉）。
  function extFromUrl(url) {
    var m = /[^/\\?#]+\.([A-Za-z0-9]{2,5})(?:[?#]|$)/.exec(text(url));
    return m ? '.' + m[1].toLowerCase() : '';
  }

  // name 没有扩展名时补一个（MIME 优先、来源 URL 兜底）；补不出来就原样返回。
  function ensureImageExt(name, mime, url) {
    var n = text(name) || 'image';
    if (hasExt(n)) return n;
    var ext = IMAGE_EXT_BY_MIME[text(mime).toLowerCase()] || extFromUrl(url) || '';
    return ext ? (n + ext) : n;
  }

  // dataURL → File。第四个参数 url 是**来源地址**（可选）：dataURL 自己的 MIME
  // 认不出来时（比如 SW 的 fetchImage 把 file:// 的 Content-Type 报成
  // application/octet-stream），还能从来源路径的末段取扩展名。
  function dataUrlToFile(win, dataUrl, name, url) {
    var m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(text(dataUrl));
    if (!m) return null;
    var mime = m[1] || 'application/octet-stream';
    var bin;
    try {
      bin = m[2] ? win.atob(m[3]) : decodeURIComponent(m[3]);
    } catch (e) { return null; }
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    try {
      // 扩展名兜底：无扩展名的名字按 MIME 补，MIME 认不出来再按来源 URL 补
      // （见上方 IMAGE_EXT_BY_MIME / ensureImageExt 的真机证据）。
      return new win.File([bytes], ensureImageExt(name, mime, url), { type: mime });
    } catch (e2) { return null; }
  }

  function fetchViaBackground(url) {
    return new Promise(function (resolve) {
      var done = false;
      function finish(v) { if (done) return; done = true; resolve(v); }
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime) { finish(null); return; }
        chrome.runtime.sendMessage({ type: 'fetchImage', url: url }, function (resp) {
          if (chrome.runtime.lastError) { finish(null); return; }
          finish(resp || null);
        });
      } catch (e) { finish(null); }
      setTimeout(function () { finish(null); }, 20000);
    });
  }

  function fetchDirect(win, url) {
    return new Promise(function (resolve) {
      var done = false;
      function finish(v) { if (done) return; done = true; resolve(v); }
      try {
        if (!win || !win.fetch) { finish(null); return; }
        win.fetch(url).then(function (r) {
          if (!r || !r.ok) { finish(null); return; }
          return r.blob().then(function (b) { finish(b); }, function () { finish(null); });
        }, function () { finish(null); });
      } catch (e) { finish(null); }
    });
  }

  // 一条图片条目（{path} / {url} / {dataUrl} / 纯字符串）→ File。
  function imageEntryToFile(win, entry, name) {
    var e = entry;
    if (typeof e === 'string') e = { url: e };
    if (!e || typeof e !== 'object') return Promise.resolve(null);
    var dataUrl = e.dataUrl || null;
    var url = e.url || null;
    var path = e.path || null;
    if (!dataUrl && path && /^data:/i.test(path)) dataUrl = path;
    if (!dataUrl && !url && path) url = pathToFileUrl(path);
    // 两条 fetch 路都把来源 url 一起传给 dataUrlToFile：MIME 认不出来时还有
    // 「来源路径末段的扩展名」这一级兜底（本地封面图走的就是这一条）。
    if (dataUrl) return Promise.resolve(dataUrlToFile(win, dataUrl, name, url));
    if (!url) return Promise.resolve(null);
    return fetchViaBackground(url).then(function (resp) {
      if (resp && resp.success && resp.dataUrl) {
        return dataUrlToFile(win, resp.dataUrl, name, url);
      }
      return fetchDirect(win, url).then(function (blob) {
        if (!blob) return null;
        try {
          // 扩展名兜底：blob.type 认不出来时从来源 URL 的路径取（同一层，见上）。
          return new win.File([blob], ensureImageExt(name, blob.type, url),
            { type: blob.type || 'image/*' });
        } catch (e) { return null; }
      });
    });
  }

  // 把 File 塞进 <input type=file> 并派发 change。
  function setInputFiles(win, input, files) {
    if (!input || !files || !files.length) return false;
    try {
      var dt = new win.DataTransfer();
      for (var i = 0; i < files.length; i++) dt.items.add(files[i]);
      try {
        input.files = dt.files;
      } catch (e) {
        try { Object.defineProperty(input, 'files', { value: dt.files, configurable: true }); }
        catch (e2) { /* 忽略 */ }
      }
      fire(win, input, 'change', { bubbles: true });
      return true;
    } catch (e) { return false; }
  }

  // 有界轮询等一个观测值达标（缩略图计数、表单渲染都走它）。
  //
  // 为什么不能固定睡眠：缩略图是**客户端渲染**的，比 composer 慢得多——
  // 2026-11-17 X 真机实测约 3 秒、2026-11-18 小红书真机实测 1–3 秒才长出缩略图，
  // 而两个平台脚本原来都只固定睡 320ms 就回读，把一次**已经成功**的上传判成
  // 「图片没落稳」：用户被叫着「重试」，而重试只会再往发布页里塞一张。
  //
  // 形状与 waitForForm / awaitLayered 同一族：有界轮询，等到就返回；超时把
  // **最后一次观测值 + 实际等了多久**交回去照实报（连等了多久一起报，别再让
  // 「媒体区还没渲染完」这种猜测冒充事实）。xhs / x 两侧共用这一份，
  // 不复制两个实现。
  //
  // read() 返回的观测对象必须带 count（数字）；layer / why 等字段原样透传，
  // 调用方直接拿去写面板详情。
  async function awaitCount(read, need, opts) {
    var o = opts || {};
    var polls = o.polls == null ? 50 : o.polls;
    var every = o.every == null ? 100 : o.every;
    var waited = 0;
    var last = read();
    for (var i = 0; i < polls && (!last || last.count < need); i++) {
      await sleep(every);
      waited += every;
      last = read();
    }
    var out = { count: last ? last.count : 0, waited: waited };
    if (last) {
      out.layer = last.layer;
      out.why = last.why;
    }
    return out;
  }

  // 有界轮询等一个**分层选择器**命中（「页面还没渲染出来」的竞争用这个）。
  //
  // 为什么必须有这一层：产物槽是 SW 开页后**立刻**写进 storage 的，而两个平台的
  // 发布页都是客户端渲染，两者没有先后保证。pickLayered 这道门只跑一次：它跑的
  // 时候元素还没渲染出来，得到的就是「页面上找不到：…」的**硬失败**——而同一个
  // URL 过几秒再点「重新填入」一切都好。真机上两个平台各败过一次：
  //   · X 2026-11-17：composer 还没渲染 →「页面上找不到：发布正文框、图片文件输入框」；
  //   · 小红书 2026-11-18：SW 开页后约 2 秒内容脚本就跑完了 fill，上传区还没出现
  //     →「页面上找不到：图片文件输入框（选择器分层全部落空，平台可能改版了）」。
  //
  // opts.needText：命中元素的文本必须非空（X 的 intent 页要等 X 自己把正文预填进去）。
  // opts.polls / opts.every：轮询轮数与间隔（默认 24 × 200ms ≈ 4.8s，有界不傻等）。
  // 超时把最后一次看到的状态交回去（可能是「元素在但框是空的」），由调用方照实报
  // ——比假装没找到更接近真相。
  async function awaitLayered(layers, doc, opts) {
    var o = opts || {};
    var needText = !!o.needText;
    var polls = o.polls == null ? 24 : o.polls;
    var every = o.every == null ? 200 : o.every;
    var hit = null;
    for (var i = 0; i < polls; i++) {
      hit = pickLayered(layers, doc);
      if (hit && (!needText || trim(readEditableText(hit.el)))) return hit;
      await sleep(every);
    }
    return hit;
  }

  // ── 面板 ────────────────────────────────────────────────
  var PANEL_CSS = [
    '#pubkit-platform-root{position:fixed;right:18px;bottom:18px;z-index:2147483000;',
    'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;',
    'font-size:13px;line-height:1.55;color:#1f2329;}',
    '#pubkit-platform-root .pkp-panel{width:320px;max-width:78vw;background:#fff;',
    'border:1px solid #e5e6eb;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.14);',
    'overflow:hidden;}',
    '#pubkit-platform-root .pkp-header{display:flex;align-items:center;justify-content:space-between;',
    'padding:9px 12px;background:#f7f8fa;border-bottom:1px solid #e5e6eb;}',
    '#pubkit-platform-root .pkp-title{font-weight:600;font-size:13px;}',
    '#pubkit-platform-root .pkp-close{border:0;background:transparent;font-size:16px;line-height:1;',
    'cursor:pointer;color:#8a9099;padding:0 2px;}',
    '#pubkit-platform-root .pkp-body{padding:10px 12px;}',
    '#pubkit-platform-root .pkp-status{font-weight:600;margin-bottom:4px;}',
    '#pubkit-platform-root .pkp-status[data-kind="ok"]{color:#00b42a;}',
    '#pubkit-platform-root .pkp-status[data-kind="warn"]{color:#ff7d00;}',
    '#pubkit-platform-root .pkp-status[data-kind="error"]{color:#f53f3f;}',
    '#pubkit-platform-root .pkp-detail{color:#86909c;font-size:12px;white-space:pre-wrap;',
    'word-break:break-word;margin-bottom:6px;}',
    '#pubkit-platform-root .pkp-card{border:1px solid #e5e6eb;border-radius:8px;padding:8px 10px;',
    'margin-bottom:8px;background:#fcfcfd;}',
    '#pubkit-platform-root .pkp-card[hidden]{display:none;}',
    '#pubkit-platform-root .pkp-card-title{font-weight:600;margin-bottom:4px;word-break:break-word;}',
    '#pubkit-platform-root .pkp-card-meta{color:#86909c;font-size:12px;display:flex;gap:10px;',
    'flex-wrap:wrap;}',
    '#pubkit-platform-root .pkp-card-notes{color:#f53f3f;font-size:12px;white-space:pre-wrap;',
    'margin-top:4px;}',
    '#pubkit-platform-root .pkp-actions{margin-top:8px;}',
    '#pubkit-platform-root .pkp-btn{border:0;border-radius:6px;padding:7px 14px;font-size:13px;',
    'cursor:pointer;background:#f2f3f5;color:#1f2329;}',
    '#pubkit-platform-root .pkp-btn[disabled]{opacity:.5;cursor:not-allowed;}',
    '#pubkit-platform-root .pkp-btn-primary{background:#165dff;color:#fff;}',
    '#pubkit-platform-root .pkp-toast{margin-top:6px;font-size:12px;color:#86909c;min-height:0;}',
    '#pubkit-platform-root .pkp-toast[hidden]{display:none;}'
  ].join('');

  function panelHtml(platform, label) {
    return '' +
      '<div class="pkp-panel" role="dialog" aria-label="PubKit ' + label + ' 面板">' +
      '<div class="pkp-header">' +
      '<span class="pkp-title">PubKit · ' + label + '</span>' +
      '<button type="button" class="pkp-close" aria-label="关闭面板">×</button>' +
      '</div>' +
      '<div class="pkp-body">' +
      '<div class="pkp-status" data-pubkit-status="waiting">等待稿件…</div>' +
      '<div class="pkp-detail" data-pubkit-detail></div>' +
      '<div class="pkp-card" data-pubkit-card hidden>' +
      '<div class="pkp-card-title" data-pubkit-card-title></div>' +
      '<div class="pkp-card-meta">' +
      '<span data-pubkit-card-tags></span><span data-pubkit-card-images></span>' +
      '</div>' +
      '<div class="pkp-card-notes" data-pubkit-card-notes></div>' +
      '</div>' +
      '<div class="pkp-actions">' +
      '<button type="button" class="pkp-btn pkp-btn-primary" data-pubkit-fill>一键填入</button>' +
      '</div>' +
      '<div class="pkp-toast" data-pubkit-toast hidden></div>' +
      '</div></div>';
  }

  // 造面板。同一页只留一个（重挂时先移除旧的）。
  function createPanel(opts) {
    var o = opts || {};
    var doc = o.doc || (typeof document !== 'undefined' ? document : null);
    if (!doc) return null;
    var win = o.win || doc.defaultView;
    var platform = o.platform || 'unknown';
    var label = o.label || platform;

    var old = doc.getElementById(ROOT_ID);
    if (old && old.parentNode) old.parentNode.removeChild(old);

    if (!doc.getElementById('pubkit-platform-style')) {
      var style = doc.createElement('style');
      style.id = 'pubkit-platform-style';
      style.textContent = PANEL_CSS;
      (doc.head || doc.documentElement).appendChild(style);
    }

    var root = doc.createElement('div');
    root.id = ROOT_ID;
    root.setAttribute('data-pubkit-platform', platform);
    root.setAttribute('data-pubkit-state', 'waiting');
    root.innerHTML = panelHtml(platform, label);
    (doc.body || doc.documentElement).appendChild(root);

    var statusEl = root.querySelector('[data-pubkit-status]');
    var detailEl = root.querySelector('[data-pubkit-detail]');
    var cardEl = root.querySelector('[data-pubkit-card]');
    var cardTitleEl = root.querySelector('[data-pubkit-card-title]');
    var cardTagsEl = root.querySelector('[data-pubkit-card-tags]');
    var cardImagesEl = root.querySelector('[data-pubkit-card-images]');
    var cardNotesEl = root.querySelector('[data-pubkit-card-notes]');
    var fillBtn = root.querySelector('[data-pubkit-fill]');
    var toastEl = root.querySelector('[data-pubkit-toast]');
    var closeBtn = root.querySelector('.pkp-close');

    var toastTimer = null;

    var panel = {
      root: root,
      win: win,
      doc: doc,
      platform: platform,

      // 主状态行。文案是用户唯一能看到的东西——写清楚「现在到哪一步了」。
      setStatus: function (msg, kind) {
        if (statusEl) {
          statusEl.textContent = text(msg);
          statusEl.setAttribute('data-kind', kind || 'info');
        }
        root.setAttribute('data-pubkit-state', kind || 'info');
        root.setAttribute('data-pubkit-status-text', text(msg));
        return panel;
      },
      setDetail: function (msg) {
        if (detailEl) detailEl.textContent = text(msg);
        return panel;
      },
      // 稿件预览卡（标题 / 话题 / 图片数 / notes）。
      setPreview: function (info) {
        var i = info || {};
        if (!cardEl) return panel;
        if (!i.title && !i.tags && !i.images && !i.notes) {
          cardEl.hidden = true;
          return panel;
        }
        cardEl.hidden = false;
        if (cardTitleEl) cardTitleEl.textContent = text(i.title) || '(无标题)';
        if (cardTagsEl) {
          cardTagsEl.textContent = (i.tags && i.tags.length)
            ? ('#' + i.tags.join(' #'))
            : '无话题';
        }
        if (cardImagesEl) {
          cardImagesEl.textContent = (i.images && i.images.length)
            ? ('图片 ' + i.images.length + ' 张')
            : '无图片';
        }
        if (cardNotesEl) cardNotesEl.textContent = text(i.notes);
        return panel;
      },
      setFillHandler: function (fn) {
        if (!fillBtn) return panel;
        fillBtn.onclick = function () {
          if (fillBtn.disabled) return;
          try { fn && fn(); } catch (e) {
            console.warn('[pubkit] 一键填入异常：', e && e.message);
          }
        };
        return panel;
      },
      setFillEnabled: function (on, label) {
        if (!fillBtn) return panel;
        fillBtn.disabled = !on;
        if (label) fillBtn.textContent = label;
        return panel;
      },
      toast: function (msg, type) {
        if (!toastEl) return panel;
        toastEl.hidden = false;
        toastEl.textContent = text(msg);
        toastEl.setAttribute('data-kind', type || 'info');
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
          toastEl.hidden = true;
          toastEl.textContent = '';
        }, 4000);
        return panel;
      },
      destroy: function () {
        try { if (root.parentNode) root.parentNode.removeChild(root); } catch (e) { /* 忽略 */ }
      }
    };

    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        root.setAttribute('data-pubkit-state', 'closed');
        root.style.display = 'none';
      });
    }
    return panel;
  }

  // ── 槽管线 ──────────────────────────────────────────────
  //
  // 与微信 content.js 同一套语义：
  //   · storage.onChanged 广播 → 所有标签页都收到 → 只有 targetTabId 等于自己
  //     的那个消费（否则多个发布页互相抢稿件）；
  //   · 启动期主动扫一次 storage（onChanged 早于 content script 加载时不会重放）；
  //   · 两条路径的去重（同一条槽的指纹在短窗口内只处理一次）；
  //   · **幂等**：成功填过的槽不再填第二遍。
  function isPendingKey(key) {
    return key === PENDING_KEY || String(key).indexOf(PENDING_PREFIX) === 0;
  }

  function createSlotPipeline(opts) {
    var o = opts || {};
    var onSlot = o.onSlot;                 // async (slot, storageKey) => {ok, ...}
    var isMine = o.isMine || function () { return true; };
    var queue = [];
    var pumping = false;
    var recent = [];                       // {fp, at}
    var filled = [];                       // 已成功填过的指纹（幂等）

    var myTabId = null, tabIdResolved = false, tabIdWaiters = [];

    function fingerprint(slot, key) {
      // 槽的身份 = 存储键 + 稿件 id + 标题 + 正文。
      //
      // 为什么**不含 writtenAt**：同一条槽可能经两条路径到达（onChanged 事件
      // 与启动期快照），两条路看到的是同一个对象，带上 writtenAt 也没问题；
      // 但「用户又导入了一遍同一篇」时 writtenAt 会变，拿它当身份就等于
      // 「每次写入都是新槽」——幂等就失效了（图片会被塞两遍）。
      // 稿件 id（draftId）才是「同一篇稿件」的稳定身份。
      return String(key || '') + '\u0000' + text(slot && slot.draftId)
        + '\u0000' + text(slot && slot.title)
        + '\u0000' + text(slot && slot.html);
    }
    function wasFilled(fp) { return filled.indexOf(fp) >= 0; }
    function markFilled(fp) {
      filled.push(fp);
      if (filled.length > FILLED_KEEP) filled.shift();
    }
    function seenRecently(fp) {
      var now = Date.now();
      var hit = false;
      for (var i = recent.length - 1; i >= 0; i--) {
        if (now - recent[i].at > DEDUP_MS) continue;
        if (recent[i].fp === fp) { hit = true; break; }
      }
      recent.push({ fp: fp, at: now });
      if (recent.length > 20) recent.shift();
      return hit;
    }

    function resolveTabId() {
      if (tabIdResolved) return Promise.resolve(myTabId);
      return new Promise(function (resolve) {
        tabIdWaiters.push(resolve);
        try {
          chrome.runtime.sendMessage({ type: 'whoAmI' }, function (resp) {
            myTabId = (resp && resp.tabId != null) ? resp.tabId : null;
            tabIdResolved = true;
            var w = tabIdWaiters; tabIdWaiters = [];
            w.forEach(function (f) { f(myTabId); });
          });
        } catch (e) {
          myTabId = null;
          tabIdResolved = true;
          var w2 = tabIdWaiters; tabIdWaiters = [];
          w2.forEach(function (f) { f(myTabId); });
        }
      });
    }

    // 这份产物是给我的吗？（targetTabId 校验）
    function isForMe(slot) {
      if (!slot) return Promise.resolve(false);
      if (slot.targetTabId == null) return Promise.resolve(true);
      return resolveTabId().then(function (id) {
        // 问不到自己的 id：放行比丢稿件好（多一个页收到总比用户点了导入
        // 什么都没发生强）。去重保证它只会被处理一次。
        if (id == null) return true;
        return slot.targetTabId === id;
      });
    }

    function pump() {
      if (pumping || !queue.length) return;
      pumping = true;
      (async function drain() {
        while (queue.length) {
          var item = queue.shift();
          try {
            var res = await onSlot(item.slot, item.key);
            if (res && res.ok) markFilled(item.fp);
          } catch (e) {
            console.warn('[pubkit] 稿件处理失败：', e && e.message);
          }
        }
        pumping = false;
      })();
    }

    function accept(key, slot) {
      if (!slot || typeof slot !== 'object') return;
      if (!slot.html) return;
      if (!isMine(slot)) return;
      var fp = fingerprint(slot, key);
      if (wasFilled(fp)) return;             // 幂等：同一槽不重复填
      if (seenRecently(fp)) return;          // 两条路径到达同一槽
      isForMe(slot).then(function (mine) {
        if (!mine) return;
        if (wasFilled(fp)) return;
        queue.push({ slot: slot, key: key, fp: fp });
        pump();
      });
    }

    function onChanged(changes, area) {
      if (area && area !== 'local') return;
      if (!changes) return;
      Object.keys(changes).forEach(function (key) {
        if (!isPendingKey(key)) return;
        var slot = changes[key] && changes[key].newValue;
        if (!slot) return;
        accept(key, slot);
      });
    }

    function start() {
      try { chrome.storage.onChanged.addListener(onChanged); } catch (e) { /* 忽略 */ }
      try {
        chrome.storage.local.get(null, function (result) {
          var all = result || {};
          Object.keys(all).forEach(function (key) {
            if (!isPendingKey(key)) return;
            accept(key, all[key]);
          });
        });
      } catch (e2) { /* 忽略 */ }
    }

    return {
      start: start,
      // 供测试/调试直接投喂一条槽（不经过 storage）。
      accept: accept,
      stop: function () {
        try { chrome.storage.onChanged.removeListener(onChanged); } catch (e) { /* 忽略 */ }
        queue.length = 0;
      }
    };
  }

  // ── 回执 ────────────────────────────────────────────────
  //
  // 与微信 content.js 的 reportDraftResult 同一条通道：content → SW →
  // 宿主写 ~/.pubkit/receipts/。宿主据此判断「稿件到底进没进发布页」。
  function reportDraftResult(slot, ok, detail, path, missing) {
    var id = slot && slot.draftId;
    if (!id) return false;
    try {
      chrome.runtime.sendMessage({
        type: 'draftResult',
        payload: {
          id: id,
          ok: !!ok,
          detail: text(detail),
          path: text(path),
          missing: text(missing)
        }
      });
      return true;
    } catch (e) { return false; }
  }

  // ── 出口 ────────────────────────────────────────────────
  var api = {
    VERSION: VERSION,
    ROOT_ID: ROOT_ID,
    // DOM
    isVisible: isVisible,
    pickLayered: pickLayered,
    pickLargest: pickLargest,
    awaitLayered: awaitLayered,
    // 事件
    fire: fire,
    fireInput: fireInput,
    fireKey: fireKey,
    // 读值 / 写值
    readInputValue: readInputValue,
    readEditableText: readEditableText,
    sameText: sameText,
    setInputValue: setInputValue,
    setEditableText: setEditableText,
    appendEditableText: appendEditableText,
    typeText: typeText,
    pasteHtml: pasteHtml,
    textToHtml: textToHtml,
    // 点击守卫
    isPublishControl: isPublishControl,
    safeClick: safeClick,
    // 图片
    pathToFileUrl: pathToFileUrl,
    dataUrlToFile: dataUrlToFile,
    imageEntryToFile: imageEntryToFile,
    setInputFiles: setInputFiles,
    ensureImageExt: ensureImageExt,
    hasExt: hasExt,
    extFromUrl: extFromUrl,
    awaitCount: awaitCount,
    fetchViaBackground: fetchViaBackground,
    // 面板
    createPanel: createPanel,
    // 槽管线
    createSlotPipeline: createSlotPipeline,
    isPendingKey: isPendingKey,
    // 回执
    reportDraftResult: reportDraftResult,
    // 工具
    sleep: sleep,
    text: text,
    trim: trim,
    arr: arr,
    has: has
  };

  if (typeof globalThis !== 'undefined') globalThis.__PubKitPlatform = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
