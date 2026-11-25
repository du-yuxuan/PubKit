// ──────────────────────────────────────────────────────
// X（Twitter）发布页的内容脚本（content-x.js）
//
// 目标：把一篇稿件**填进** X 的 composer，然后**停住**——发布由用户自己点。
// 红线：绝不代发（见 platform-shell.js 的 safeClick 守卫）。
//
// 与小红书脚本的差别（**平台知识都在这个文件里，不共享**）：
//   · **没有标题字段**：X 的 composer 只有一个正文框。适配层（platform-adapters.js
//     的 composeText）已经把作者显式给的标题折进正文首行，所以这里没有标题可填。
//   · **正文不写入，只校验预填**（2026-11-15 真机返工，把整个写入路径删掉了）：
//     正文由**官方 Web Intent**（`https://x.com/intent/post?text=…&hashtags=…`，
//     由 service worker 开页时拼）交给 **X 自己的代码**填进发布框，内部状态天然正确。
//     本脚本对正文**一个字节都不写**，只回答「框里是不是已经是这篇正文」——
//     不是就明确失败并请用户手动粘贴。为什么必须这样，见 fillBody 上方的长注释
//     （一句话：程序化写入每条路都能写进 DOM，而 X 点发布时用的是另一份内部状态）。
//   · **超长不截断**：280 字上限，超了就超了，面板明确提示「超长，需你精简或拆条」。
//
// 真机调研（2026-11-15，已登录账号，只读观测 + Web Intent 预填观测，
// 全程没点任何按钮、没有发布）已做，见 docs/X_DOM_ANALYSIS.md。已验的：
// BODY_LAYERS 四层全中同一个元素
// （tweetTextarea_0 / role=textbox / 516×96），第一层胜出；FILE_LAYERS
// 第一层胜出（页面上 2 个文件输入，按「最大 dialog」取发布框里那个）；
// LOGIN_LAYERS 两层全落空 = 已登录；
// 发布控件 tweetButton / tweetButtonInline 各 1 个、button[type=submit] 0 个，
// 所以 PUBLISH_SELECTORS 的 denylist 确实盖住了真机上的发布键。
//
// 话题联想下拉的结论（2026-11-15 观察探针，零点击，只输入 + 读 DOM）：
// 全页扫描五个时点（空框 / 写完正文 / 输入 #AI / 输入 #AI 加空格 / 话题后继续
// 写字）**没有任何联想下拉出现过**，前两层选择器一次都没命中；第三层「页面上
// 第一个可见、带 li 的 ul/ol/role=list」在**空发布框、一个字都没写**的时候就
// 命中右侧栏「推荐关注」（`ul[role=list]` + 3 个 li[role=listitem]），对话题
// 联想零区分度。X 的 hashtag 是发布时自动成链的，压根不需要点候选——所以
// SUGGEST_LAYERS 删掉了那个结构兜底层，「找不到下拉」在这里是**正确结果**。
// 2026-11-15 之后 X 的话题改由 intent 的 hashtags 参数交给 X 自己追加，
// 主路径上不再调 findSuggestion；分层表与文字核对闸门都留着（见 applyTopics）。
// ──────────────────────────────────────────────────────

(function () {
  'use strict';

  var shell = (typeof globalThis !== 'undefined' && globalThis.__PubKitPlatform)
    ? globalThis.__PubKitPlatform
    : (typeof require === 'function' ? require('./platform-shell.js') : null);
  if (!shell) {
    console.warn('[pubkit-x] platform-shell.js 未加载，内容脚本不启动');
    return;
  }

  // 平台契约（上限、图片数、话题形态）**只查 platform-adapters.js**，不写第二份。
  var adapters = (function () {
    try {
      if (typeof globalThis !== 'undefined'
        && typeof globalThis.getPlatform === 'function'
        && typeof globalThis.normalizePlatform === 'function') {
        return {
          getPlatform: globalThis.getPlatform,
          normalizePlatform: globalThis.normalizePlatform,
          composeText: globalThis.composeText
        };
      }
    } catch (e) { /* 落到 require */ }
    try {
      if (typeof require === 'function') {
        var a = require('../background/platform-adapters.js');
        if (a && typeof a.getPlatform === 'function') return a;
      }
    } catch (e2) { /* 落到 null */ }
    return null;
  })();

  var PLATFORM = 'x';
  var HOST = 'x.com';
  var LOGIN_TEXT = /(log in|sign up|sign in|登录|注册)/i;

  // ── 选择器分层 ──────────────────────────────────────────
  var BODY_LAYERS = [
    {
      name: '语义·composer 可编辑框',
      why: 'contenteditable + role=textbox（DraftJS 的标准标记）',
      find: function (scope) {
        var cands = Array.prototype.slice.call(
          scope.querySelectorAll('[contenteditable="true"][role="textbox"], [contenteditable="true"][aria-label]'));
        cands = cands.filter(function (el) { return shell.isVisible(el); });
        return shell.pickLargest(cands);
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
        return el && shell.isVisible(el) ? el : null;
      }
    },
    {
      name: '类名·DraftJS 编辑器',
      why: 'public-DraftEditor-content 是 DraftJS 的根类名',
      find: function (scope) {
        var cands = Array.prototype.slice.call(
          scope.querySelectorAll('.public-DraftEditor-content[contenteditable="true"], [class*="DraftEditor-content" i]'));
        cands = cands.filter(function (el) { return shell.isVisible(el); });
        return shell.pickLargest(cands);
      }
    },
    {
      name: '结构·发布表单里最大的可编辑区',
      why: '页面上最大的可见 contenteditable',
      find: function (scope) {
        var cands = Array.prototype.slice.call(scope.querySelectorAll('[contenteditable="true"]'));
        cands = cands.filter(function (el) { return shell.isVisible(el); });
        return shell.pickLargest(cands);
      }
    }
  ];

  // 文件输入（图片上传入口）。
  //
  // L1 为什么不能只是「文档顺序里第一个」（2026-11-15 真机只读观测）：
  // `https://x.com/compose/post` 上有**两个** `input[data-testid="fileInput"]`，
  // accept 一样（image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime）、
  // 都是 multiple、box 都是 0×0，`shell.isVisible` 对两个都返回 true。它们分别坐在
  // 两个 `[role="dialog"]` 里：
  //   · dialog A：box `[0,0,1282,0]`——高度 0，是背后那条内联发布框；
  //   · dialog B：box `[341,38,600,289]`——真正的发布框。
  // 现在 `document.querySelector` 取文档顺序第一个，实测第一个恰好属于 dialog B
  // （它的 nav 宽 498、x=349，落在 341..941 内；第二个 nav 从 x=333 起，落在
  // dialog B 之外）——**今天是靠运气对的**。所以这里把「运气」变成判据：
  // 候选取「祖先里最近的 [role=dialog] 面积最大」的那个；没有 dialog、或 dialog
  // 里没有候选时，退回文档顺序第一个（= 现在行为，真机上选中的元素不变）。
  //
  // 为什么 dialog 的可见性**不能**用 shell.isVisible：它对高度 0 的 dialog A 也返回
  // true（祖先链没有 display:none，getClientRects 在 jsdom 之外由浏览器给、而
  // 0 高度的元素照样有 rect 列表）。所以这里直接用 getBoundingClientRect 的
  // `width*height > 0` 做门、用面积大小做比较。
  var FILE_SEL = 'input[data-testid="fileInput"], input[type="file"][accept*="image"]';

  function nearestDialog(el) {
    try {
      if (el && el.closest) return el.closest('[role="dialog"]');
    } catch (e) { /* 忽略 */ }
    return null;
  }

  function dialogArea(dialog) {
    if (!dialog) return 0;
    try {
      var r = dialog.getBoundingClientRect();
      return (r.width || 0) * (r.height || 0);
    } catch (e) { return 0; }
  }

  var FILE_LAYERS = [
    {
      name: '语义·图片文件输入',
      why: 'data-testid=fileInput / accept 里带 image，优先取最大可见 dialog 里的那个',
      find: function (scope) {
        var cands = [];
        try {
          cands = Array.prototype.slice.call(scope.querySelectorAll(FILE_SEL));
        } catch (e) { cands = []; }
        if (!cands.length) return null;
        var best = cands[0], bestArea = -1;
        for (var i = 0; i < cands.length; i++) {
          // 没有 dialog 包裹的候选面积记 0：它永远竞争不过 dialog 里的候选，
          // 但又是「没有 dialog」时的退回目标（best 初值就是 cands[0]）。
          var area = dialogArea(nearestDialog(cands[i]));
          if (area > bestArea) { bestArea = area; best = cands[i]; }
        }
        return best;
      }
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
          if (shell.isVisible(inputs[i])) return inputs[i];
        }
        return inputs.length ? inputs[0] : null;
      }
    }
  ];

  // 话题联想下拉的候选容器。
  //
  // 为什么只剩两层（2026-11-15 真机观察探针，零点击）：原来还有第三层
  // 「结构·页面里的候选列表」——「页面上第一个可见、带 li/role=option 的
  // ul/ol/role=list」。真机上这一层在**空发布框、一个字都没写**的时候就命中
  // 右侧栏的「推荐关注」（`ul[role=list]` + 3 个 `li[role=listitem]`，文字形如
  // 「示例用户@demo_userFollowClick to Follow …」），
  // 于是 findSuggestion 永远返回「推荐关注」的第一个人——点它可能导航走、
  // 可能点到 Follow 按钮。它对话题联想**没有任何区分能力**，所以整个删掉。
  // 前两层（listbox / hashtag / suggest 类名，dropdown / popover 类名）语义上
  // 是对的，只是当前这个 X 版本没有这种节点；将来 X 真加了联想下拉还能用。
  //
  // 找不到下拉**不是缺陷**：X 的 hashtag 是发布时自动成链的，不需要点候选，
  // 话题以正文里的 #纯文本 形态留下即可（applyTopics 用 hasTopic 复核正文，
  // 会正常记为 applied，不会误报 missing）。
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

  // ── 页面状态 ────────────────────────────────────────────
  //
  // Web Intent 的发布页：`https://x.com/intent/post?text=…&hashtags=…`
  // 它和 `/compose/post` 一样是 dialog 里的 DraftJS，所以 BODY_LAYERS / FILE_LAYERS
  // 一层都不用改；差别只在「正文已经由 X 自己填好了」（见 fillBody）。
  var INTENT_PATH = '/intent/post';

  function pagePath(win) {
    try {
      var loc = win && win.location;
      if (!loc) return '';
      var p = String(loc.pathname || '');
      return p || String(loc.href || '');
    } catch (e) { return ''; }
  }

  function isIntentPage(win) {
    // 只认路径前缀：query 里带什么不影响判定（hash 不算，X 的 intent 不用 hash）。
    return pagePath(win).indexOf(INTENT_PATH) === 0;
  }

  // 从 URL 里取出 intent 自己带的 hashtags（裸词数组，去 '#'、去重、保序）。
  //
  // 为什么回读校验非得解析 URL：X 会把 hashtags 参数展开成正文末尾的
  // `#科技 #AI `（2026-11-15 真机实测），所以「期望的读回文本」= 稿件正文 + 话题后缀，
  // 不是稿件正文本身。不知道 URL 带了哪些话题，就会把一次**正常**的预填补判成失配，
  // 然后让用户去手动粘贴一份其实已经填好的正文。
  function hashtagsFromUrl(win) {
    try {
      var q = String((win && win.location && win.location.search) || '');
      var m = /[?&]hashtags=([^&]*)/.exec(q);
      if (!m) return [];
      var out = [];
      var parts = decodeURIComponent(m[1]).split(',');
      for (var i = 0; i < parts.length; i++) {
        var t = shell.trim(parts[i]).replace(/^#+/, '');
        if (t && out.indexOf(t) < 0) out.push(t);
      }
      return out;
    } catch (e) { return []; }
  }

  // 期望的读回文本：稿件正文 + intent 的话题后缀（没有话题时就是正文本身）。
  function expectedText(win, value) {
    var want = shell.text(value);
    var words = hashtagsFromUrl(win);
    if (!words.length) return want;
    var suffix = '';
    for (var i = 0; i < words.length; i++) {
      if (i) suffix += ' ';
      suffix += '#' + words[i];
    }
    return want + ' ' + suffix;
  }

  function coversViewport(el, win) {
    try {
      var r = el.getBoundingClientRect();
      var w = win.innerWidth || 0, h = win.innerHeight || 0;
      if (!w || !h) return false;
      return (r.width * r.height) >= (w * h * 0.5);
    } catch (e) { return false; }
  }

  function findBodyElement(scope) {
    var hit = shell.pickLayered(BODY_LAYERS, scope);
    return hit ? hit.el : null;
  }

  function detectLogin(win, scope) {
    var doc = scope || win.document;
    try {
      var u = String(win.location && win.location.href || '');
      if (/\/i\/flow\/login|\/login|\/signup/i.test(u)) {
        return { hit: { layer: '语义·URL 含 login', why: u }, cover: true };
      }
    } catch (e) { /* 忽略 */ }
    var hit = shell.pickLayered(LOGIN_LAYERS, doc);
    if (!hit) {
      var bodyText = '';
      try { bodyText = (doc.body && doc.body.textContent) || ''; } catch (e2) { bodyText = ''; }
      if (bodyText && bodyText.length < 4000 && LOGIN_TEXT.test(bodyText)) {
        return { hit: { layer: '语义·页面登录文案', why: '页面上出现「Log in / Sign up」' }, cover: false };
      }
      return null;
    }
    var editor = findBodyElement(doc);
    var cover = coversViewport(hit.el, win);
    if (editor && !cover) return null;
    return { hit: hit, cover: cover };
  }

  function detectPage(win, scope) {
    var doc = scope || win.document;
    var body = findBodyElement(doc);
    var login = detectLogin(win, doc);
    // Web Intent 页（/intent/post）和 /compose/post 一样是 dialog 里的 DraftJS，
    // 判定逻辑完全同一套；把 intent 标记带回上面，面板与回读校验要知道
    // 「这一页的正文应该是 X 自己预填好的」。
    if (!body && login) return { state: 'login', login: login, body: null, intent: false };
    if (body) return { state: 'editor', login: null, body: body, intent: isIntentPage(win) };
    return { state: 'unknown', login: login, body: null, intent: isIntentPage(win) };
  }

  // ── 正文「填入」= 只校验预填，一个字节都不写 ────────────
  //
  // 为什么整个写入路径被删掉（2026-11-15 真机返工，每条结论都是多次观测，
  // 完整记录见 docs/X_DOM_ANALYSIS.md §四「2026-11-15 更正」）：
  //
  //   X 的 composer 是 **DraftJS 的 contenteditable**。程序化写入**每一条路**
  //   都能把字写进 DOM——用 DOM 读回当判据，条条「成功」；而 X 点发布时用的是
  //   **另一份内部状态**。换成 X 自己的字数环当判据（`[role="progressbar"]` 的
  //   `aria-valuenow`，已用 7 个真键盘标定点确认映射是 `floor(len/280*100)`：
  //   10 字→3、27 字→9，标定完全吻合）才知道条条都是坏的：
  //     · 塌缩到末尾 + execCommand：DOM 读回 28 字，环 = 6（≈17 字）；
  //     · 全选 + execCommand：DOM 读回 28 字，环 = 6；
  //     · `textContent` 兜底：DOM 读回 28 字，环**不存在**（编辑器未注册）。
  //   首次写入的坏法形态还不稳定：有时重复最后一行（28→41）、有时丢掉第一行
  //   （28→14）、有时把最后一行塞到第一行末尾（20→26）。
  //   已排除的路径（全部真机实测）：合成 paste、`execCommand('insertText')`、
  //   `execCommand('insertHTML')`（文本翻四倍）、合成 `input` 事件（`typeText`，
  //   一个字不落）、合成 `beforeinput`（`defaultPrevented=false`，DraftJS 不接）、
  //   合成 composition 事件（不落字）、`textContent`（发布框被打死）。
  //   首页内联发布框和 `/compose/post` 弹窗行为一样，都不可靠。
  //
  //   唯一在真机上验证可用的路径是**官方 Web Intent**：
  //   `https://x.com/intent/post?text=…&hashtags=…` 由 **X 自己的代码**把文字填进
  //   发布框（service worker 开页时拼好，见 platform-adapters.js 的 xIntentUrl），
  //   内部状态天然正确：单段/多段/特殊字符/emoji/278 字长文全部逐字正确，
  //   Post 按钮解禁，编辑器是活的（聚焦后真键盘字符正确落在末尾、Backspace 正确还原）。
  //
  //   于是这个函数只剩一件事：**读回当前正文，跟期望文本比**。比得上 → ok；
  //   比不上 → 明确失败 + 请用户手动粘贴（不再尝试任何写入）。
  //   比的是两层：sameText（忽略空白差异）+ 段落结构（sameText 看不见的那种
  //   损坏，见 blocksOf 上方的注释）——两层都过才算「填好了」。
  //
  // 期望文本不是稿件正文本身：intent 页上 X 会在末尾追加 hashtags 参数换来的
  // `#科技 #AI `，所以用 expectedText 把那段后缀算进去再比（见那里的注释）。
  //
  // 等预填的那段轮询**不在这里**，在 fillSlot 的 pickLayered 那道门里
  // （awaitLayered，见那里的注释）：门只跑一次，门跑的时候 composer 还没渲染
  // 出来就是「页面上找不到发布正文框」的硬失败，下游这段轮询救不了门本身
  // （2026-11-17 真机实测踩到：SW 开页后立刻写槽，X 的 composer 与预填都是
  // 客户端渲染，首读连框都没找到）。

  // 按块界归一：切成「块」（段）数组，每块内部空白折叠、丢掉空块。
  //
  // 为什么必须按块比、不能比换行条数（2026-11-17 真机实测，作废旧结论）：
  // DraftJS 每个段落一个块，`innerText` 在块界会多插换行，多段正文的读回
  // 换行数必然**多于**期望——真机实测同一篇稿期望 18 个换行、读回 27 个，
  // 而段落其实完好无损。旧判据 `wantLines === gotLines` 因此把一次**正常**的
  // 预填补判成失配 → needsManual → fillSlot 提前返回，第 684 行的图片上传
  // 整段没跑到（图片从来没被上传过，全是这个假阴性连累的）。
  //
  // 但也不能因此把 `===` 改成 `>=`：那会连「段落真的丢了/被压平」一起放过。
  // 块数组逐段比同时抓住两类故障：
  //   · 块数变少 = 段落内容丢失，或多段被压成一段；
  //   · 块数变多 = 段落被拆碎；
  //   · 某一块内容不同 = 段落内容变了或顺序错。
  // DraftJS 多插的那些换行落在块界上，切块 + 丢空块之后自然消失，所以这套判据
  // 对「块界多一个换行」免疫、对「块内容变了」敏感。
  function blocksOf(s) {
    return String(s == null ? '' : s)
      .split(/\r\n|\r|\n/)
      .map(function (b) { return b.replace(/\s+/g, ' ').trim(); })
      .filter(function (b) { return b.length > 0; });
  }

  function blocksEqual(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  async function fillBody(win, el, value) {
    var res = {
      ok: false, path: '', readback: '', charCount: 0, expected: 0,
      attempts: 0, needsManual: false, detail: ''
    };
    if (!el) return res;
    var want = expectedText(win, value);
    res.expected = want.length;
    // attempts 恒 0：这个函数不做任何写入尝试（字段留着只为不破坏 res 形状）。
    res.readback = shell.readEditableText(el);
    res.charCount = res.readback.length;
    // 段落结构判据。sameText 仍然先算——它回答「文字（忽略空白差异）是不是同一份」，
    // 块比回答「段落是不是同一份、同一个顺序」。块比过得来 sameText 一定过得来
    // （块数组相等 ⟹ 归一化后的整串相等），所以反之不成立时先看 sameText 才能
    // 说清失配的是哪一种。
    //
    // 为什么这道判据必须存在（sameText 不够）：sameText 比较前会把 `\n` 折成
    // 空格（`replace(/\s+/g,' ')`），所以「换行被压平」这种损坏它判不出来——
    // 多段正文静默变成一段，而面板照常说「已填好，待发布」。那正是这次返工要
    // 消灭的假成功。为什么不改 sameText 本身：XHS 的填入也在用它，改共有行为
    // （换行从「不算差异」变成「算差异」）会让 XHS 侧所有 <br>/<p> 形状的读回
    // 开始失配，风险不对等。
    var wantBlocks = blocksOf(want);
    var gotBlocks = blocksOf(res.readback);
    if (blocksEqual(wantBlocks, gotBlocks)) {
      res.ok = true;
      // intent 页上这次预填是 X 自己做的；别的页面上「框里已经是这篇正文」
      // 同样是零写入成功，但来源不是 intent——路径名要说实话，面板靠它区分。
      res.path = isIntentPage(win) ? 'intent' : 'prefilled';
      return res;
    }
    // 失配诊断。先分清是「文字就对不上」还是「文字对得上、段落结构对不上」：
    // 前者多半是内容变了/丢了/顺序错了，后者是多段被压成一段——两种在用户侧
    // 的处置不一样，所以文案要分开说。块数少了是「压平或丢失」，多了是「拆碎」。
    var head = '预填进来的正文段落对不上：期望 ' + wantBlocks.length + ' 段，实际 '
      + gotBlocks.length + ' 段';
    if (shell.sameText(res.readback, want)) {
      res.detail = head + '——'
        + (gotBlocks.length < wantBlocks.length
          ? '多段正文可能被并成了一段（或段落丢了）。'
          : '段落可能被拆碎了。');
    } else {
      res.detail = head + '——段落内容或顺序对不上。';
    }
    res.needsManual = true;
    return res;
  }

  // ── 话题 ────────────────────────────────────────────────
  function dedupeTags(tags) {
    var out = [];
    var list = shell.arr(tags);
    for (var i = 0; i < list.length; i++) {
      var t = shell.trim(list[i]);
      if (!t) continue;
      if (t.charAt(0) === '#') t = t.slice(1);
      if (!t) continue;
      if (out.indexOf(t) >= 0) continue;
      out.push(t);
    }
    return out;
  }

  function hasTopic(bodyEl, bodyText, tag) {
    if (bodyText && bodyText.indexOf('#' + tag) >= 0) return true;
    try {
      var chips = bodyEl.querySelectorAll(
        '[data-testid*="hashtag" i], [class*="hashtag" i], [class*="topic" i], [class*="tag" i]');
      for (var i = 0; i < chips.length; i++) {
        if (shell.trim(chips[i].textContent) === tag) return true;
      }
    } catch (e) { /* 忽略 */ }
    return false;
  }

  // 候选项文字能不能对上这个话题。
  //
  // 为什么需要这道闸：选择器分层是「宽松 → 严格」，而真机上（2026-11-15 观察
  // 探针）语义层/类名层在 X 上从来不命中，结构兜底层又已删——剩下能命中的容器
  // 照样可能是错的（侧栏、趋势、推荐关注都是列表）。点错一个列表项可能导航走、
  // 可能点到 Follow 按钮，所以命中容器之后还必须逐项核对文字。
  //
  // 规则刻意保守（宁可返回 null 让话题留成正文里的 #纯文本，也不能点错东西）：
  //   · 两边都去掉前导 '#'、转小写、trim 后比较；
  //   · 接受「项文字以话题开头」——X 的候选项常带后缀说明（如 '#AI · 人工智能'）；
  //   · 接受完全相等；
  //   · **不接受**「话题只是项文字的一小段」这种宽松包含：项 '#AI' 不因为话题是
  //     '#AIGC' 就被点（反方向来的一概不点）。正向的前缀联想（话题 '#AI' 命中
  //     项 '#AIGC'）是可接受的，X 的候选本来就是前缀联想。
  function suggestionMatches(itemText, tag) {
    var got = shell.trim(itemText).replace(/^#+/, '');
    var want = shell.trim(tag).replace(/^#+/, '');
    got = shell.trim(got).toLowerCase();
    want = shell.trim(want).toLowerCase();
    if (!got || !want) return false;
    return got === want || got.indexOf(want) === 0;
  }

  // 在联想下拉里找一个**文字对得上这个话题**的候选；找不到就返回 null。
  //
  // tag 为空时直接返回 null：没有话题可核对就不点任何东西——点错比不点严重
  // （可能导航走、可能点到关注按钮）。
  function findSuggestion(scope, tag) {
    if (!shell.trim(tag)) return null;
    var hit = shell.pickLayered(SUGGEST_LAYERS, scope);
    if (!hit) return null;
    var list = hit.el;
    var items = [];
    try {
      items = Array.prototype.slice.call(
        list.querySelectorAll('[role="option"], li, [class*="item" i], [class*="option" i]'));
    } catch (e) { items = []; }
    for (var i = 0; i < items.length; i++) {
      if (!shell.isVisible(items[i])) continue;
      var txt = shell.trim(items[i].textContent);
      if (!txt) continue;
      // 文字对不上话题：这一项不是用户要的话题，跳过（宁可找不到）。
      if (!suggestionMatches(txt, tag)) continue;
      return items[i];
    }
    return null;
  }

  // 话题**只做校验：不写、不点**。
  //
  // 2026-11-15 真机返工之前，这个函数会往正文里 append '#tag '、再点联想下拉第一项。
  // 现在 X 的话题由 intent URL 的 hashtags 参数交给 **X 自己**处理（真机实测：X 在
  // 发布框末尾追加 `#科技 #AI `，发布时自动成链）——插件再写一遍只会得到重复话题，
  // 而点联想下拉在真机上压根没有候选可点（观察探针五个时点全无下拉），点错列表
  // （侧栏「推荐关注」、趋势）反而可能导航走或点到 Follow。所以整条写入+点击路径
  // 从 X 的主流程上撤掉，只剩「这个话题在不在框里」这一问。
  //
  // SUGGEST_LAYERS / findSuggestion / suggestionMatches **一个都没删**：它们是防
  // 「点错列表」的闸门（文字核对那一层尤其），将来 X 真加了联想下拉还用得上，
  // t_platform_content.js 里仍在直接测它们。只是 X 这条主路径不再调用。
  async function applyTopics(win, bodyEl, bodyText, tags) {
    var res = { applied: [], missing: [], picked: 0 };
    var list = dedupeTags(tags);
    for (var i = 0; i < list.length; i++) {
      var tag = list[i];
      if (!tag) continue;
      // bodyText 是**读回**的正文（含 intent 追加的话题后缀），所以预填成功时
      // 这里直接就是 applied；只有在框里找不到这个话题时才进 missing。
      if (hasTopic(bodyEl, bodyText, tag)) res.applied.push(tag);
      else res.missing.push(tag);
    }
    return res;
  }

  // ── 图片 ────────────────────────────────────────────────
  function countThumbnails(win, fileInput) {
    var doc = win.document;
    var layers = [
      {
        name: '语义·文件输入所在容器',
        why: '媒体区里已经出现的缩略图',
        count: function () {
          if (!fileInput) return 0;
          var c = null;
          try {
            c = fileInput.closest('form, [class*="media" i], [class*="upload" i], [class*="preview" i]');
          } catch (e) { c = null; }
          return c ? c.querySelectorAll('img').length : 0;
        }
      },
      {
        name: '类名·预览/缩略图容器',
        why: '页面上带 preview / thumb / media 类名的图片',
        count: function () {
          return doc.querySelectorAll('[class*="preview" i] img, [class*="thumb" i] img, [class*="media" i] img').length;
        }
      },
      {
        name: '结构·新出现的 blob/data 图片',
        why: '上传后页面新增的图片',
        count: function () {
          return doc.querySelectorAll('img[src^="blob:"], img[src^="data:"]').length;
        }
      }
    ];
    for (var i = 0; i < layers.length; i++) {
      var n = 0;
      try { n = layers[i].count(); } catch (e) { n = 0; }
      if (n > 0) return { count: n, layer: layers[i].name, why: layers[i].why };
    }
    return { count: 0, layer: '未命中任何一层', why: '页面上没有找到缩略图' };
  }

  // 缩略图也是**客户端渲染**的，而且比 composer 慢得多：X 收到文件要走
  // 「读文件 → 重编码 → 上传 → 出 blob 缩略图」一整条异步流水线。
  //
  // 2026-11-17 真机实测：固定 sleep(320ms) 后三层全 0（面板报「上传前 0 张、
  // 上传后 0 张」，状态「填入失败，可重试」），而同一个发布框里
  // [data-testid="attachments"]、blob 缩略图（2304×1728）、Remove media
  // 按钮全都在——只是 3 秒上下才出现。固定睡眠把一次**已经成功**的上传判成
  // 失败，用户被叫着「重试」，而重试只会再传一张。
  //
  // 轮询本体在 platform-shell.js 的 awaitCount（xhs / x 共用一份，不复制两个
  // 实现）：有界轮询，等到就返回，超时把最后一次观测值 + 实际等了多久交回去
  // 照实报（别再让「媒体区还没渲染完」这种猜测冒充事实）。
  var THUMB_POLLS = 50;
  var THUMB_POLL_MS = 100;

  async function awaitThumbnails(win, fileInput, need) {
    return await shell.awaitCount(
      function () { return countThumbnails(win, fileInput); },
      need,
      { polls: THUMB_POLLS, every: THUMB_POLL_MS }
    );
  }

  // 图片填入 + 缩略图回读。
  //
  // 为什么判据是**增量**（`>= before + files.length`）而不是绝对计数
  // （`>= files.length`）——同小红书那次「页面已经有图」的修法：
  // 空发布框上三层都是 0（L1 的 `closest(form/media/upload/preview)` 返回 null
  // 恒为 0；L2 依赖 `[class*="media" i]` 而 X 用哈希类名，实测 mediaEls=0 /
  // previewEls=0 / thumbEls=0；只有 L3 `img[src^="blob:"]` 能命中）。空框上
  // 绝对计数暂时不假成功，**但框里已经有图时必然假成功**（用户自己的草稿、
  // 或同一份槽填了两次）：那时 L3 早就 >= files.length，传没传进去都报成功。
  // 增量判据把「上传前有几张」减掉，只看这一次有没有真的多出来。
  async function fillImages(win, fileInput, entries, limit) {
    var out = {
      ok: false, count: 0, before: 0, files: 0, waited: 0,
      failed: [], layer: '', why: '', skipped: 0
    };
    var list = shell.arr(entries);
    if (limit != null && list.length > limit) {
      out.skipped = list.length - limit;
      list = list.slice(0, limit);
    }
    if (!list.length) { out.layer = '（没有图片）'; out.why = '稿件里没有图片'; return out; }
    if (!fileInput) return out;
    // 上传前的缩略图数：增量判据的基线，也是失败诊断里要报的数。
    out.before = countThumbnails(win, fileInput).count;
    var files = [];
    for (var i = 0; i < list.length; i++) {
      var f = await shell.imageEntryToFile(win, list[i], 'pubkit-image-' + (i + 1));
      if (f) files.push(f);
      else out.failed.push(describeEntry(list[i]));
    }
    if (!files.length) return out;
    shell.setInputFiles(win, fileInput, files);
    var thumbs = await awaitThumbnails(win, fileInput, out.before + files.length);
    out.count = thumbs.count;
    out.layer = thumbs.layer;
    out.why = thumbs.why;
    out.files = files.length;
    out.waited = thumbs.waited;
    out.ok = thumbs.count >= out.before + files.length;
    return out;
  }

  function describeEntry(entry) {
    if (!entry) return '(空)';
    if (typeof entry === 'string') return entry;
    return entry.path || entry.url || entry.dataUrl || '(未知来源)';
  }

  // ── 填入主流程 ──────────────────────────────────────────
  //
  // 等发布框「真的就位」——不只是元素出现，还要（intent 页上）等 X 把正文预填进去。
  //
  // 为什么等待必须在 pickLayered 这道**门里**（2026-11-17 真机实测记下的竞争）：
  // 槽是 SW 开页后**立刻**写进 storage 的，而 X 的 composer 与预填都是客户端渲染，
  // 两者没有先后保证。pickLayered 这道门只跑一次：它跑的时候框还没渲染出来，
  // 得到的就是「页面上找不到：发布正文框、图片文件输入框」的**硬失败**——
  // 而 fillBody 里那段轮询在这道门的下游，压根救不了门本身（真机上就是这么败的：
  // 面板说找不到框，而同一个 URL 过几秒再点「重新填入」一切都好）。
  //
  // 所以门自己等：元素出现，且（仅 intent 页、且这篇稿有正文时）框里已经有字。
  // 非 intent 页（手动模式的 /compose/post）没有「X 会预填」这个承诺，空框就是
  // 空框，仍然立即失败不空等。
  //
  // 轮询本体在 platform-shell.js 的 awaitLayered（2026-11-18 起 xhs / x 共用一份：
  // 小红书真机上也败了同一类竞争，见那边 fillSlot 的注释），这里只做转发。
  async function awaitLayered(layers, doc, opts) {
    return await shell.awaitLayered(layers, doc, opts);
  }

  async function fillSlot(slot, ctx) {
    var win = ctx.win;
    var doc = ctx.doc;
    var panel = ctx.panel;
    var spec = ctx.spec;
    var plan = (slot && slot.plan) || {};
    var notes = [];

    var body = shell.text(slot && slot.html);
    var tags = dedupeTags(plan.tags);
    var imageEntries = shell.arr(plan.images);
    if (!imageEntries.length && plan.cover) imageEntries = [plan.cover];

    var bodyHit = await awaitLayered(BODY_LAYERS, doc, {
      needText: isIntentPage(win) && !!shell.trim(body)
    });
    var fileHit = imageEntries.length
      ? await awaitLayered(FILE_LAYERS, doc, {})
      : shell.pickLayered(FILE_LAYERS, doc);
    var picks = {
      body: bodyHit ? { layer: bodyHit.layer, why: bodyHit.why } : null,
      file: fileHit ? { layer: fileHit.layer, why: fileHit.why } : null
    };
    if (ctx.debug) ctx.debug.picks = picks;
    if (panel && panel.root) {
      if (bodyHit) panel.root.setAttribute('data-pubkit-body-layer', bodyHit.layer);
      if (fileHit) panel.root.setAttribute('data-pubkit-file-layer', fileHit.layer);
    }

    var missing = [];
    if (!bodyHit) missing.push('发布正文框');
    if (imageEntries.length && !fileHit) missing.push('图片文件输入框');
    if (missing.length) {
      return {
        ok: false, overLimit: false, missing: missing, notes: notes,
        detail: '页面上找不到：' + missing.join('、') + '（选择器分层全部落空，平台可能改版了）',
        path: ''
      };
    }

    // ── 正文（Web Intent 预填 → 只校验，不写）──
    var bodyRes = await fillBody(win, bodyHit.el, body);
    if (!bodyRes.ok) {
      // **不再尝试任何写入路径**：真机上每条路都能写进 DOM、而 X 发布时用的是另一份
      // 内部状态（2026-11-15 实测，见 fillBody 上方长注释）。硬写的结局是「面板说
      // 已填好、用户点 Post 发出的是残缺/翻倍的正文」——比明确失败糟得多。
      // 所以这里给一句**可执行**的话：请用户自己粘贴，并且说清为什么插件不自己写。
      return {
        ok: false, overLimit: false, missing: picks, notes: notes,
        needsManual: true,
        detail: 'X 的发布框没有预填成功（期望 ' + bodyRes.expected + ' 字，实际 '
          + bodyRes.charCount + ' 字）。' + (bodyRes.detail || '')
          + '请手动把正文粘贴进去——插件无法可靠地直接写入'
          + ' X 的编辑器（真机实测：能写进 DOM，但 X 发布时用的是另一份内部状态）。',
        path: ''
      };
    }

    // ── 话题（只校验；hashtags 由 intent URL 交给 X 自己追加）──
    var topicRes = { applied: [], missing: [], picked: 0 };
    if (tags.length) {
      topicRes = await applyTopics(win, bodyHit.el, bodyRes.readback, tags);
      if (topicRes.missing.length) {
        notes.push('以下话题没有出现在发布框里（Web Intent 的 hashtags 参数应该带上它们）：'
          + topicRes.missing.join('、'));
      }
    }

    // ── 图片 ──
    var imgRes = {
      ok: true, count: 0, before: 0, files: 0,
      failed: [], layer: '', why: '', skipped: 0
    };
    if (imageEntries.length && fileHit) {
      imgRes = await fillImages(win, fileHit.el, imageEntries, spec.imageLimit);
      if (imgRes.skipped) {
        notes.push('图片超过 X 上限（' + spec.imageLimit + ' 张），多出的 ' + imgRes.skipped + ' 张没有填入');
      }
      if (imgRes.failed.length) {
        notes.push('图片没进去 ' + imgRes.failed.length + ' 张：' + imgRes.failed.join('、'));
      }
      // 增量不足时给**准确**的诊断（上传前 N 张 / 上传后 M 张 / 这次要传 K 张），
      // 不笼统说「平台可能改版了」——「框里本来就有图」和「真的没传进去」是两回事。
      if (imgRes.files && !imgRes.ok) {
        notes.push('图片没落稳：上传前 ' + imgRes.before + ' 张、上传后 ' + imgRes.count
          + ' 张（等了 ' + imgRes.waited + ' ms 仍没多出来），这一批要传 ' + imgRes.files
          + ' 张。可能是媒体区还没渲染完，也可能是页面改版了（缩略图命中层：'
          + imgRes.layer + '）。');
      }
    }

    // ── 回读校验汇总 ──
    // finalText 是**框里的实际内容**（含 intent 追加的话题后缀），所以字数与超限判据
    // 都是用户将在 X 上看到的真实数字，不是稿件正文的字符数。
    var finalText = shell.readEditableText(bodyHit.el);
    var overLimit = spec.textLimit != null && finalText.length > spec.textLimit;
    var detail = [];
    detail.push('正文 ' + finalText.length + ' 字（上限 ' + spec.textLimit + '）');
    // 正文来源要说实话：intent = X 自己的 Web Intent 预填；prefilled = 框里本来
    // 就是这篇正文（用户自己粘过）——两者都是零写入，但不是一个原因。
    detail.push('正文来源 ' + (bodyRes.path === 'intent'
      ? 'X 的 Web Intent 预填'
      : '发布框里已是这篇正文（插件没有写入）'));
    // 增量形态：上传前 before 张 → 现在 count 张，这一批应传 files 张。
    if (imageEntries.length) {
      detail.push('图片 ' + imgRes.before + ' → ' + imgRes.count + ' / 应传 ' + imgRes.files + ' 张');
    }
    if (tags.length) detail.push('话题 ' + topicRes.applied.length + '/' + tags.length + ' 个');
    if (imgRes.layer) detail.push('缩略图命中层：' + imgRes.layer);
    if (picks.body) detail.push('正文命中层：' + picks.body.layer);

    var ok = true;
    // 同样用增量：框里本来就有图时，绝对计数会把它算成「传成功了」。
    if (imageEntries.length && imgRes.files && !imgRes.ok) ok = false;

    return {
      ok: ok,
      overLimit: overLimit,
      missing: picks,
      notes: notes,
      detail: detail.join('｜'),
      path: 'x:' + bodyRes.path,
      charCount: finalText.length,
      limit: spec.textLimit
    };
  }

  // ── 面板与主循环 ────────────────────────────────────────
  var debug = {
    platform: PLATFORM,
    version: shell.VERSION,
    state: 'boot',
    picks: null,
    results: []
  };
  if (typeof globalThis !== 'undefined') globalThis.__pubkitX = debug;

  var panel = null;
  var currentSlot = null;
  var currentKey = null;
  var filling = false;

  function spec() {
    if (!adapters) {
      return { label: 'X', titleLimit: 0, textLimit: 280, imageLimit: 4, topicMode: 'inline' };
    }
    return adapters.getPlatform(PLATFORM);
  }

  function setLoginState() {
    debug.state = 'login';
    if (!panel) return;
    panel.setStatus('请先登录 X，然后刷新本页', 'warn');
    panel.setDetail('检测到登录页/登录遮罩：未登录时平台不会渲染 composer，填不进去也不会去登录。');
    panel.setFillEnabled(false);
  }

  async function runFill() {
    if (!currentSlot || filling) return;
    filling = true;
    var sp = spec();
    if (panel) {
      panel.setStatus('正在填入…', 'info');
      panel.setFillEnabled(false, '正在填入…');
    }
    var res;
    try {
      res = await fillSlot(currentSlot, {
        win: panelWin(), doc: panelDoc(), panel: panel, spec: sp, debug: debug
      });
    } catch (e) {
      res = { ok: false, detail: '填入异常：' + (e && e.message ? e.message : String(e)), notes: [], missing: null };
    }
    filling = false;
    debug.results.push(res);
    debug.state = res.ok ? (res.overLimit ? 'over-limit' : 'filled') : 'failed';
    applyResult(res);
  }

  function applyResult(res) {
    if (!panel) return;
    var detail = res.detail || '';
    if (res.notes && res.notes.length) {
      detail = detail ? (detail + '\n' + res.notes.join('\n')) : res.notes.join('\n');
    }
    if (res.ok && res.overLimit) {
      panel.setStatus('超长，需你精简或拆条', 'warn');
      panel.setDetail(detail + '\n正文已原样填入（未截断），但超过 X 上限 ' + res.limit
        + ' 字。请手动精简，或拆成多条发布。');
      panel.setFillEnabled(true, '重新填入');
      panel.toast('正文超长：请精简或拆条', 'warn');
    } else if (res.ok) {
      panel.setStatus('已填好，待发布', 'ok');
      panel.setDetail(detail + '\n发布由你自己点「Post」——PubKit 不会代发。');
      panel.setFillEnabled(false, '已填好，待发布');
      panel.toast('已填好，待发布', 'ok');
    } else if (res.needsManual) {
      // 插件没有可靠的写入路径，**重试救不了这一种**——所以状态与按钮都不说「重试」，
      // 改成告诉用户「该你手动粘了」。按钮留着（用户改完页面状态还能再查一次）。
      panel.setStatus('待你手动粘贴正文', 'warn');
      panel.setDetail(detail);
      panel.setFillEnabled(true, '重新检查');
      panel.toast('请手动把正文粘贴进发布框', 'warn');
    } else {
      panel.setStatus('填入失败，可重试', 'error');
      panel.setDetail(detail);
      panel.setFillEnabled(true, '重试填入');
      panel.toast('填入失败，可重试', 'error');
    }
    if (currentSlot) {
      shell.reportDraftResult(currentSlot, !!res.ok,
        (res.ok ? '已填入 X 发布页' : '填入失败：' + (res.detail || '')),
        res.path || '', JSON.stringify(res.missing || ''));
    }
  }

  function panelWin() {
    if (panel && panel.win) return panel.win;
    return (typeof window !== 'undefined') ? window : null;
  }
  function panelDoc() {
    if (panel && panel.doc) return panel.doc;
    return (typeof document !== 'undefined') ? document : null;
  }

  function showPreview(slot) {
    if (!panel) return;
    var plan = (slot && slot.plan) || {};
    var tags = dedupeTags(plan.tags);
    var notes = (plan.notes && plan.notes.length) ? plan.notes.join('\n') : '';
    panel.setPreview({
      title: shell.text(slot.title),
      tags: tags,
      images: shell.arr(plan.images),
      notes: notes
    });
  }

  function onSlot(slot, storageKey) {
    currentSlot = slot;
    currentKey = storageKey;
    showPreview(slot);
    var wantsAuto = !(slot.autoInject === 'manual' || slot.autoInject === false);
    if (wantsAuto) {
      setTimeout(function () { runFill(); }, 0);
    } else if (panel) {
      panel.setStatus('待填入', 'info');
      panel.setFillEnabled(true, '一键填入');
    }
    return Promise.resolve({ ok: true });
  }

  function boot() {
    var win = typeof window !== 'undefined' ? window : null;
    var doc = typeof document !== 'undefined' ? document : null;
    if (!win || !doc) return;
    if (String(win.location && win.location.hostname || '').indexOf(HOST) < 0) return;

    panel = shell.createPanel({
      doc: doc, win: win, platform: PLATFORM, label: 'X'
    });
    panel.setStatus('等待稿件…', 'info');
    panel.setFillEnabled(false);
    panel.setFillHandler(function () { runFill(); });

    var pipeline = shell.createSlotPipeline({
      platform: PLATFORM,
      isMine: function (slot) {
        if (!adapters) return true;
        var p = adapters.normalizePlatform(slot.platform);
        return p === PLATFORM;
      },
      onSlot: onSlot
    });
    pipeline.start();
    debug.pipeline = pipeline;

    var waited = 0;
    function tick() {
      try {
        var state = detectPage(win, doc);
        if (state.state === 'login') {
          setLoginState();
        } else if (state.state === 'editor') {
          debug.state = 'ready';
          return;
        }
      } catch (e) {
        console.warn('[pubkit-x] 页面探测异常：', e && e.message);
      }
      waited += 250;
      if (waited >= 30000) {
        setTimeout(tick, 4000);
        return;
      }
      setTimeout(tick, 250);
    }
    setTimeout(tick, 250);
  }

  var api = {
    PLATFORM: PLATFORM,
    HOST: HOST,
    BODY_LAYERS: BODY_LAYERS,
    FILE_LAYERS: FILE_LAYERS,
    SUGGEST_LAYERS: SUGGEST_LAYERS,
    detectPage: detectPage,
    detectLogin: detectLogin,
    findBodyElement: findBodyElement,
    isIntentPage: isIntentPage,
    hashtagsFromUrl: hashtagsFromUrl,
    expectedText: expectedText,
    blocksOf: blocksOf,
    blocksEqual: blocksEqual,
    awaitLayered: awaitLayered,
    awaitThumbnails: awaitThumbnails,
    dedupeTags: dedupeTags,
    hasTopic: hasTopic,
    findSuggestion: findSuggestion,
    applyTopics: applyTopics,
    fillBody: fillBody,
    countThumbnails: countThumbnails,
    fillImages: fillImages,
    fillSlot: fillSlot,
    spec: spec,
    boot: boot
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    // 浏览器里也挂一份到全局（同 platform-shell.js 的 __PubKitPlatform）：
    // ① 真机调试时能在控制台直接翻 BODY_LAYERS / SUGGEST_LAYERS、手点
    //    findSuggestion，不用重新加载脚本；
    // ② 单测（tests/t_platform_content.js）要把 api 拆出来断言——只挂 debug
    //    的话，分层表和 findSuggestion 的签名变了外面根本看不见。
    if (typeof globalThis !== 'undefined') globalThis.__pubkitXApi = api;
    boot();
  }
})();
