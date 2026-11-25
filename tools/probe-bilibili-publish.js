// ──────────────────────────────────────────────────────
// B站（哔哩哔哩）投稿页调研探针（PubKit）v1
//
// 背景：PubKit 准备把 B站 加成一个发布平台（Phase 1 = 纯调研，不写适配层）。
// 这个探针负责把「投稿页到底长什么样、能不能程序化填」一次问清，
// 让 Phase 2 的分层选择器有真机依据，不用猜。
//
// ⚠️ 与小红书 / X 探针的一处**前提差异**（改代码前先读这段）：
//   小红书 / X 探针里的分层定义是**从对应的 content script 逐字复制**的，
//   因为那两个平台的内容脚本已经存在。B站 现在**还没有**
//   `plugin/content/content-bili.js`（Phase 2 才写），所以下面的分层定义是
//   **前瞻性的**——它们是「Phase 2 应该问的问题 + 候选答案」，
//   不是线上代码的镜像。**Phase 2 写完 content-bili.js 之后，必须回来把这份
//   定义与内容脚本逐字对齐**，否则下一次探针答的就不是线上代码在问的问题。
//   （docs/BILIBILI_DOM_ANALYSIS.md 记了同一件事。）
//
// 用法（照做即可）：
//   1. 在 ego 浏览器里**登录 B站**（登录态是硬前提，见下面「登录态」段），
//      然后打开发布页：
//        https://member.bilibili.com/platform/upload/video/frame
//      （未登录时这个 URL 会 302 到 https://passport.bilibili.com/login?gourl=…，
//        页面标题变成「账号登录」——那种状态下本探针答不出任何表单问题。
//        登录完成后**刷新一次**这个页面再跑探针）
//   2. 按 F12 开开发者工具 → 切到 Console（控制台）→ 把本文件**整段**粘进去 → 回车
//   3. 只读部分会立刻打出【S1】~【S8】（这就是 Pass A：什么都没上传时的形态）。
//      屏幕会提示你接下来做两件事（**都是你自己操作，探针只记录**）：
//        a. 点页面上的「上传视频」→ 在系统文件框里选一个 3–10 秒的小视频
//           （只进**草稿箱**，绝不点「投稿」/「立即投稿」/「提交」）
//        b. 如果投稿页是分步向导，就照页面提示一步一步走到「出现标题/简介/分区」
//           那一步；哪一步要点按钮才能继续，就在回贴里说明——**不要硬点**
//   4. 上传/转码要好几分钟，90 秒的自动报告等不到终态。随时可以再粘一行：
//        window.__biliProbe.status()      → 只打印当前进度/转码/可提交快照
//        window.__biliProbe.report()      → 打印到目前为止的完整报告（S9）
//      把【S1】~【S8】+ 后续的 status()/report() 输出整段回贴给 PubKit 会话
//
// ── 可选的第 5 步（`window.__biliProbe.uploadTest(file)`，唯一被允许的写入）──
//   只在「Pass A 已经确认 input[type=file] 存在、且页面上还没有视频」时才有意义。
//   用法（把上一轮合成出来的小视频 File 传进去）：
//       window.__biliProbe.uploadTest(new File([blob], 'pubkit-bili-test.webm', {type:'video/webm'}))
//   它做的**只有**一件事：用 platform-shell.js `setInputFiles` 那套机制
//   （DataTransfer → 直接赋值 `input.files` → 派发 `change`）把文件塞进
//   原始 file input，**不点击任何按钮**。页面上已经有视频时它拒绝运行。
//   之后进度/转码状态由探针的监视器自动记录，用 status() 反复看。
//   **全程不点「投稿 / 立即投稿 / 提交」或任何等价按钮，不发布。**
//
// 安全声明：
//   · 不点击任何按钮、不提交任何内容、不调用任何发布接口。
//   · 唯一的写入是上面第 5 步那个可选的 uploadTest（往 file input 塞文件）。
//   · 网络捕获只记录 URL / 方法 / 请求头**名字** / 负载形态；
//     cookie / authorization / token 一律记 `<redacted>`；`document.cookie` 只记**名字**。
//   · 脚本跑完（report() 之后）会把 fetch / XHR 的猴补丁还原。
//
// 实现说明（重要）：
//   · cssPath / describe / isVisible / pickLargest 的语义与
//     `plugin/content/platform-shell.js` **逐字对齐**（不是复制实现，是复制判据）：
//     祖先链 display/visibility + getClientRects，真机上 getClientRects 是权威判据。
//   · B站 上传器是自定义组件，file input **可能在 shadow root 里**，
//     所以本探针多带一个 `deepQuery`（跨 shadow root 查询）和 `shadowDepth`
//     （元素藏在几层阴影里）。小红书的探针没有这两个，这是 B站 特有的问题。
// ──────────────────────────────────────────────────────
(function () {
  'use strict';

  var BANNER = '=== BILI-PROBE v1 ===';
  if (window.__biliProbeInstalled) {
    console.warn(BANNER, '探针已在运行，刷新页面可重跑');
    return;
  }
  window.__biliProbeInstalled = true;

  var report = {
    banner: BANNER,
    url: location.href,
    ts: new Date().toISOString(),
    phase1Blocker: null,
    loginVerdict: null,
    loginLayers: null,
    contract: null,
    dom: {
      inputs: [], editors: [], buttons: [], uploadHints: [], stateGlobals: [],
      images: [], videos: [], cookieNames: [], entryLinks: [], selects: [],
      shadowHosts: [], truncated: {}
    },
    layerVerdicts: [],
    candidates: {},
    tid: { selects: [], comboboxes: [], transitions: [] },
    progress: { samples: [], states: [], submit: [], submittableSignal: null },
    antiAutomation: [],
    interactions: [],
    net: [],
    capabilities: {}
  };

  var CAP = 80;   // 每个原始快照数组的上限（真机 SPA 页面元素可能上万）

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
      shadowDepth: shadowDepth(el),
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
      disabled: el.disabled === true,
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

  // ── B站 特有：跨 shadow root 查询 + 阴影层数 ──
  // 为什么必须有：B站 上传器是自定义 Web Component，file input 可能被藏在
  // shadow root 里（含 closed shadow root——那种连 querySelector 都进不去，
  // 只能靠宿主元素的属性反推）。这两个函数就是要把「藏在阴影里」这件事量出来。
  function deepQuery(sel, root) {
    var out = [];
    var visitedRoots = [];
    function walk(node) {
      if (!node) return;
      var list;
      try { list = node.querySelectorAll(sel); } catch (e) { list = []; }
      for (var i = 0; i < list.length; i++) if (out.indexOf(list[i]) < 0) out.push(list[i]);
      var hosts;
      try { hosts = node.querySelectorAll('*'); } catch (e2) { hosts = []; }
      for (var j = 0; j < hosts.length; j++) {
        var el = hosts[j];
        if (el.shadowRoot && visitedRoots.indexOf(el.shadowRoot) < 0) {
          visitedRoots.push(el.shadowRoot);
          walk(el.shadowRoot);
        }
      }
    }
    walk(root || document);
    return out;
  }

  // 元素被几层 shadow root 包着（0 = 在普通 DOM 里）。
  function shadowDepth(el) {
    var d = 0, n = el;
    try {
      while (n && n.getRootNode) {
        var r = n.getRootNode();
        if (r && r !== document && r.host) { d++; n = r.host; } else break;
      }
    } catch (e) { /* 忽略 */ }
    return d;
  }

  // 页面上一共有多少个自定义元素带 shadowRoot（含 closed 的检测不到，只能列宿主）。
  function shadowHosts() {
    var out = [];
    var all = document.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      if (all[i].shadowRoot) {
        out.push({
          selector: cssPath(all[i]),
          tag: all[i].tagName.toLowerCase(),
          id: all[i].id || null,
          classes: (all[i].getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 4),
          mode: 'open',
          childCount: (function () { try { return all[i].shadowRoot.querySelectorAll('*').length; } catch (e) { return -1; } })()
        });
      }
      if (out.length >= CAP) break;
    }
    return out;
  }

  // ── 分层定义（前瞻性：Phase 2 的 content-bili.js 必须与这里逐字对齐）──

  // 登录态：B站 的信号与小红书完全不同——小红书看创作平台的登录容器，
  // B站 看右上角「立即登录」按钮在不在、头像在不在。cookie 只能按名字看
  // （SESSDATA / DedeUserID 是 HttpOnly，document.cookie 里本来就没有；
  //  bili_jct 不是 HttpOnly，但它**未登录时也拿不到**，只能当正向信号用）。
  var LOGIN_LAYERS = [
    {
      name: '语义·已登录头像',
      why: '右上角头像节点（登录后才渲染）',
      sel: '.bili-avatar, #nav-userface, .header-avatar-wrap img, .right-entry .bili-avatar-img'
    },
    {
      name: '语义·登录按钮（未登录信号）',
      why: '右上角「立即登录」按钮可见 = 未登录',
      sel: '.login-btn, .right-entry .login-btn, [class*="login-btn" i]'
    },
    {
      name: '语义·URL 含 passport/login',
      why: '被重定向到登录页',
      find: function () {
        return /passport\.bilibili\.com|bilibili\.com\/login/i.test(location.href) ? document.body : null;
      }
    },
    {
      name: '语义·页面登录文案',
      why: '页面上出现「立即登录 / 登录后你可以 / 扫码登录」',
      find: function () {
        var t = '';
        try { t = (document.body && (document.body.innerText || document.body.textContent)) || ''; } catch (e) { t = ''; }
        return /立即登录|登录后你可以|扫码登录|请先登录/.test(t) ? document.body : null;
      }
    }
  ];

  // 视频文件输入——**本次调研最重要的一个问题**。
  // B站 上传器是自定义组件，input[type=file] 可能在 shadow root 里、
  // 可能被 display:none 藏着只由拖放区触发。三层分别问：
  //   L1 语义（accept 里认视频扩展名）
  //   L2 语义（上传器类名，含跨 shadow root）
  //   L3 结构（页面第一个 file input）
  var VIDEO_FILE_SEL = 'input[type="file"][accept*="mp4" i], input[type="file"][accept*="mov" i], '
    + 'input[type="file"][accept*="flv" i], input[type="file"][accept*="avi" i], '
    + 'input[type="file"][accept*="wmv" i], input[type="file"][accept*="mkv" i], '
    + 'input[type="file"][accept*="webm" i], input[type="file"][accept*="video" i]';

  var FILE_LAYERS = [
    {
      name: '语义·视频文件输入',
      why: 'type=file 且 accept 里带视频扩展名（.mp4/.mov/.flv/…）或 video',
      sel: VIDEO_FILE_SEL,
      deep: true
    },
    {
      name: '语义·上传器内部文件输入',
      why: '上传器容器里的 file input（跨 shadow root 查）',
      sel: 'input[type="file"][class*="upload" i], [class*="upload" i] input[type="file"], '
        + '[class*="bcc" i] input[type="file"], [class*="bili-upload" i] input[type="file"], '
        + '[class*="uploader" i] input[type="file"]',
      deep: true
    },
    {
      name: '结构·页面第一个文件输入',
      why: '兜底：页面里第一个 file input（可能不是视频那个）',
      find: function (scope) {
        var inputs = deepQuery('input[type="file"]', scope);
        for (var i = 0; i < inputs.length; i++) if (isVisible(inputs[i])) return inputs[i];
        return inputs.length ? inputs[0] : null;
      }
    }
  ];

  // 拖放区：如果页面唯一的 File 入口是拖放（没有可见/可编程的 file input），
  // 那 setInputFiles 这条路直接废掉——这是本次调研要回答的核心问题之一。
  var DROPZONE_LAYERS = [
    { name: '语义·拖放区类名', why: 'drag / dropzone / drop-area 类名', sel: '[class*="drag" i], [class*="dropzone" i], [class*="drop-area" i], [class*="drop-zone" i]' },
    { name: '语义·上传引导文案', why: '「拖拽视频到此处 / 上传视频」文案所在容器', sel: '[class*="upload" i]' }
  ];

  var TITLE_LAYERS = [
    {
      name: '语义·标题输入框',
      why: 'placeholder / aria-label 里带「标题」',
      sel: 'input[placeholder*="标题"], textarea[placeholder*="标题"], input[aria-label*="标题"], textarea[aria-label*="标题"]'
    },
    {
      name: '语义·maxlength=80',
      why: 'B站 标题上限是 80 字（**待验**：真机 maxlength 可能不带值或由 JS 设）',
      sel: 'input[maxlength="80"], textarea[maxlength="80"]'
    },
    {
      name: '语义·标题类 name',
      why: '表单字段名叫 title',
      sel: 'input[name*="title" i], textarea[name*="title" i]'
    },
    {
      name: '类名·title-input',
      why: '常见的标题框类名',
      sel: 'input[class*="title" i], textarea[class*="title" i], .title-input, [class*="video-title" i] input'
    },
    {
      name: '结构·投稿表单里第一个文本输入框',
      why: '结构兜底：投稿容器里第一个可见 text input / textarea',
      find: function (scope) {
        var host = document.querySelector('[class*="upload" i], [class*="publish" i], [class*="submit" i], form');
        var root = host || scope;
        var inputs = deepQuery('input[type="text"], input:not([type]), textarea', root);
        for (var i = 0; i < inputs.length; i++) {
          if (isVisible(inputs[i])) return inputs[i];
        }
        return null;
      }
    }
  ];

  // 简介 / 简介正文。B站 的简介可能是 textarea（带字数统计）而不是 contenteditable，
  // 所以正文层必须同时覆盖两种形态。
  var DESC_LAYERS = [
    {
      name: '语义·简介输入框',
      why: 'placeholder / aria-label 里带「简介」「填写简介」',
      sel: 'textarea[placeholder*="简介"], input[placeholder*="简介"], '
        + 'textarea[aria-label*="简介"], input[aria-label*="简介"], '
        + '[contenteditable="true"][aria-label*="简介"], [role="textbox"][aria-label*="简介"]'
    },
    {
      name: '语义·简介类容器',
      why: 'desc / introduction / brief 类名里的可编辑区',
      sel: '[class*="desc" i] textarea, [class*="introduction" i] textarea, '
        + '[class*="brief" i] textarea, [class*="desc" i] [contenteditable="true"], '
        + '[class*="introduction" i] [contenteditable="true"]'
    },
    {
      name: '结构·全页最大的非标题可编辑区',
      why: '标题框排除后面积最大的可编辑区（textarea 与 contenteditable 都参与）',
      find: function (scope) {
        var cands = deepQuery('textarea, [contenteditable="true"], [role="textbox"]', scope).filter(function (el) {
          if (!isVisible(el)) return false;
          if (isTitleish(el)) return false;
          var ph = el.getAttribute && (el.getAttribute('placeholder') || '');
          if (ph && ph.indexOf('标题') >= 0) return false;
          return true;
        });
        return pickLargest(cands);
      }
    }
  ];

  // 分区（两级）。B站 的分区是「主分区 → 子分区」联动：第二级的候选**通常**是
  // 选了第一级之后才拿到的（静态列表 or 接口拉取，本次调研要量的就是这件事）。
  var TID_LAYERS = [
    {
      name: '语义·主分区选择器',
      why: '分区标签附近的 select / combobox',
      sel: 'select[name*="tid" i], [class*="tid" i] select, [class*="type" i] select, '
        + '[class*="partition" i] select, [class*="category" i] select'
    },
    {
      name: '语义·分区下拉触发器',
      why: '分区附近的 role=combobox / 自定义下拉',
      sel: '[role="combobox"], [class*="select" i][role="combobox"], [class*="dropdown" i]'
    },
    {
      name: '语义·「分区」文案所在行',
      why: '文本含「分区」的容器里的第一个可交互控件',
      find: function (scope) {
        var rows = deepQuery('*', scope);
        for (var i = 0; i < rows.length; i++) {
          var el = rows[i];
          if (el.children.length) continue;
          var t = '';
          try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
          if (t !== '分区' && t !== '选择分区' && t !== '投稿分区') continue;
          var p = el.parentElement;
          for (var d = 0; d < 4 && p; d++) {
            var c = p.querySelector('select, [role="combobox"], [class*="select" i], [class*="dropdown" i]');
            if (c) return c;
            p = p.parentElement;
          }
        }
        return null;
      }
    }
  ];

  // 标签。B站 标签是「输入回车成 chip」的形态，不是正文内 #话题。
  var TAG_LAYERS = [
    {
      name: '语义·标签输入框',
      why: 'placeholder / aria-label 里带「标签」',
      sel: 'input[placeholder*="标签"], input[aria-label*="标签"], '
        + '[contenteditable="true"][aria-label*="标签"], [role="textbox"][aria-label*="标签"]'
    },
    {
      name: '语义·标签容器',
      why: 'tag / label-chip 类名容器里的输入框',
      sel: '[class*="tag" i] input, [class*="label-chip" i] input, [class*="tag-input" i] input'
    },
    {
      name: '结构·标签 chip 容器',
      why: '已生成的 chip 列表（回读「标签真的进去了吗」靠它）',
      sel: '[class*="tag" i] [class*="chip" i], [class*="tag-list" i] [class*="item" i], [class*="label" i] [class*="item" i]'
    }
  ];

  // 封面。B站 封面有两个来源：上传图片 / 从视频里截帧。要量的是
  // 「选封面是不是必须先从视频里截一帧」。
  var COVER_LAYERS = [
    {
      name: '语义·封面上传输入',
      why: '封面区的图片 file input',
      sel: 'input[type="file"][accept*="image" i], input[type="file"][accept*="jpg" i], '
        + 'input[type="file"][accept*="jpeg" i], input[type="file"][accept*="png" i], '
        + 'input[type="file"][accept*="webp" i]',
      deep: true
    },
    {
      name: '语义·封面容器',
      why: 'cover 类名容器',
      sel: '[class*="cover" i], [class*="poster" i]'
    },
    {
      name: '语义·截帧按钮',
      why: '「截图 / 选取封面 / 从视频中选取」控件',
      find: function (scope) {
        var els = deepQuery('button, [role="button"], [class*="btn" i], span, div', scope);
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          if (el.children.length) continue;
          var t = '';
          try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
          if (/截图|截取封面|选取封面|封面设置|更换封面/.test(t) && t.length < 14) return el;
        }
        return null;
      }
    }
  ];

  // 转载声明。⚠️ 安全定性见 docs/CONTROLS_ENVELOPE.md 的同一套规则：
  // 文案命中 发布/投稿/提交 → PUBLISH；含 定时/预约 → RISKY；拿不准 → UNKNOWN。
  var DECLARE_LAYERS = [
    {
      name: '语义·转载声明选择器',
      why: '「自制 / 转载」二选一（B站 是 radio 组不是下拉）',
      sel: '[class*="declaration" i], [class*="copyright" i], [class*="reprint" i], '
        + 'input[type="radio"][value*="reprint" i], input[type="radio"][value*="original" i]'
    },
    {
      name: '语义·自制/转载文案',
      why: '文本含「自制」「转载」的控件',
      find: function (scope) {
        var els = deepQuery('label, span, div, button', scope);
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          if (el.children.length) continue;
          var t = '';
          try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
          if (t === '自制' || t === '转载' || t === '未经作者授权') return el;
        }
        return null;
      }
    }
  ];

  // 定时发布。⚠️ RISKY：可以配，但插件必须二次确认（用户既定规则）。
  var SCHEDULE_LAYERS = [
    {
      name: '语义·定时发布开关',
      why: '文本含「定时发布 / 预约发布」的开关',
      sel: '[class*="schedule" i], [class*="timer" i], [class*="delay" i] [class*="switch" i], '
        + '[class*="switch" i]'
    },
    {
      name: '语义·定时文案行',
      why: '文本含「定时」「预约」所在行的开关',
      find: function (scope) {
        var els = deepQuery('*', scope);
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          if (el.children.length) continue;
          var t = '';
          try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
          if (/定时发布|预约发布|定时/.test(t) && t.length < 16) return el;
        }
        return null;
      }
    }
  ];

  // 商业声明 / 充电选项。
  var CHARGE_LAYERS = [
    {
      name: '语义·商业声明',
      why: '「商业声明 / 内容含商业推广 / 带货」',
      sel: '[class*="commercial" i], [class*="business" i], [class*="advertise" i]'
    },
    {
      name: '语义·充电',
      why: '「充电 / 开通充电 / 充电计划」',
      sel: '[class*="charge" i], [class*="charging" i]'
    },
    {
      name: '语义·声明文案',
      why: '文本含「商业声明」「充电」的控件',
      find: function (scope) {
        var els = deepQuery('*', scope);
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          if (el.children.length) continue;
          var t = '';
          try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
          if (/商业声明|充电计划|开启充电/.test(t) && t.length < 16) return el;
        }
        return null;
      }
    }
  ];

  // 上传进度 / 转码状态。B站 的状态词与小红书完全不同（它是
  // 上传中 → 处理中 → 转码中 → 审核中 → 完成 的链路），所以要按词表扫叶子节点。
  var STATE_WORDS = ['上传中', '上传完成', '上传失败', '上传暂停', '处理中', '转码中', '审核中',
    '审核通过', '审核未通过', '已提交', '提交中', '排队中', '解析中', '封面处理中',
    '处理完成', '视频处理中', '草稿', '保存中', '保存成功'];

  var PROGRESS_LAYERS = [
    {
      name: '语义·进度条',
      why: 'role=progressbar / aria-valuenow',
      sel: '[role="progressbar"], [class*="progress" i][role="progressbar"], '
        + '[class*="progress" i][aria-valuenow], [class*="percent" i]',
      deep: true
    },
    {
      name: '语义·百分比文本',
      why: '叶子文本形如 12% / 12.3%',
      find: function (scope) {
        var els = deepQuery('*', scope);
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          if (el.children.length) continue;
          var t = '';
          try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
          if (/^\d{1,3}(\.\d+)?%$/.test(t)) return el;
        }
        return null;
      }
    },
    {
      name: '语义·上传状态词',
      why: '叶子文本命中 STATE_WORDS',
      find: function (scope) {
        var els = deepQuery('*', scope);
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          if (el.children.length) continue;
          var t = '';
          try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
          for (var w = 0; w < STATE_WORDS.length; w++) {
            if (t.indexOf(STATE_WORDS[w]) >= 0 && t.length < 30) return el;
          }
        }
        return null;
      }
    }
  ];

  // 可提交信号：**只读**投稿按钮的状态，绝不点。
  // ⚠️ 判据警告（与 X 的字数环同一条教训）：「按钮从禁用变可用」只证明
  // 「平台觉得必填项齐了」，证明不了「平台认的是你填进去的内容」。
  // 回读仍要以各字段自己的值为准，按钮状态只是辅助。
  var SUBMIT_LAYERS = [
    {
      name: '语义·投稿按钮',
      why: '文案是「投稿 / 立即投稿 / 提交」的按钮（只读 disabled，不点）',
      sel: 'button, [role="button"], [class*="btn" i], [class*="submit" i]',
      match: function (el) {
        var t = '';
        try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
        return /^(投稿|立即投稿|提交|确认提交|发布)$/.test(t) || /投稿|立即投稿/.test(t);
      }
    },
    {
      name: '语义·表单提交键',
      why: 'button[type=submit] / form 的提交控件',
      sel: 'button[type="submit"], form button[type="submit"]'
    }
  ];

  // 反自动化：验证码 / 风控插页 / 只响应真实手势的元素。
  var ANTIBOT_LAYERS = [
    { name: '语义·验证码容器', why: 'geetest / nc_ / captcha / slider', sel: '.geetest, [id*="nc_"], [class*="captcha" i], [class*="geetest" i], [class*="slider" i], [class*="verify" i]' },
    { name: '语义·验证码 iframe', why: '验证服务 iframe', sel: 'iframe[src*="captcha" i], iframe[src*="geetest" i], iframe[src*="tcaptcha" i]' },
    { name: '语义·风控文案', why: '页面出现「安全验证 / 异常 / 风险 / 人机验证」', sel: 'body' }
  ];

  // 分区 / 标签联想下拉（打了字之后冒出来的浮层）。
  var SUGGEST_LAYERS = [
    { name: '语义·候选列表', why: 'role=listbox / suggest / option', sel: '[role="listbox"], [role="option"], [class*="suggest" i], [class*="mention" i]' },
    { name: '类名·下拉菜单', why: 'dropdown / popover 类名', sel: '[class*="dropdown" i], [class*="popover" i], [class*="select-dropdown" i]' },
    { name: '结构·可见的列表容器', why: '含 li / [role=option] 的 ul / ol', sel: 'ul, ol, [role="list"]' }
  ];

  function isTitleish(el) {
    if (!el) return false;
    try { if (el.closest('[class*="title" i]')) return true; } catch (e) { /* 忽略 */ }
    try { var ph = el.getAttribute('placeholder') || ''; if (ph.indexOf('标题') >= 0) return true; } catch (e2) { /* 忽略 */ }
    return false;
  }

  // ── pickLayered 复刻（platform-shell.js 的语义：命中即停 + 跳过不可见）──
  // opts.deep=true 的层走 deepQuery（跨 shadow root），这是 B站 特有的分支。
  function rawFind(L, root) {
    if (!L) return null;
    try {
      if (typeof L.find === 'function') return L.find(root);
      if (L.sel) return L.deep ? (deepQuery(L.sel, root)[0] || null) : root.querySelector(L.sel);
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
      if (!L) continue;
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
        all = L.sel ? (L.deep ? deepQuery(L.sel, root) : Array.prototype.slice.call(root.querySelectorAll(L.sel))) : [];
      } catch (e) { all = []; }
      if (L.match) {
        all = all.filter(function (el) {
          try { return L.match(el, root); } catch (e2) { return false; }
        });
      }
      entry.matchCount = all.length;
      entry.candidates = all.slice(0, 6).map(describe).filter(Boolean);
      var raw = rawFind(L, root);
      // 与 pickLayered 保持同一套语义：L.match 也要在「这一层算不算命中」里生效。
      // 少了这一步，带 match 的层（投稿按钮的文案过滤）会在逐层记录里显示命中、
      // 而 pickLayered 实际返回 null → consistent=false，输出自相矛盾。
      if (raw && L.match) {
        try { if (!L.match(raw, root)) raw = null; } catch (e2) { raw = null; }
      }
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

  // 登录态判定。B站 的关键差异：**未登录时投稿页根本渲染不出来**（302 到
  // passport），所以「登录层命中」在这里是**预期形态**，不是异常。
  // 判定分三档，照实报，不猜：
  //   NO   —— 登录按钮可见 / URL 在 passport / 有登录文案
  //   MAYBE —— 以上都没有，但也没有头像（要人工确认）
  //   YES  —— 头像层命中且登录按钮层不命中
  function detectLogin() {
    var urlHit = pickLayered([LOGIN_LAYERS[2]], document);
    if (urlHit) return { verdict: 'NO', via: 'url', detail: location.href };
    var loginBtn = pickLayered([LOGIN_LAYERS[1]], document);
    if (loginBtn) return { verdict: 'NO', via: 'login-button', detail: describe(loginBtn.el) };
    var textHit = pickLayered([LOGIN_LAYERS[3]], document);
    if (textHit) return { verdict: 'NO', via: 'login-text', detail: '页面出现登录文案' };
    var avatar = pickLayered([LOGIN_LAYERS[0]], document);
    if (avatar) return { verdict: 'YES', via: 'avatar', detail: describe(avatar.el) };
    return { verdict: 'MAYBE', via: 'none', detail: '既没命中头像层也没命中登录按钮层，需人工确认' };
  }

  // ── S0 能力探测（决定写入路径能不能用；纯查询，不改页面）──
  function probeCapabilities() {
    var out = {};
    try { out.execCommand = typeof document.execCommand; } catch (e) { out.execCommand = 'throws'; }
    try { out.queryCommandSupported_insertText = document.queryCommandSupported ? document.queryCommandSupported('insertText') : null; } catch (e) { out.queryCommandSupported_insertText = 'throws'; }
    try { out.DataTransfer = typeof window.DataTransfer; } catch (e) { out.DataTransfer = 'throws'; }
    try { out.ClipboardEvent = typeof window.ClipboardEvent; } catch (e) { out.ClipboardEvent = 'throws'; }
    try { out.documentCookieCount = document.cookie ? document.cookie.split(';').length : 0; } catch (e) { out.documentCookieCount = 'throws'; }
    // 登录相关 cookie 的**名字**是否可见（HttpOnly 的本来就读不到，照实报）
    try {
      var names = (document.cookie || '').split(';').map(function (kv) { return kv.split('=')[0].trim(); }).filter(Boolean);
      out.cookieNamesPresent = names;
      out.cookieNameFlags = {
        bili_jct: names.indexOf('bili_jct') >= 0,
        DedeUserID: names.indexOf('DedeUserID') >= 0,
        SESSDATA: names.indexOf('SESSDATA') >= 0,
        buvid3: names.indexOf('buvid3') >= 0,
        buvid4: names.indexOf('buvid4') >= 0
      };
    } catch (e) { out.cookieNameFlags = 'throws'; }
    // file input 能不能被 setInputFiles：DOM 里有没有一个连着的 input[type=file]，
    // 以及它的 files 属性是否可写（B站 上传器常把 input 藏起来甚至重建）。
    try {
      var fis = deepQuery('input[type="file"]', document);
      out.fileInputSetPlausible = fis.map(function (el) {
        var ok = false;
        try { el.files = new DataTransfer().files; ok = true; } catch (e) { ok = false; }
        return {
          selector: cssPath(el), shadowDepth: shadowDepth(el), visible: isVisible(el),
          connected: el.isConnected, filesWritable: ok, accept: el.getAttribute('accept'),
          multiple: el.getAttribute('multiple') != null
        };
      });
    } catch (e) { out.fileInputSetPlausible = 'throws'; }
    return out;
  }

  // ── S1 DOM 快照（原始素材，便于主控手工复核分层之外的细节）──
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
    fill('inputs', deepQuery('input, textarea', document));
    fill('editors', deepQuery('[contenteditable=""], [contenteditable="true"], [role="textbox"]', document));
    deepQuery('button, [role="button"]', document).forEach(function (el) {
      if (dom.buttons.length >= CAP) { dom.truncated.buttons = true; return; }
      var t = (el.textContent || '').trim();
      if (t && t.length < 20) dom.buttons.push(describe(el));
    });
    // 上传线索：file input + 含「上传/视频/封面/拖」字样的叶子元素
    deepQuery('input[type="file"]', document).forEach(function (el) {
      if (dom.uploadHints.length >= CAP) { dom.truncated.uploadHints = true; return; }
      dom.uploadHints.push(Object.assign(describe(el), { type: 'file-input' }));
    });
    deepQuery('*', document).forEach(function (el) {
      if (el.children.length) return;
      if (dom.uploadHints.length >= CAP) { dom.truncated.uploadHints = true; return; }
      var t = (el.textContent || '').trim();
      if (t && /上传|视频|封面|拖|投稿/.test(t) && t.length < 15) dom.uploadHints.push(Object.assign(describe(el), { type: 'text-hint' }));
    });
    // 已出现的图片 / 视频（缩略图、封面截帧、视频预览）
    fill('images', deepQuery('img', document), function (d, el) {
      var src = '';
      try { src = el.currentSrc || el.src || ''; } catch (e) { src = ''; }
      d.srcKind = /^blob:/.test(src) ? 'blob' : (/^data:/.test(src) ? 'data' : (/^https?:/.test(src) ? 'http' : (src ? 'other' : 'empty')));
      d.alt = el.getAttribute('alt') || null;
      return d;
    });
    fill('videos', deepQuery('video', document), function (d, el) {
      try { d.srcKind = /^blob:/.test(el.src || '') ? 'blob' : (/^data:/.test(el.src || '') ? 'data' : (/^https?:/.test(el.src || '') ? 'http' : 'other')); } catch (e) { /* 忽略 */ }
      try { d.duration = el.duration; d.videoWidth = el.videoWidth; d.videoHeight = el.videoHeight; } catch (e2) { /* 忽略 */ }
      return d;
    });
    // cookie **名字**（不带值）
    try {
      (document.cookie || '').split(';').forEach(function (kv) {
        var n = kv.split('=')[0].trim();
        if (n) dom.cookieNames.push(n);
      });
    } catch (e) { /* 忽略 */ }
    // 投稿 / 创作入口链接（回答「登录后投稿页的精确 URL」）
    document.querySelectorAll('a[href]').forEach(function (a) {
      var t = (a.textContent || '').trim();
      if (t && t.length < 12 && /投稿|创作|上传/.test(t)) {
        dom.entryLinks.push({ text: t, href: a.getAttribute('href') });
      }
    });
    // 所有 select + 其选项（分区两级联动的第一手证据）
    deepQuery('select', document).forEach(function (el) {
      if (dom.selects.length >= CAP) { dom.truncated.selects = true; return; }
      var opts = [];
      try {
        Array.prototype.slice.call(el.options, 0, 200).forEach(function (o) { opts.push({ value: o.value, text: (o.text || '').trim().slice(0, 24) }); });
      } catch (e) { /* 忽略 */ }
      dom.selects.push({
        selector: cssPath(el), shadowDepth: shadowDepth(el), visible: isVisible(el),
        name: el.getAttribute('name') || null, id: el.id || null,
        classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5),
        multiple: el.multiple === true, disabled: el.disabled === true,
        optionCount: opts.length, options: opts.slice(0, 40)
      });
    });
    // SPA 状态全局（平台常把初始状态挂 window 上）
    Object.keys(window).forEach(function (k) {
      if (/__INITIAL|__STATE|__NUXT|__APP|_SSR|__BILI|__VUE/i.test(k)) {
        var v;
        try { v = typeof window[k]; } catch (e) { v = 'throws'; }
        dom.stateGlobals.push({ key: k, type: v });
      }
    });
    dom.shadowHosts = shadowHosts();
  }

  // ── S6 候选元素明细（分层「猜错」的风险全靠这段定位）──
  function snapshotCandidates() {
    var out = { truncated: {} };
    out.editables = [];
    deepQuery('[contenteditable], [role="textbox"], textarea', document).forEach(function (el) {
      if (out.editables.length >= CAP) { out.truncated.editables = true; return; }
      var b = { w: 0, h: 0, area: 0 };
      try { var r = el.getBoundingClientRect(); b = { w: Math.round(r.width), h: Math.round(r.height), area: Math.round(r.width * r.height) }; } catch (e) { /* 忽略 */ }
      out.editables.push({
        selector: cssPath(el), shadowDepth: shadowDepth(el), visible: isVisible(el), area: b.area, rect: b,
        tag: el.tagName.toLowerCase(),
        contentEditable: el.getAttribute('contenteditable'), role: el.getAttribute('role'),
        ariaLabel: el.getAttribute('aria-label'), placeholder: el.getAttribute('placeholder') || null,
        maxlength: el.getAttribute('maxlength') || null,
        testid: el.getAttribute('data-testid') || null,
        classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5),
        titleish: isTitleish(el),
        textLen: ((el.value != null ? String(el.value) : el.textContent) || '').trim().length
      });
    });
    out.textInputs = [];
    deepQuery('input, textarea', document).forEach(function (el) {
      if (out.textInputs.length >= CAP) { out.truncated.textInputs = true; return; }
      if ((el.getAttribute('type') || 'text') === 'file') return;
      out.textInputs.push(describe(el));
    });
    // 所有文件输入（「一页几个 file input / 在不在阴影里」是真机高频翻车点）
    out.fileInputs = [];
    deepQuery('input[type="file"]', document).forEach(function (el) {
      if (out.fileInputs.length >= CAP) { out.truncated.fileInputs = true; return; }
      var host = null;
      try {
        var c = el.closest('form, [class*="upload" i], [class*="publish" i], [class*="dialog" i], [class*="modal" i], [class*="cover" i]');
        host = c ? cssPath(c) : (el.parentElement ? cssPath(el.parentElement) : null);
      } catch (e) { host = null; }
      out.fileInputs.push(Object.assign(describe(el), { hostSelector: host }));
    });
    // 拖放区
    out.dropzones = [];
    deepQuery(DROPZONE_LAYERS[0].sel, document).forEach(function (el) {
      if (!isVisible(el)) return;
      if (out.dropzones.length >= CAP) { out.truncated.dropzones = true; return; }
      out.dropzones.push({
        selector: cssPath(el), shadowDepth: shadowDepth(el), visible: true,
        classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5),
        text: (el.textContent || '').trim().slice(0, 60) || null,
        hasFileInputInside: deepQuery('input[type="file"]', el).length
      });
    });
    // 联想下拉相关容器
    out.suggestHosts = [];
    deepQuery('[role="listbox"], [role="option"], [class*="suggest" i], [class*="mention" i], [class*="dropdown" i], [class*="popover" i], ul, ol', document).forEach(function (el) {
      if (!isVisible(el)) return;
      var items = deepQuery('[role="option"], li, [class*="item" i]', el).length;
      if (out.suggestHosts.length >= 40) return;
      out.suggestHosts.push({
        selector: cssPath(el), visible: true, itemCount: items,
        role: el.getAttribute('role'), testid: el.getAttribute('data-testid') || null,
        classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5),
        text: (el.textContent || '').trim().slice(0, 60) || null
      });
    });
    if (out.suggestHosts.length > 40) out.suggestHosts = out.suggestHosts.slice(0, 40);
    // 图片 / 视频 src 形态汇总
    out.imageSummary = { total: 0, blob: 0, data: 0, http: 0, other: 0, empty: 0 };
    deepQuery('img', document).forEach(function (el) {
      var src = '';
      try { src = el.currentSrc || el.src || ''; } catch (e) { src = ''; }
      var kind = /^blob:/.test(src) ? 'blob' : (/^data:/.test(src) ? 'data' : (/^https?:/.test(src) ? 'http' : (src ? 'other' : 'empty')));
      out.imageSummary.total++;
      out.imageSummary[kind]++;
    });
    out.videoSummary = { total: 0, withSrc: 0, blob: 0, data: 0, http: 0 };
    deepQuery('video', document).forEach(function (el) {
      var src = '';
      try { src = el.src || el.currentSrc || ''; } catch (e) { src = ''; }
      out.videoSummary.total++;
      if (src) out.videoSummary.withSrc++;
      if (/^blob:/.test(src)) out.videoSummary.blob++;
      else if (/^data:/.test(src)) out.videoSummary.data++;
      else if (/^https?:/.test(src)) out.videoSummary.http++;
    });
    return out;
  }

  // ── S7 上传进度 / 转码 / 可提交：一次快照 ──
  function progressSnapshot() {
    var out = { t: Date.now(), iso: new Date().toISOString(), url: location.href };
    var bar = pickLayered(PROGRESS_LAYERS, document);
    out.progressLayer = bar ? bar.layer : null;
    out.progressEl = bar ? describe(bar.el) : null;
    if (bar && bar.el) {
      out.progressRead = {
        ariaValueNow: bar.el.getAttribute('aria-valuenow'),
        ariaValueMin: bar.el.getAttribute('aria-valuemin'),
        ariaValueMax: bar.el.getAttribute('aria-valuemax'),
        text: (bar.el.textContent || '').trim().slice(0, 40),
        inlineStyle: (bar.el.getAttribute && bar.el.getAttribute('style') || '').slice(0, 120)
      };
    }
    // 页面上所有可见的状态词叶子（B站 的转码状态分散在多个卡片里，不能只取一个）
    out.stateWords = [];
    deepQuery('*', document).forEach(function (el) {
      if (el.children.length) return;
      var t = '';
      try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
      if (!t || t.length > 30) return;
      for (var w = 0; w < STATE_WORDS.length; w++) {
        if (t.indexOf(STATE_WORDS[w]) >= 0) {
          out.stateWords.push({ word: STATE_WORDS[w], text: t, selector: cssPath(el), visible: isVisible(el) });
          break;
        }
      }
      if (out.stateWords.length > 40) return;
    });
    // 可提交信号：只读投稿按钮状态，**不点**
    var sub = pickLayered(SUBMIT_LAYERS, document);
    out.submit = sub ? (function () {
      var d = describe(sub.el);
      d.layer = sub.layer;
      d.matchedText = (sub.el.textContent || '').trim().slice(0, 20);
      return d;
    })() : null;
    // 必填校验文案（「请填写…」「不能为空」）——它比按钮状态更早说明差什么
    out.requiredHints = [];
    deepQuery('*', document).forEach(function (el) {
      if (el.children.length) return;
      var t = '';
      try { t = (el.textContent || '').trim(); } catch (e) { t = ''; }
      if (t && t.length < 40 && /请填写|不能为空|必填|还未选择|请选择/.test(t)) {
        if (out.requiredHints.length < 30) out.requiredHints.push({ text: t, selector: cssPath(el) });
      }
    });
    // 反自动化线索
    out.antiBot = [];
    for (var i = 0; i < ANTIBOT_LAYERS.length; i++) {
      var L = ANTIBOT_LAYERS[i];
      var hits = [];
      try {
        if (L.sel === 'body') {
          var t2 = '';
          try { t2 = (document.body && (document.body.innerText || document.body.textContent)) || ''; } catch (e) { t2 = ''; }
          if (/安全验证|人机验证|异常访问|操作过于频繁|风险控制|滑块验证/.test(t2)) hits.push({ selector: 'body', text: t2.replace(/\s+/g, ' ').slice(0, 200) });
        } else {
          hits = deepQuery(L.sel, document).filter(isVisible).slice(0, 5).map(function (el) {
            return { selector: cssPath(el), tag: el.tagName.toLowerCase(), text: (el.textContent || '').trim().slice(0, 60) };
          });
        }
      } catch (e) { /* 忽略 */ }
      if (hits.length) out.antiBot.push({ layer: L.name, why: L.why, hits: hits });
    }
    return out;
  }

  // ── S8 只读观察：用户操作页面时记一笔（证明「用户真的点了那个框」）──
  function watchInteractions() {
    document.addEventListener('focusin', function (e) {
      var t = e.target;
      if (!t || t.nodeType !== 1) return;
      if (!/input|textarea/i.test(t.tagName) && !t.getAttribute('contenteditable')) return;
      report.interactions.push({ t: Date.now(), type: 'focus', selector: cssPath(t), tag: t.tagName.toLowerCase(), shadowDepth: shadowDepth(t) });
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
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || t.nodeType !== 1) return;
      if (t.tagName.toLowerCase() !== 'select') return;
      report.interactions.push({ t: Date.now(), type: 'select-change', selector: cssPath(t), value: t.value });
      if (report.interactions.length > 200) report.interactions = report.interactions.slice(-200);
    }, true);
    // 正文 / 标题文本变化
    var last = { title: '', desc: '' };
    setInterval(function () {
      var ti = pickLayered(TITLE_LAYERS, document);
      var de = pickLayered(DESC_LAYERS, document);
      var tv = ti && ti.el ? String(ti.el.value != null ? ti.el.value : (ti.el.textContent || '')).trim() : '';
      var dv = de && de.el ? String(de.el.value != null ? de.el.value : (de.el.textContent || '')).trim() : '';
      if (tv !== last.title) {
        last.title = tv;
        report.interactions.push({ t: Date.now(), type: 'title-text', textLen: tv.length, prefix: tv.slice(0, 60) });
      }
      if (dv !== last.desc) {
        last.desc = dv;
        report.interactions.push({ t: Date.now(), type: 'desc-text', textLen: dv.length, prefix: dv.slice(0, 60) });
      }
    }, 500);
  }

  // ── 分区两级联动监视：第二级是静态列表还是选了第一级之后才拉？──
  function watchTid() {
    var seenSelects = {};
    var lastSig = '';
    setInterval(function () {
      var sels = deepQuery('select', document).filter(isVisible);
      var sig = sels.map(function (el) {
        return cssPath(el) + ':' + (el.options ? el.options.length : 0) + ':' + el.value;
      }).join('|');
      if (sig !== lastSig) {
        lastSig = sig;
        var snap = sels.map(function (el) {
          var opts = [];
          try { Array.prototype.slice.call(el.options, 0, 60).forEach(function (o) { opts.push((o.text || '').trim().slice(0, 20)); }); } catch (e) { /* 忽略 */ }
          return {
            selector: cssPath(el), optionCount: opts.length, value: el.value, options: opts,
            firstOptions: opts.slice(0, 12)
          };
        });
        report.tid.transitions.push({ t: Date.now(), selects: snap });
        if (report.tid.transitions.length > 60) report.tid.transitions = report.tid.transitions.slice(-60);
      }
      // combobox 形态的分区（自定义下拉，不是 <select>）
      var combos = deepQuery('[role="combobox"], [class*="select" i][class*="dropdown" i]', document).filter(isVisible);
      var key = combos.map(cssPath).join('|');
      if (!seenSelects[key]) {
        seenSelects[key] = true;
        if (combos.length) {
          report.tid.comboboxes = combos.slice(0, 10).map(function (el) {
            return {
              selector: cssPath(el), shadowDepth: shadowDepth(el),
              classes: (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 5),
              text: (el.textContent || '').trim().slice(0, 40),
              ariaExpanded: el.getAttribute('aria-expanded'),
              optionCount: deepQuery('[role="option"], li', el).length
            };
          });
        }
      }
    }, 700);
  }

  // ── 进度 / 转码监视：上传后状态是分多步出现的，必须持续采样 ──
  function watchProgress() {
    var lastSig = '';
    setInterval(function () {
      var s = progressSnapshot();
      var sig = JSON.stringify([s.progressLayer, s.progressRead, s.stateWords.map(function (x) { return x.word + '@' + x.selector; }), s.submit && s.submit.disabled, s.submit && s.submit.matchedText]);
      if (sig !== lastSig) {
        lastSig = sig;
        report.progress.samples.push(s);
        if (report.progress.samples.length > 400) report.progress.samples = report.progress.samples.slice(-400);
        console.log(BANNER, '★ 进度/状态变化：', JSON.stringify({
          progressLayer: s.progressLayer, progressRead: s.progressRead,
          stateWords: s.stateWords.slice(0, 8),
          submit: s.submit ? { disabled: s.submit.disabled, ariaDisabled: s.submit.ariaDisabled, text: s.submit.matchedText, layer: s.submit.layer } : null
        }));
      }
      report.progress.latest = s;
    }, 1200);
  }

  // ── 网络捕获（只记形态，不记 cookie/token 的值）──
  function redact(k) { return /cookie|authorization|token|sign|xsrf|csrf|referer/i.test(k) ? '<redacted>' : '<present>'; }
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
    if (/upload|video|material|file|preupload|submit|archive|publish/i.test(entry.url)) {
      console.log(BANNER, '★ 上传/投稿相关请求：', JSON.stringify(entry));
    }
    if (report.net.length > 300) report.net = report.net.slice(-300);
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

  function restoreNet() {
    try { window.fetch = of; } catch (e) { /* 忽略 */ }
    try { XMLHttpRequest.prototype.open = oo; XMLHttpRequest.prototype.send = os; XMLHttpRequest.prototype.setRequestHeader = osh; } catch (e2) { /* 忽略 */ }
  }

  // ── 跑 ──
  report.capabilities = probeCapabilities();
  snapshotDom();
  report.candidates = snapshotCandidates();

  report.loginVerdict = detectLogin();
  report.loginLayers = verdict('登录态（LOGIN_LAYERS）', LOGIN_LAYERS, document);
  // Phase 1 阻塞判定：未登录时投稿页 302 到 passport，探针答不出表单问题，
  // 照实写在报告里，不让后面几段看起来像「量过了但其实全是 0」。
  report.phase1Blocker = report.loginVerdict && report.loginVerdict.verdict === 'NO'
    ? { blocked: true, reason: '未登录 B站，投稿页未渲染（详见 docs/BILIBILI_DOM_ANALYSIS.md §二）', loginVerdict: report.loginVerdict }
    : { blocked: false };

  report.layerVerdicts = [
    verdict('标题输入框（TITLE_LAYERS）', TITLE_LAYERS, document),
    verdict('简介/简介正文（DESC_LAYERS）', DESC_LAYERS, document),
    verdict('视频文件输入（FILE_LAYERS）', FILE_LAYERS, document),
    verdict('拖放区（DROPZONE_LAYERS）', DROPZONE_LAYERS, document),
    verdict('分区·主分区（TID_LAYERS）', TID_LAYERS, document),
    verdict('标签输入框（TAG_LAYERS）', TAG_LAYERS, document),
    verdict('封面（COVER_LAYERS）', COVER_LAYERS, document),
    verdict('转载声明（DECLARE_LAYERS）', DECLARE_LAYERS, document),
    verdict('定时发布（SCHEDULE_LAYERS）', SCHEDULE_LAYERS, document),
    verdict('商业声明/充电（CHARGE_LAYERS）', CHARGE_LAYERS, document),
    verdict('话题/分区联想下拉（SUGGEST_LAYERS）', SUGGEST_LAYERS, document),
    verdict('投稿按钮·只读（SUBMIT_LAYERS）', SUBMIT_LAYERS, document)
  ];
  report.tid.selects = report.dom.selects;

  watchInteractions();
  watchTid();
  watchProgress();

  // 输出分段，主控按段回答问题；每段都能单独复制。
  function emit() {
    console.log(BANNER, '【S1 路由 / 登录态 / 能力 / cookie】', JSON.stringify({
      url: report.url,
      phase1Blocker: report.phase1Blocker,
      loginVerdict: report.loginVerdict,
      loginLayers: report.loginLayers,
      capabilities: report.capabilities,
      cookieNames: report.dom.cookieNames,
      entryLinks: report.dom.entryLinks,
      stateGlobals: report.dom.stateGlobals,
      shadowHosts: report.dom.shadowHosts,
      // 契约副本警告：B站 **还没有** PLATFORM_TABLE 条目（Phase 2 才加）。
      // 下面这组数字是**平台公开规则**，不是从代码里读的，Phase 2 必须回
      // platform-adapters.js 核对后再当真机结论用。
      contractExpected: {
        url: 'https://member.bilibili.com/platform/upload/video/frame',
        titleLimit: 80, descLimit: 2000, tagLimit: 10, tagMaxChars: 20,
        source: '平台公开规则（未经本仓库代码核对）'
      }
    }, null, 1));
    console.log(BANNER, '【S2 分层命中·标题】', JSON.stringify(report.layerVerdicts[0], null, 1));
    console.log(BANNER, '【S3 分层命中·简介/正文】', JSON.stringify(report.layerVerdicts[1], null, 1));
    console.log(BANNER, '【S4 分层命中·视频文件输入】', JSON.stringify(report.layerVerdicts[2], null, 1));
    console.log(BANNER, '【S5 分层命中·拖放区】', JSON.stringify(report.layerVerdicts[3], null, 1));
    console.log(BANNER, '【S6 分层命中·分区两级 / 标签 / 封面 / 转载 / 定时 / 商业 / 联想 / 投稿键】',
      JSON.stringify(report.layerVerdicts.slice(4), null, 1));
    console.log(BANNER, '【S7 分区 select 明细 + 两级联动过程】', JSON.stringify(report.tid, null, 1));
    console.log(BANNER, '【S8 进度/转码/可提交 + 反自动化 + 交互 + 网络】', JSON.stringify({
      progress: { samples: report.progress.samples, latest: report.progress.latest },
      antiAutomation: report.antiAutomation,
      interactions: report.interactions,
      net: report.net,
      truncated: report.dom.truncated
    }, null, 1));
    console.log(BANNER, '【S9 候选元素明细】', JSON.stringify(report.candidates, null, 1));
  }

  emit();
  console.log(BANNER, '登录态判断：', JSON.stringify(report.loginVerdict));
  if (report.phase1Blocker.blocked) {
    console.log(BANNER, '⚠️ Phase 1 阻塞：未登录 B站。投稿页（member.bilibili.com/platform/upload/video/frame）');
    console.log(BANNER, '   会 302 到 passport.bilibili.com/login，表单压根不渲染——');
    console.log(BANNER, '   所以后面各段的 matchCount 全是 0 是**登录墙**造成的，不是选择器猜错。');
    console.log(BANNER, '   请先在 ego 里登录 B站，刷新投稿页，再重跑本探针。');
  } else {
    console.log(BANNER, '【第 3 步】只读部分已完成（S1–S9）。请在页面上依次操作（都是你自己点，探针只记录）：');
    console.log(BANNER, '  a. 点「上传视频」→ 选一个 3–10 秒的小视频（只进草稿箱，绝不点投稿）');
    console.log(BANNER, '  b. 投稿页若是分步向导，照页面提示走到出现「标题/简介/分区」那一步；');
    console.log(BANNER, '     哪一步必须点按钮才能继续，在回贴里说明——不要硬点');
    console.log(BANNER, '  c. 如果分区是两级联动，手动切一次主分区，看第二级候选怎么变');
    console.log(BANNER, '  ⚠️ 全程不要点「投稿 / 立即投稿 / 提交」。探针不会点任何按钮，也不会提交任何内容。');
  }
  console.log(BANNER, '【第 4 步】转码要好几分钟。随时可以再粘：window.__biliProbe.status() 看当前进度，');
  console.log(BANNER, '   window.__biliProbe.report() 打完整报告。90 秒后也会自动打一次。');

  // 可选的 uploadTest：唯一的写入，只往 file input 塞文件，不点任何按钮。
  window.__biliProbe = {
    report: function () {
      snapshotDom();
      report.candidates = snapshotCandidates();
      report.tid.selects = report.dom.selects;
      report.loginVerdict = detectLogin();
      report.loginLayers = verdict('登录态（LOGIN_LAYERS）', LOGIN_LAYERS, document);
      report.layerVerdicts = [
        verdict('标题输入框（TITLE_LAYERS）', TITLE_LAYERS, document),
        verdict('简介/简介正文（DESC_LAYERS）', DESC_LAYERS, document),
        verdict('视频文件输入（FILE_LAYERS）', FILE_LAYERS, document),
        verdict('拖放区（DROPZONE_LAYERS）', DROPZONE_LAYERS, document),
        verdict('分区·主分区（TID_LAYERS）', TID_LAYERS, document),
        verdict('标签输入框（TAG_LAYERS）', TAG_LAYERS, document),
        verdict('封面（COVER_LAYERS）', COVER_LAYERS, document),
        verdict('转载声明（DECLARE_LAYERS）', DECLARE_LAYERS, document),
        verdict('定时发布（SCHEDULE_LAYERS）', SCHEDULE_LAYERS, document),
        verdict('商业声明/充电（CHARGE_LAYERS）', CHARGE_LAYERS, document),
        verdict('话题/分区联想下拉（SUGGEST_LAYERS）', SUGGEST_LAYERS, document),
        verdict('投稿按钮·只读（SUBMIT_LAYERS）', SUBMIT_LAYERS, document)
      ];
      report.progress.latest = progressSnapshot();
      var json = JSON.stringify(report, null, 1);
      console.log(BANNER, '【完整报告（复制下面整个对象回贴）】');
      console.log(json);
      restoreNet();
      console.log(BANNER, '已还原 fetch / XHR 猴补丁。刷新页面可重跑。');
      return report;
    },
    status: function () {
      var s = progressSnapshot();
      console.log(BANNER, '【status】', JSON.stringify(s, null, 1));
      return s;
    },
    uploadTest: function (file) {
      // 只做一件事：用 platform-shell.js setInputFiles 那套机制把 file 塞进
      // 原始 file input（DataTransfer → input.files → dispatch change）。
      // **不点击任何按钮**，页面已经有视频时拒绝运行（不动已有草稿）。
      if (!file) {
        console.warn(BANNER, 'uploadTest(file) 需要一个 File，例如：');
        console.warn(BANNER, "  window.__biliProbe.uploadTest(new File([blob], 'pubkit-bili-test.webm', {type:'video/webm'}))");
        return { ok: false, reason: 'no-file' };
      }
      var before = progressSnapshot();
      if (before.stateWords.length || (before.progressRead && before.progressRead.ariaValueNow)) {
        console.warn(BANNER, '页面上已经有上传中的视频/进度，拒绝再塞一个（不动你的草稿）');
        return { ok: false, reason: 'already-uploading', before: before };
      }
      var hit = pickLayered(FILE_LAYERS, document);
      if (!hit) {
        console.warn(BANNER, 'FILE_LAYERS 三层全落空——B站 可能只接受拖放，或 input 在 closed shadow root 里');
        return { ok: false, reason: 'no-file-input', fileInputs: report.candidates.fileInputs };
      }
      var input = hit.el;
      var ok = false, err = null;
      try {
        var dt = new window.DataTransfer();
        dt.items.add(file);
        try { input.files = dt.files; } catch (e) {
          try { Object.defineProperty(input, 'files', { value: dt.files, configurable: true }); } catch (e2) { err = String(e2 && e2.message || e2); }
        }
        var ev = null;
        try { ev = new window.Event('change', { bubbles: true, cancelable: false }); } catch (e3) { ev = null; }
        if (!ev) { try { ev = input.ownerDocument.createEvent('Event'); ev.initEvent('change', true, false); } catch (e4) { err = String(e4 && e4.message || e4); } }
        if (ev) input.dispatchEvent(ev);
        ok = input.files && input.files.length === 1;
      } catch (e5) { err = String(e5 && e5.message || e5); }
      var out = {
        ok: !!ok,
        error: err,
        fileLayer: hit.layer,
        fileSelector: cssPath(input),
        fileShadowDepth: shadowDepth(input),
        file: { name: file.name, size: file.size, type: file.type },
        filesLength: input.files ? input.files.length : -1,
        before: before
      };
      console.log(BANNER, '【uploadTest】', JSON.stringify(out, null, 1));
      console.log(BANNER, '已塞入文件，未点击任何按钮。用 window.__biliProbe.status() 反复观察进度/转码。');
      return out;
    }
  };

  setTimeout(function () {
    snapshotDom();
    report.candidates = snapshotCandidates();
    report.tid.selects = report.dom.selects;
    report.loginVerdict = detectLogin();
    report.loginLayers = verdict('登录态（LOGIN_LAYERS）', LOGIN_LAYERS, document);
    report.layerVerdicts = [
      verdict('标题输入框（TITLE_LAYERS）', TITLE_LAYERS, document),
      verdict('简介/简介正文（DESC_LAYERS）', DESC_LAYERS, document),
      verdict('视频文件输入（FILE_LAYERS）', FILE_LAYERS, document),
      verdict('拖放区（DROPZONE_LAYERS）', DROPZONE_LAYERS, document),
      verdict('分区·主分区（TID_LAYERS）', TID_LAYERS, document),
      verdict('标签输入框（TAG_LAYERS）', TAG_LAYERS, document),
      verdict('封面（COVER_LAYERS）', COVER_LAYERS, document),
      verdict('转载声明（DECLARE_LAYERS）', DECLARE_LAYERS, document),
      verdict('定时发布（SCHEDULE_LAYERS）', SCHEDULE_LAYERS, document),
      verdict('商业声明/充电（CHARGE_LAYERS）', CHARGE_LAYERS, document),
      verdict('话题/分区联想下拉（SUGGEST_LAYERS）', SUGGEST_LAYERS, document),
      verdict('投稿按钮·只读（SUBMIT_LAYERS）', SUBMIT_LAYERS, document)
    ];
    report.progress.latest = progressSnapshot();

    var json = JSON.stringify(report, null, 1);
    console.log(BANNER, '【90 秒完整报告（复制下面整个对象回贴）】');
    console.log(json);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(json).then(function () { console.log(BANNER, '已尝试复制到剪贴板（若失败请手动全选复制）'); }, function () {});
    }
    restoreNet();
    console.log(BANNER, '已还原 fetch / XHR 猴补丁。转码可能还没结束，之后可用 window.__biliProbe.status() 继续看。');
  }, 90000);
})();
