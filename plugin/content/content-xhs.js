// ──────────────────────────────────────────────────────
// 小红书创作中心的内容脚本（content-xhs.js）
//
// 目标：把一篇稿件**填进**小红书发布页，然后**停住**——发布由用户自己点。
// 红线：绝不代发（见 platform-shell.js 的 safeClick 守卫）。
//
// 与微信 content.js 的关系：**不共享代码**。微信那份一行没动；这里是照着它
// 的骨架另写的一套（挂载守卫 → 槽消费 → 预览卡 → 一键填入 → toast → 失败提示）。
// 与微信的差别在于：**填入的是平台的 DOM，不是编辑器 API**，所以这里没有
// 「官方 JSAPI / execCommand 两条注入路径」那套分支，只有「找到元素 → 写值
// → 回读校验」三步。
//
// 选择器策略（**分层**，每层都能自解释命中了哪一层）：
//   第 1 层 语义/属性：placeholder / maxlength / contenteditable / accept
//   第 2 层 常见类名  ：ql-editor / d-text / upload-input 之类
//   第 3 层 结构兜底  ：按 DOM 关系猜（标题在正文区上方、文件输入在上传区里）
//
// 真机调研（2026-11-15，探针 tools/probe-xhs-publish.js）已确认两件关键事：
//   ① 发布页必须带 ?target=image 才落在「上传图文」tab；裸 /publish/publish 落在
//      「上传视频」tab，那一页标题/正文选择器全部落空。所以 URL 带 query param，
//      **并且**脚本另有一点「点 上传图文 tab」兜底（ensureImageTab），不把 URL 当唯一依赖。
//   ② 「上传图文」tab 是渐进披露：没传图时标题框/正文区**不在 DOM 里**，只有上传区。
//      所以 fillSlot 的顺序是「先传图 → 等表单渲染 → 再找并填标题/正文/话题」。
//   ③ 传图**之后**的实测（2026-11-15 补齐）：标题命中 `语义·标题输入框`（input.d-text，
//      placeholder「填写标题会有更多赞哦」，500×24）；正文命中 `语义·contenteditable 正文区`
//      （`isTitleish` + `pickLargest` 选中 div.tiptap.ProseMirror，632×140）；
//      `setEditableText` 主路径完全成立（insertText 返回 true、未触发 textContent 兜底、
//      落成两个真正的 <p>、blur 之后没被吃掉 → ProseMirror 内部状态真的更新了）。
//   ④ **但上传路径只在「全新页」上成立**（同日实测）：传过图之后页面上的文件输入全部
//      变成隐藏节点（hidden=true、类名为空，accept 仍是 .jpg,.jpeg,.png,.webp），
//      往隐藏 input 上 setInputFiles 返回 true、input.files 0→1，可 10 秒后缩略图仍
//      1 张、页面计数仍 `1/18`、blob 图片仍 3 张——小红书完全不响应隐藏 input 上的 change。
//      由此定下两条（详见 fillImages / fillSlot 处的注释）：
//        · fillImages 比**增量**（count >= before + files），不比绝对数量，否则会把
//          「页面本来就有图」判成「这次传成功了」——假成功；
//        · 页面已经有图时给「关掉发布页重开」的准确诊断，不甩「平台可能改版了」。
//   ⑤ 新开 `?target=image` **不会恢复草稿**（标题/正文不在 DOM、blob 图 0 张，只有侧栏
//      「草稿箱(N)」挂着不自动装入），所以首次填入的主路径是好的，bug 只在「页面已经有图」时犯。
//   ⑥ 2026-11-18 补（ego lite 只读注入探测，`~/ego/xhs-upload-inject-20261118/`）：
//      注入 File 的**名字必须带扩展名**。同一个注入机制（DataTransfer → 直接赋值
//      `input.files` → 派发 change，Vue 3 页面**不需要**原生 setter、也不需要 drop 路径），
//      名字 `pubkit-image-1` → 无任何反应 + 一条 toast「检测到原图为gif格式…」；
//      改名 `card-1.png` → 1–2s 内 `1/18` + 标题框 + ProseMirror 全出。
//      所以扩展名兜底做在 platform-shell.js 的 ensureImageExt（一处修好，xhs / x
//      两侧 + dataUrl / fetchDirect 两条兜底路全覆盖）。
//      同轮还实测：缩略图 **1–3 秒**才渲染，`fillImages` 原来固定睡 320ms 就数一次，
//      恒判「图片没有进去」（假阴性）——已改成有界轮询（shell.awaitCount）。
//      另：上传成功后 `input.upload-input` 会从 DOM 里被移除，所以每次上传前重新查。
//   ⑦ 2026-11-18 同轮还抓到第三个（只在真机出现）：SW 开页后约 2 秒内容脚本就跑完了
//      fill，而上传区是客户端渲染、那一刻还没出现 → 报「找不到图片文件输入框」，
//      同一个 URL 过几秒点「重新填入」一切正常（回执 20261118-123132-0702）。
//      所以 fillSlot 找文件输入那道门改成有界轮询（shell.awaitLayered，与 X 的
//      composer 竞争同一份实现），只拿 FILE_LAYERS 前两层当门——第 3 层在视频 tab
//      上命中的是视频输入，拿它当门会让「点上传图文 tab」兜底永远不跑。
// ──────────────────────────────────────────────────────

(function () {
  'use strict';

  var shell = (typeof globalThis !== 'undefined' && globalThis.__PubKitPlatform)
    ? globalThis.__PubKitPlatform
    : (typeof require === 'function' ? require('./platform-shell.js') : null);
  if (!shell) {
    console.warn('[pubkit-xhs] platform-shell.js 未加载，内容脚本不启动');
    return;
  }

  // 平台契约（上限、图片数、话题形态）**只查 platform-adapters.js**，不写第二份。
  // 浏览器里它是同一条 content_scripts 的前置脚本（顶层函数进同一个隔离世界）；
  // node 单测里走 require。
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

  var PLATFORM = 'xhs';
  var HOST = 'creator.xiaohongshu.com';
  var LOGIN_TEXT = /(扫码登录|登录后|请先登录|立即登录|手机号登录)/;

  // ── 选择器分层 ──────────────────────────────────────────
  //
  // 每层 {name, why, sel|find, match}。name/why 会进面板的详情行与调试 API，
  // 平台改版后这就是「为什么没填上」的唯一线索。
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
          if (shell.isVisible(inputs[i])) return inputs[i];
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
          if (!shell.isVisible(el)) return false;
          if (isTitleish(el)) return false;
          return true;
        });
        return shell.pickLargest(cands);
      }
    },
    {
      name: '类名·富文本编辑器',
      why: 'quill / draft / editor 类名',
      find: function (scope) {
        var cands = Array.prototype.slice.call(
          scope.querySelectorAll('.ql-editor, .contentEditable, .draft-editor, [class*="editor-kit" i]')
        );
        cands = cands.filter(function (el) { return shell.isVisible(el) && !isTitleish(el); });
        return shell.pickLargest(cands);
      }
    },
    {
      name: '结构·发布表单里最大的可编辑区',
      why: '页面上最大的可见 contenteditable',
      find: function (scope) {
        var cands = Array.prototype.slice.call(scope.querySelectorAll('[contenteditable]'));
        cands = cands.filter(function (el) {
          if (el.getAttribute('contenteditable') !== 'true') return false;
          if (!shell.isVisible(el)) return false;
          if (isTitleish(el)) return false;
          return true;
        });
        return shell.pickLargest(cands);
      }
    }
  ];

  // 图文 tab 文件输入的 accept 选择器（FILE_LAYERS 第 1 层 + ensureImageTab 共用
  // 同一份，不复制第二份——两处各写一遍正是「改了这处忘了那处」的漂移源头）。
  //
  // 为什么必须认扩展名：**真机实测**（2026-11-15，`?target=image` 已登录）小红书的
  // accept 是 `.jpg,.jpeg,.png,.webp`——**不含 "image" 子串**，所以只写
  // `accept*="image"` 的这一层在真机上永远是死层（探针 S4 的 winner 只能落到
  // 第 2 层类名 `input.upload-input`；一旦平台把类名也洗掉，三层全空）。
  // 原来的 image / picture 保留作超集（别的平台、或平台哪天改回 MIME 写法时接住）。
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
          if (shell.isVisible(inputs[i])) return inputs[i];
        }
        return inputs.length ? inputs[0] : null;
      }
    }
  ];

  // 话题联想下拉：正文里打 # 之后出现的候选列表。
  //
  // **2026-11-22 按真机证据重写（B 子集）**：旧的第 3 层「正文区附近最近的可点击
  // 列表」在真机上空发布框就命中的是**右侧 @ 用户推荐列表**（3 个 li，文本形如
  // 「示例用户@demo_userFollow…」；工件
  // `~/ego/xhs-x-probe-20261115/x-suggest-17.txt` 的 baseline / afterBody /
  // afterHashNoSpace / afterSpace 四段全是它）。点它可能导航走、可能点到 Follow。
  //
  // 所以容器只认话题相关的类名；`suggest` 作为改版兜底，但**必须再过一道
  // @ 用户列表排除闸**（见 findSuggestion）。容器顺序就是优先级：先 topic-*，
  // 再通用 suggest。
  var TOPIC_CONTAINER_SELECTORS = [
    // 2026-12-06 真机（小红书发布页，ego 浏览器实测）：联想面板是 tippy 弹层，
    // 容器是 `#creator-editor-topic-container.items`，条目是 `.item > .name`
    // （话题名带 #）+ `.num`（「702.7亿浏览」）。上面那批 topic-*/suggest 类名
    // 在真机 DOM 里**一个都不在**——旧选择器全部落空，话题只留纯文本。
    // `[data-tippy-root] .items` 是同一形状的改版兜底（tippy 换 id 时仍能命中）。
    // 别放宽成 `[class*="topic"]`：页面常驻的 `recommend-topic-wrapper` 推荐话题
    // 会误命中，点它等于把平台的推荐词塞进用户正文。
    '#creator-editor-topic-container',
    '[data-tippy-root] .items',
    '[class*="topic-dropdown" i]',
    '[class*="topic-popover" i]',
    '[class*="topic-list" i]',
    '[class*="topic-item" i]',
    '[class*="topic-row" i]',
    '[class*="suggest" i]'
  ];

  // 「上传区还没渲染出来」的等待门只认前两层（accept 带图片扩展名 / 类名带 upload）。
  // 第 3 层「发布表单里唯一的文件输入」在视频 tab 上命中的是视频输入，拿它当门
  // 等于永远等得到、ensureImageTab 兜底永远不跑（真机形状见 verify23 ⑦组）。
  var IMAGE_FILE_LAYERS = FILE_LAYERS.slice(0, 2);

  // 「这个元素像不像标题框」——正文区选择器要排除它。
  function isTitleish(el) {
    if (!el) return false;
    try {
      if (el.closest('[class*="title" i]')) return true;
    } catch (e) { /* 忽略 */ }
    try {
      var ph = el.getAttribute('placeholder') || '';
      if (ph.indexOf('标题') >= 0) return true;
    } catch (e2) { /* 忽略 */ }
    return false;
  }

  function findBodyElement(scope) {
    var hit = shell.pickLayered(BODY_LAYERS, scope);
    return hit ? hit.el : null;
  }

  // ── 页面状态 ────────────────────────────────────────────
  //
  // editor —— 发布页（能填）
  // login  —— 登录遮罩（不能填，给登录提示）
  // unknown —— 认不出来（继续等，别乱填）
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

  function coversViewport(el, win) {
    try {
      var r = el.getBoundingClientRect();
      var w = win.innerWidth || 0, h = win.innerHeight || 0;
      if (!w || !h) return false;
      return (r.width * r.height) >= (w * h * 0.5);
    } catch (e) { return false; }
  }

  function detectLogin(win, scope) {
    var doc = scope || win.document;
    // URL 上的登录态：创作中心的登录页路径。
    try {
      var u = String(win.location && win.location.href || '');
      if (/\/login|\/sign_?in/i.test(u)) return { hit: { layer: '语义·URL 含 login', why: u }, cover: true };
    } catch (e) { /* 忽略 */ }
    var hit = shell.pickLayered(LOGIN_LAYERS, doc);
    if (!hit) {
      // 没有登录容器，但页面上有登录文案 → 也是没登录。
      var bodyText = '';
      try { bodyText = (doc.body && doc.body.textContent) || ''; } catch (e2) { bodyText = ''; }
      if (bodyText && bodyText.length < 4000 && LOGIN_TEXT.test(bodyText)) {
        return { hit: { layer: '语义·页面登录文案', why: '页面上出现「扫码登录/请先登录」' }, cover: false };
      }
      return null;
    }
    var editor = findBodyElement(doc);
    var cover = coversViewport(hit.el, win);
    // 编辑器在、正文区填得进去 → 以编辑器为准（登录容器可能只是隐藏模板）。
    if (editor && !cover) return null;
    return { hit: hit, cover: cover };
  }

  function detectPage(win, scope) {
    var doc = scope || win.document;
    var body = findBodyElement(doc);
    var login = detectLogin(win, doc);
    if (!body && login) return { state: 'login', login: login, body: null };
    if (body) return { state: 'editor', login: null, body: body };
    return { state: 'unknown', login: login, body: null };
  }

  // ── 话题 ────────────────────────────────────────────────
  //
  // 小红书创作中心**没有独立的「添加话题」输入框**（真机调研结论，见设计文档
  // §4 问题 5）：话题要在正文里打 #token，再从联想下拉里选。
  //
  // 话题的处理是：正文末尾追加 `#token`（**不带尾空格**），等联想面板出现，
  // 只在面板里找到**文字对得上**的条目时才点，然后回读**真实 chip**。
  //
  // 为什么必须按真实 chip 判（2026-11-22 复核，B 子集）：
  //   · 小红书编辑器是 tiptap/ProseMirror，话题是**原子节点**：
  //       <a class="tiptap-topic" data-topic='{"id":"…","name":"日常",…}'>
  //         #日常<span class="content-hide">[话题]#</span></a>
  //   · 纯文本 `#日常` 只是普通文字，**不是话题**；
  //   · @ 提及是另一种节点（`a.tiptap-at[data-user]`），**绝不算话题**；
  //   · 旧 `hasTopic` 只要正文含 `#tag` 就返回 true——下拉没点也报「已落」，
  //     这就是 2026-11-22 复核抓到的假成功。
  var TOPIC_CHIP_SEL = 'a.tiptap-topic[data-topic], a[data-topic]';

  // 话题上限：bundle 证据「正文最多添加10个话题」（部分类型是 3 个）。这里按
  // 普通笔记的 10 个处理；超出的不追加、进 missing 并写进 notes。
  var TOPIC_LIMIT = 10;
  // 追加 #tag 之后等联想面板出现。旧值 220ms 太短（真机面板可能更慢），
  // 2026-11-22 放宽到 400ms；点中之后等 200ms 让平台把纯文本换成 chip。
  // 两个值只在这里定义，applyTopics 不再写死第二份。
  var TOPIC_SUGGEST_WAIT_MS = 400;
  var TOPIC_CLICK_WAIT_MS = 200;
  // 平台侧话题名限制：不允许 # / @ / 空白，最多 30 字节。轻量预检，不满足就
  // 不往正文里写（写了也落不成话题）。
  var TOPIC_NAME_RE = /^[^#@\s]{1,30}$/;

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

  function classNameOf(el) {
    try { return String(el && el.className || ''); } catch (e) { return ''; }
  }

  function topicNameBytes(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else n += 3;
    }
    return n;
  }

  // 正文里的真实话题 chip：只认 tiptap 的原子节点，解析 data-topic JSON。
  // 返回 [{name, id, link, el, data}]；data-topic 读不出来/不是 JSON 时 name 为空，
  // 但节点仍会列出来（诊断用），hasTopic 不会把它算成命中。
  function topicChips(bodyEl) {
    var out = [];
    if (!bodyEl) return out;
    var nodes = [];
    try {
      nodes = bodyEl.querySelectorAll(TOPIC_CHIP_SEL);
    } catch (e) { return out; }
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var raw = null;
      try { raw = el.getAttribute('data-topic'); } catch (e1) { raw = null; }
      var data = null;
      if (raw) {
        try { data = JSON.parse(raw); } catch (e2) { data = null; }
      }
      var name = '';
      if (data && typeof data.name === 'string') name = shell.trim(data.name);
      out.push({
        name: name,
        id: data && data.id != null ? String(data.id) : null,
        link: data && data.link != null ? String(data.link) : null,
        el: el,
        data: data
      });
    }
    return out;
  }

  // 这个话题是不是已经**真的**落在正文里了？
  // 只认真实 chip（`a.tiptap-topic[data-topic]` 的 data-topic.name 与 tag 精确
  // 匹配）；纯文本 `#tag` **不算**。大小写按平台原样，不做 lower-case。
  // bodyText 参数保留只为调用点兼容（旧实现拿它做纯文本匹配，已删除）。
  function hasTopic(bodyEl, bodyText, tag) {
    var want = shell.trim(tag);
    if (!want) return false;
    var chips = topicChips(bodyEl);
    for (var i = 0; i < chips.length; i++) {
      if (chips[i].name === want) return true;
    }
    return false;
  }

  // 条目文本归一化：去掉前导 #、空白，以及尾部「n人浏览 / n 参与 / Follow」
  // 这类元数据。例：「#日常 1.2万人浏览」→「日常」。
  function normalizeSuggestionName(raw) {
    var s = shell.trim(raw);
    s = s.replace(/^[#＃\s]+/, '');
    s = s.replace(
      /\s*(?:\d[\d.,]*\s*(?:万|亿|w|W)?\s*(?:人浏览|次浏览|人参与|人观看|人收藏|参与|浏览|观看|阅读|讨论|笔记))\s*$/,
      '');
    s = s.replace(/\s*(?:Follow(?:ing)?|关注|粉丝)\s*$/i, '');
    return shell.trim(s);
  }

  // 归一化后的名字能不能对上 tag：先要求**等于**；「以 tag 开头」只在 tag 后面
  // 紧跟空白/分隔符时接受——避免「日常穿搭」误配「日常」。
  function suggestionMatches(name, tag) {
    if (!name) return false;
    if (name === tag) return true;
    if (name.length <= tag.length) return false;
    if (name.slice(0, tag.length) !== tag) return false;
    return /^[\s·・|｜/、,，:：-]/.test(name.slice(tag.length));
  }

  // 条目上能读到的 data（data-topic JSON 优先；读不到就收集 data-*；都没有 null）。
  function suggestionData(item) {
    if (!item) return null;
    var raw = null;
    try { raw = item.getAttribute('data-topic'); } catch (e) { raw = null; }
    if (!raw) {
      try {
        var n = item.querySelector('[data-topic]');
        if (n) raw = n.getAttribute('data-topic');
      } catch (e2) { raw = null; }
    }
    if (raw) {
      try { return JSON.parse(raw); } catch (e3) { return null; }
    }
    var ds = null;
    try { ds = item.dataset || null; } catch (e4) { ds = null; }
    if (!ds) return null;
    var keys = [];
    try { keys = Object.keys(ds); } catch (e5) { keys = []; }
    if (!keys.length) return null;
    var out = {};
    for (var i = 0; i < keys.length; i++) out[keys[i]] = ds[keys[i]];
    return out;
  }

  // 一个容器里的「条目」候选。只认 li / role=option / topic-* / suggest-* 这类
  // 可点击条目，避免把 `span.item-text` 之类的装饰节点当成条目。
  function topicEntriesOf(container) {
    var out = [];
    function isEntry(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.tagName === 'LI') return true;
      try { if (el.getAttribute('role') === 'option') return true; } catch (e0) { /* 忽略 */ }
      var c = classNameOf(el);
      if (/topic-(?:item|row|option)/i.test(c)) return true;
      if (/suggest-(?:item|row|option)/i.test(c)) return true;
      return /(?:^|\s)(?:item|option|row)(?:\s|$)/i.test(c);
    }
    if (isEntry(container)) out.push(container);
    var nodes = [];
    try {
      nodes = container.querySelectorAll(
        'li, [role="option"], [class*="item" i], [class*="option" i], [class*="row" i]');
    } catch (e) { nodes = []; }
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (out.indexOf(el) >= 0) continue;
      if (!isEntry(el)) continue;
      out.push(el);
    }
    return out;
  }

  // 这个条目（或它到容器之间的祖先）像不像 @ 用户列表？
  //   · class 含 mention / user；
  //   · 带 data-user（`a.tiptap-at[data-user]` / 用户条目）；
  //   · 条目文本含 @ 且带 Follow / 关注。
  function looksLikeUserEntry(item, container) {
    if (!item) return true;
    if (/mention|user/i.test(classNameOf(item))) return true;
    try {
      if (item.hasAttribute && item.hasAttribute('data-user')) return true;
      if (item.querySelector && item.querySelector('[data-user]')) return true;
    } catch (e) { /* 忽略 */ }
    var node = item;
    while (node && node !== container && node.nodeType === 1) {
      if (/mention|user/i.test(classNameOf(node))) return true;
      try {
        if (node.hasAttribute && node.hasAttribute('data-user')) return true;
      } catch (e2) { /* 忽略 */ }
      node = node.parentElement;
    }
    if (container && /mention|user/i.test(classNameOf(container))) return true;
    var text = '';
    try { text = item.textContent || ''; } catch (e3) { text = ''; }
    if (text.indexOf('@') >= 0 && /follow|关注/i.test(text)) return true;
    return false;
  }

  // 在联想面板里找一个**文字对得上 tag** 的条目；找不到就返回 null。
  // **绝不点第一个**：没有匹配项、面板没开、只有 @ 用户列表，都返回 null。
  // 返回 {item, name, data}；调用方用 .item 点击。
  function findSuggestion(scope, tag) {
    var want = shell.trim(tag);
    if (!scope || !want) return null;
    var seen = [];
    for (var s = 0; s < TOPIC_CONTAINER_SELECTORS.length; s++) {
      var boxes = [];
      try {
        boxes = scope.querySelectorAll(TOPIC_CONTAINER_SELECTORS[s]);
      } catch (e) { boxes = []; }
      for (var b = 0; b < boxes.length; b++) {
        var box = boxes[b];
        if (!shell.isVisible(box)) continue;
        if (/mention|user/i.test(classNameOf(box))) continue;
        var entries = topicEntriesOf(box);
        for (var i = 0; i < entries.length; i++) {
          var item = entries[i];
          if (seen.indexOf(item) >= 0) continue;
          seen.push(item);
          if (!shell.isVisible(item)) continue;
          if (looksLikeUserEntry(item, box)) continue;
          var name = normalizeSuggestionName(item.textContent || '');
          if (!suggestionMatches(name, want)) continue;
          return { item: item, name: name, data: suggestionData(item) };
        }
      }
    }
    return null;
  }

  // 把正文里缺的话题补上，并逐个确认**真的落成了 chip**。
  //
  // 关键约定（2026-11-22 复核）：
  //   · 追加 `#tag` **不带尾空格**：话题 suggestion 配置是 allowSpaces:false，
  //     尾空格会在等待之前就把面板关掉（旧代码 `'#' + tag + ' '` 的假成功来源）；
  //   · 只在 findSuggestion 找到匹配项时点，点完等 200ms；
  //   · 回读只认真实 chip；点空/面板没开/只有不匹配项都进 missing，不算成功；
  //   · 失败时正文里留下的纯文本 `#tag` **不删**（删除范围难控，可能动到用户
  //     正文），保留并在 notes 里说明；
  //   · 超过 10 个话题只处理前 10 个，其余进 missing 并写进 notes。
  async function applyTopics(win, bodyEl, bodyText, tags) {
    var res = { applied: [], missing: [], picked: 0, notes: [] };
    var list = shell.arr(tags);
    var effective = list;
    if (list.length > TOPIC_LIMIT) {
      effective = list.slice(0, TOPIC_LIMIT);
      for (var x = TOPIC_LIMIT; x < list.length; x++) res.missing.push(list[x]);
      res.notes.push('话题超过小红书上限（' + TOPIC_LIMIT + ' 个），多出的 '
        + (list.length - TOPIC_LIMIT) + ' 个没有填入');
    }
    for (var i = 0; i < effective.length; i++) {
      var tag = shell.trim(effective[i]);
      if (!tag) continue;
      // 已经是真实 chip → 不重复追加。
      if (hasTopic(bodyEl, null, tag)) { res.applied.push(tag); continue; }
      // 平台侧命名限制的轻量预检：不满足就不追加（写了也落不成话题）。
      if (!TOPIC_NAME_RE.test(tag) || topicNameBytes(tag) > 30) {
        res.missing.push(tag);
        res.notes.push('话题「' + tag + '」不符合平台命名限制（不允许 # @ 空白，最多 30 字节），没有追加');
        continue;
      }
      // 不带尾空格：allowSpaces:false，尾空格会提前关面板。
      shell.appendEditableText(win, bodyEl, '#' + tag);
      await shell.sleep(TOPIC_SUGGEST_WAIT_MS);
      var hit = findSuggestion(win.document, tag);
      if (hit) {
        // 唯一的点击入口：发布控件会被 safeClick 拒掉。
        if (shell.safeClick(win, hit.item)) {
          res.picked++;
          await shell.sleep(TOPIC_CLICK_WAIT_MS);
        }
      }
      // 回读**真实 chip**：纯文本 #tag 不算。
      if (hasTopic(bodyEl, null, tag)) {
        res.applied.push(tag);
      } else {
        res.missing.push(tag);
        res.notes.push('话题「' + tag + '」未落成话题，正文里留了纯文本 #' + tag);
      }
    }
    return res;
  }

  // ── 图片 ────────────────────────────────────────────────
  //
  // 本地路径走 file:// 直取（**同微信机制**：service worker 的 fetchImage 通道
  // 拿回 dataURL → File）；远程 URL 直接 fetch。
  // 落值：DataTransfer → input.files → 派发 change → 回读缩略图数量。
  function countThumbnails(win, fileInput) {
    var doc = win.document;
    var layers = [
      {
        name: '语义·文件输入所在容器',
        why: '上传区里已经出现的缩略图',
        count: function () {
          if (!fileInput) return 0;
          var c = null;
          try {
            c = fileInput.closest('form, [class*="upload" i], [class*="preview" i], [class*="media" i], [class*="image" i]');
          } catch (e) { c = null; }
          return c ? c.querySelectorAll('img').length : 0;
        }
      },
      {
        name: '类名·预览/缩略图容器',
        why: '页面上带 preview / thumb / upload 类名的图片',
        count: function () {
          return doc.querySelectorAll('[class*="preview" i] img, [class*="thumb" i] img, [class*="upload" i] img').length;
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

  // 缩略图是**客户端渲染**的，比表单还慢：2026-11-18 真机实测，注入 File 之后
  // **1–3 秒**才长出缩略图、计数才从 0 变成 `1/18`。旧代码 `setInputFiles` 后只
  // 固定睡 320ms 就数一次，读到的是上传前的 0 张 → `out.ok` 恒 false → 面板
  // 「填入失败，可重试」，而图其实早就进发布页了（**假阴性**，比假成功更隐蔽：
  // 用户照着提示重试，只会再往发布页里塞一张）。
  //
  // 所以改成有界轮询：与 content-x.js 的 awaitThumbnails 共用
  // platform-shell.js 的 awaitCount（同一份实现，不复制第二份），120ms 一轮、
  // 上限 50 轮（约 5s，覆盖实测的 1–3s 再加余量）。等到就返回，超时把最后一次
  // 观测值 + **实际等了多久**交回去——等了多久是量出来的，不是猜的。
  var THUMB_POLLS = 50;
  var THUMB_POLL_MS = 120;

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
    if (!fileInput) { out.failed = list.map(function () { return '?'; }); return out; }
    var files = [];
    for (var i = 0; i < list.length; i++) {
      var f = await shell.imageEntryToFile(win, list[i], 'pubkit-image-' + (i + 1));
      if (f) files.push(f);
      else out.failed.push(describeEntry(list[i]));
    }
    if (!files.length) return out;
    // 上传前先取一次缩略图基线：判定必须比**增量**，不能比绝对数量。
    //
    // 真机实测（2026-11-15，发布页已有 1 张图的状态下）：用平台自己的机制
    // （setInputFiles：页面内 new DataTransfer → input.files = → 派发 change）
    // 往那个隐藏的 `input.upload-input` 塞一张 70KB PNG——setInputFiles 返回 true、
    // input.files 0→1，可 10 秒后缩略图仍 1 张、页面计数仍 `1/18`、blob 图片仍 3 张：
    // **小红书完全不响应隐藏 input 上的 change**。
    // 所以在这种页面上 `thumbs.count >= files.length`（绝对数量）会把「页面本来就有图」
    // 判成「这次传成功了」——假成功。比 `count >= before + files.length` 才不会。
    //
    // **并且每次上传前都重新查一遍文件输入**（2026-11-18 真机实测）：上传成功后
    // 平台会把 `input.upload-input` 从 DOM 里移除、再建一个新的，所以调用方给的
    // 元素不能缓存——缓存的节点下一次 setInputFiles 会落在一个已经脱离页面的
    // input 上，页面什么反应都没有（连 change 都没有监听者）。
    var liveHit = shell.pickLayered(FILE_LAYERS, win.document);
    if (liveHit && liveHit.el) fileInput = liveHit.el;
    var before = countThumbnails(win, fileInput).count;
    shell.setInputFiles(win, fileInput, files);
    var thumbs = await shell.awaitCount(
      function () { return countThumbnails(win, fileInput); },
      before + files.length,
      { polls: THUMB_POLLS, every: THUMB_POLL_MS }
    );
    out.count = thumbs.count;
    out.before = before;      // 新增字段：面板/详情里要能看出 N → M 的增量
    out.layer = thumbs.layer;
    out.why = thumbs.why;
    out.files = files.length;
    out.waited = thumbs.waited;   // 实际等了多久（轮询量出来的，不是固定睡眠猜的）
    out.ok = thumbs.count >= before + files.length;
    return out;
  }

  // 平台刚弹出的提示 toast（格式被拒、张数超限这一类）。
  //
  // 为什么要把这个读进来：小红书拒绝一张图的方式是**弹一条 toast 然后什么都不做**
  // （2026-11-18 实测：「检测到原图为gif格式，不支持gif及其转化的图片」，约 1.4s
  // 弹出、3.5s 消失）。不读它，面板上「格式被拒」和「平台改版」长得一模一样，
  // 用户只能靠猜。读不到也不算失败——toast 可能已经消失、也可能平台换了容器，
  // 所以返回空数组时调用方照实写「没读到 toast」。
  function readToasts(doc) {
    var out = [];
    var seen = {};
    try {
      var els = doc.querySelectorAll(
        '[class*="toast" i], [class*="message" i], [class*="notice" i], [class*="modal" i]');
      for (var i = 0; i < els.length && out.length < 3; i++) {
        var el = els[i];
        if (!shell.isVisible(el)) continue;
        var t = shell.trim(el.textContent || '');
        // 只收短文本：长文案多半是整个浮层容器（把整页文字都带进来只会更吵）。
        if (!t || t.length > 120) continue;
        if (seen[t]) continue;
        seen[t] = 1;
        out.push(t);
      }
    } catch (e) { /* 忽略：读不到 toast 不是失败理由 */ }
    return out;
  }

  function describeEntry(entry) {
    if (!entry) return '(空)';
    if (typeof entry === 'string') return entry;
    return entry.path || entry.url || entry.dataUrl || '(未知来源)';
  }

  // ── 页面 tab 兜底 ────────────────────────────────────────
  //
  // URL 的 ?target=image 是**主路径**（真机实测：只有它落在「上传图文」tab）。
  // 但平台随时可能改回去——一旦落到「上传视频」tab，那一页没有正文区、文件输入
  // accept 是视频，五组标题/正文选择器全部落空。所以加一道兜底：页面上没有正文区、
  // 也没有 accept=image 的文件输入，但顶部 tab 条里有「上传图文」时，点它一次
  // （走 safeClick，发布控件一律拒点）再让调用方重找。返回是否真的点了。
  //
  // **绝不乱点**：只认 .creator-tab 里文本**恰为**「上传图文」的那一个——
  // 「上传视频 / 写长文 / 发播客」文本对不上，点不到；再过一道 safeClick 闸。
  async function ensureImageTab(win, doc) {
    if (shell.pickLayered(BODY_LAYERS, doc)) return false;      // 正文区在 → 不用动
    // 与 FILE_LAYERS 第 1 层同一个选择器（认扩展名的那份）。真机实测：全新图文 tab 上
    // `input.upload-input`（accept `.jpg,.jpeg,.png,.webp`）isVisible=true，所以这里
    // 能认出来并提前返回 false——**不会**去点一下已经是激活态的「上传图文」tab
    // （旧选择器只认 accept*="image"，在真机上匹配不到，白点一次 + 450ms + 一次重渲染风险）。
    var imgSel = FILE_LAYERS[0] && FILE_LAYERS[0].sel;
    var imgInput = imgSel ? doc.querySelector(imgSel) : null;
    if (imgInput && shell.isVisible(imgInput)) return false;    // 图文 tab（只是还没上传）→ 不用动
    var tabs = doc.querySelectorAll('.creator-tab');
    for (var i = 0; i < tabs.length; i++) {
      if (shell.isVisible(tabs[i]) && shell.trim(tabs[i].textContent) === '上传图文') {
        if (!shell.safeClick(win, tabs[i])) return false;
        await shell.sleep(450);   // tab 切换是异步的，给页面换成图文 tab 的时间
        return true;
      }
    }
    return false;
  }

  // 有界地等标题/正文渲染出来（上传后平台要异步建表单）。轮询到正文区出现或超时，
  // **不无限阻塞**。标题框与正文区在同一批渲染，等到正文区即视为表单就绪。
  async function waitForForm(doc, timeoutMs) {
    var limit = Date.now() + timeoutMs;
    while (Date.now() < limit) {
      if (shell.pickLayered(BODY_LAYERS, doc)) return true;
      await shell.sleep(120);
    }
    return shell.pickLayered(BODY_LAYERS, doc) != null;
  }

  // ── 填入主流程 ──────────────────────────────────────────
  //
  // 返回 {ok, overLimit, detail, path, missing, notes}。
  // 关键约定：
  //   · **超限不静默截断**（正文）；标题按平台上限截断，但**必须写进 notes**
  //     （用户看得见，才不算静默）。
  //   · 每一步都回读校验；校验不过就是失败，不报「已填好」。
  //   · **顺序由真机渐进披露决定**（2026-11-15 实测）：「上传图文」tab 在没有任何
  //     图片时，标题框/正文区**不在 DOM 里**，只有上传区。所以必须先传图、等表单
  //     渲染出来，再找标题/正文——一上来 trio 全找、缺一个就判失败，会在上传之前
  //     就误报 missing（这正是上一个版本 100% 填不进的根因）。
  async function fillSlot(slot, ctx) {
    var win = ctx.win;
    var doc = ctx.doc;
    var panel = ctx.panel;
    var spec = ctx.spec;
    var plan = (slot && slot.plan) || {};
    var notes = [];

    var body = shell.text(slot && slot.html);
    var titleRaw = shell.text(slot && slot.title);
    var titleLimit = spec.titleLimit;
    var title = titleRaw;
    if (titleLimit != null && titleLimit > 0 && title.length > titleLimit) {
      title = title.slice(0, titleLimit);
      notes.push('标题超出小红书上限（' + titleLimit + ' 字），已截断为前 ' + titleLimit + ' 字');
    }

    var tags = dedupeTags(plan.tags);
    var imageEntries = shell.arr(plan.images);
    if (!imageEntries.length && plan.cover) imageEntries = [plan.cover];

    // ── 1. 先找文件输入（标题/正文要等图片上传后才在 DOM 里，此刻找必空）──
    //
    // 这道门**自己等**（有界轮询，2026-11-18 真机实测补）：SW 开页后约 2 秒内容脚本
    // 就跑完了 fill，而发布页的上传区是客户端渲染、那一刻还没出现——旧代码只跑一次
    // pickLayered，于是报「页面上找不到：图片文件输入框（选择器分层全部落空，平台可能
    // 改版了）」，而同一个 URL 过几秒点「重新填入」一切正常（回执
    // 20261118-123132-0702）。等的是「上传区真的渲染出来」，不是猜一个固定延迟。
    //
    // 为什么只拿前两层当门（FILE_LAYERS.slice(0,2)）：第 3 层是「发布表单里唯一的
    // 文件输入」，**视频 tab 上它命中的是视频输入**——拿整套 FILE_LAYERS 当门就等于
    // 永远等得到，ensureImageTab 那道兜底再也不会跑（真机形状见 verify23 ⑦组）。
    var fileHit = await shell.awaitLayered(IMAGE_FILE_LAYERS, doc, { polls: 15, every: 200 });
    if (!fileHit) {
      // 等不到 → URL 参数万一失效落到「上传视频」tab：点一下「上传图文」再等一轮
      //（视频输入 → 图片输入，层名也会从结构兜底变成语义层）。
      var clickedTab = await ensureImageTab(win, doc);
      if (clickedTab) fileHit = await shell.awaitLayered(FILE_LAYERS, doc, { polls: 15, every: 200 });
    }
    // 两层都没等到时再退回整套（结构层）：「页面已经有图 → 文件输入全是隐藏节点」
    // 那条诊断要靠它落空，见下面的分支。
    if (!fileHit) fileHit = shell.pickLayered(FILE_LAYERS, doc);

    // ── 2. 先传图，再等表单渲染 ──
    var imgRes = { ok: true, count: 0, before: 0, files: 0, failed: [], layer: '', why: '', skipped: 0 };
    if (imageEntries.length) {
      if (!fileHit) {
        // 找不到文件输入要分两种情况说（真机实测 2026-11-15，两者 DOM 形状不同）：
        //   ① 页面上**已经有图**：渐进披露早就走过，标题/正文都在 DOM 里，但文件输入
        //      全部变成了隐藏节点（hidden=true、类名为空、accept 仍是 .jpg,.jpeg,.png,.webp），
        //      pickLayered 被 visibleOnly 滤空 → 上传路径失效；
        //   ② 页面上**一张图都没有**：才是「页面不对 / 平台可能改版」。
        // 缩略图计数不依赖 fileHit（此刻它是 null，第 1 层没有锚点），拿页面上第一个
        // file input 当锚点跑同一套三层判据（真机：已有图的页面数到 1，全新页面数到 0）。
        var anchor = null;
        try { anchor = doc.querySelector('input[type="file"]'); } catch (e0) { anchor = null; }
        var existing = countThumbnails(win, anchor);
        if (existing.count > 0) {
          return {
            ok: false, overLimit: false,
            missing: ['可用的图片文件输入框'], notes: notes,
            detail: '发布页已经有 ' + existing.count + ' 张图，插件不再往上传。'
              + '真机实测（2026-11-15）：小红书传过图之后，页面上的文件输入全部变成隐藏节点，'
              + '往隐藏 input 里塞文件只会让 input.files 变化，缩略图和「N/18」计数都不动——'
              + '这条上传路径在已经传过图的页面上不生效（不是平台改版）。'
              + '请关掉这个发布页，重新打开一次再填入。',
            path: ''
          };
        }
        return {
          ok: false, overLimit: false,
          missing: ['图片文件输入框'], notes: notes,
          detail: '页面上找不到：图片文件输入框（选择器分层全部落空，平台可能改版了）',
          path: ''
        };
      }
      imgRes = await fillImages(win, fileHit.el, imageEntries, spec.imageLimit);
      if (imgRes.skipped) {
        notes.push('图片超过小红书上限（' + spec.imageLimit + ' 张），多出的 ' + imgRes.skipped + ' 张没有填入');
      }
      if (imgRes.failed.length) {
        notes.push('图片没进去 ' + imgRes.failed.length + ' 张：' + imgRes.failed.join('、'));
      }
      // 实际等了多久是**量出来的**（轮询到缩略图达标为止），不是固定睡眠猜的。
      // 写进 notes 是为了让「平台今天是不是变慢了」有据可查——1–3s 是 2026-11-18
      // 真机实测的正常区间，接近 5s 上限就说明平台在变慢。
      if (imgRes.files) {
        notes.push('缩略图轮询实际等待 ' + imgRes.waited + ' ms（上限 '
          + (THUMB_POLLS * THUMB_POLL_MS) + ' ms）');
      }
      // 增量不达标 = 这次传的图一张都没落到页面上。写进 notes（面板详情里看得见），
      // 否则用户只看到「图片 1/1 张」会以为传成功了——那就是假成功。
      // 已知成因两种（2026-11-18 起）：
      //   ① **文件扩展名**：平台只认 accept 白名单里的扩展名（.jpg/.jpeg/.png/.webp），
      //      注入的 File 名字没带扩展名 → 被判成 gif 拒收，只弹一条 toast；
      //   ② **页面本来就有图**：渐进披露走过之后文件输入全是隐藏节点（2026-11-15 实测）。
      // 所以把平台上刚弹出的 toast 原文一起读进来——「格式被拒」和「平台改版」
      // 在面板上必须是两回事，不能让用户靠猜。
      if (imgRes.files && imgRes.count < (imgRes.before || 0) + imgRes.files) {
        var toasts = readToasts(doc);
        notes.push('图片没有进去：上传前页面上有 ' + (imgRes.before || 0) + ' 张图，上传后是 '
          + imgRes.count + ' 张（轮询 ' + imgRes.waited + ' ms 仍没多出来，这次要传 '
          + imgRes.files + ' 张）。'
          + (toasts.length ? ('平台提示：' + toasts.join(' ｜ ')) : '页面上没读到提示 toast。')
          + '已知成因两种：① 平台按文件名扩展名校验格式——注入的 File 名字不带扩展名会被'
          + '判成 gif 拒收，只弹一条 toast，缩略图/标题框/正文编辑器全不出现；'
          + '② 发布页已经传过图，文件输入全部变成隐藏节点，往隐藏 input 里塞文件不会生成缩略图。');
      }
      // 有文件落上（imgRes.files>0）才值得等满超时等表单；一张都没进去就给个短宽限，
      // 够页面弹错误提示，然后照实报缺正文区——不傻等、也不静默报成功。
      await waitForForm(doc, imgRes.files > 0 ? 6000 : 800);
    }

    // ── 3. 等完之后再找标题/正文（此时它们才在 DOM 里）──
    var titleHit = shell.pickLayered(TITLE_LAYERS, doc);
    var bodyHit = shell.pickLayered(BODY_LAYERS, doc);
    var picks = {
      title: titleHit ? { layer: titleHit.layer, why: titleHit.why } : null,
      body: bodyHit ? { layer: bodyHit.layer, why: bodyHit.why } : null,
      file: fileHit ? { layer: fileHit.layer, why: fileHit.why } : null
    };
    if (ctx.debug) ctx.debug.picks = picks;
    if (panel && panel.root) {
      if (titleHit) panel.root.setAttribute('data-pubkit-title-layer', titleHit.layer);
      if (bodyHit) panel.root.setAttribute('data-pubkit-body-layer', bodyHit.layer);
      if (fileHit) panel.root.setAttribute('data-pubkit-file-layer', fileHit.layer);
    }

    // 「完全错的页面」（视频 tab / 平台改版）在这里现形：传完图（或无图可传）后
    // 依旧没有正文区。这条 missing 契约保持不变——它是「页面不对」的硬信号。
    var missing = [];
    if (!bodyHit) missing.push('正文区');
    if (titleRaw && !titleHit) missing.push('标题输入框');
    if (missing.length) {
      return {
        ok: false,
        overLimit: false,
        missing: missing,
        notes: notes,
        detail: '页面上找不到：' + missing.join('、') + '（选择器分层全部落空，平台可能改版了）',
        path: ''
      };
    }

    // ── 4. 标题 ──
    var titleReadback = '';
    if (titleHit && title) {
      if (titleHit.el.getAttribute('contenteditable') === 'true') {
        shell.setEditableText(win, titleHit.el, title);
      } else {
        shell.setInputValue(win, titleHit.el, title);
      }
      titleReadback = shell.readInputValue(titleHit.el);
      if (titleReadback.length !== title.length) {
        return {
          ok: false, overLimit: false, missing: picks, notes: notes,
          detail: '标题回读校验失败：期望 ' + title.length + ' 字，实际 ' + titleReadback.length + ' 字',
          path: ''
        };
      }
    }

    // ── 5. 正文 ──
    var bodyReadback = '';
    if (bodyHit) {
      shell.setEditableText(win, bodyHit.el, body);
      bodyReadback = shell.readEditableText(bodyHit.el);
      if (!shell.sameText(bodyReadback, body)) {
        return {
          ok: false, overLimit: false, missing: picks, notes: notes,
          detail: '正文回读校验失败：期望 ' + body.length + ' 字，实际 ' + bodyReadback.length + ' 字',
          path: ''
        };
      }
    }

    // ── 6. 话题（正文内 #token + 联想面板）──
    var topicRes = { applied: [], missing: [], picked: 0, notes: [] };
    if (bodyHit && tags.length) {
      topicRes = await applyTopics(win, bodyHit.el, bodyReadback, tags);
      // applyTopics 的 notes（超上限 / 命名预检 / 纯文本残留）逐条并进总 notes，
      // 不在这里复述第二份。
      for (var tn = 0; tn < (topicRes.notes || []).length; tn++) notes.push(topicRes.notes[tn]);
      if (topicRes.missing.length) {
        notes.push('以下话题没能落到页面上（联想面板没出现、没有匹配项或点不动）：'
          + topicRes.missing.join('、'));
      }
    }

    // ── 7. 回读校验汇总 ──
    var finalText = bodyHit ? shell.readEditableText(bodyHit.el) : '';
    var overLimit = spec.textLimit != null && finalText.length > spec.textLimit;
    var detail = [];
    if (titleHit && title) detail.push('标题 ' + titleReadback.length + ' 字');
    detail.push('正文 ' + finalText.length + ' 字');
    if (imageEntries.length) {
      // N → M：上传前几张、上传后几张、这次要传几张。只写「1/1」在「页面本来就有图」
      // 的页面上会被读成「传成功了」。
      detail.push('图片 ' + (imgRes.before || 0) + ' → ' + imgRes.count + ' / 应传 ' + imgRes.files + ' 张');
      if (imgRes.files) detail.push('缩略图等待 ' + imgRes.waited + ' ms');
    }
    if (tags.length) detail.push('话题 ' + topicRes.applied.length + '/' + tags.length + ' 个');
    if (imgRes.layer) detail.push('缩略图命中层：' + imgRes.layer);
    if (picks.body) detail.push('正文命中层：' + picks.body.layer);

    var ok = true;
    if (bodyHit && !shell.sameText(finalText, body) && !topicRes.applied.length) {
      // 正文读回来既不是原文、又没有话题改动 → 写入没生效
      ok = false;
    }
    // 图片成功判据用**增量**（与 fillImages 的 out.ok 同一口径）：拿绝对数量比的话，
    // 「页面本来就有 N 张图」会被算成本次上传成功（假成功，见 fillImages 里的真机证据）。
    if (imageEntries.length && imgRes.files
      && imgRes.count < (imgRes.before || 0) + imgRes.files) ok = false;

    return {
      ok: ok,
      overLimit: overLimit,
      missing: picks,
      notes: notes,
      detail: detail.join('｜'),
      path: 'xhs:' + (picks.body ? picks.body.layer : '?'),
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
  if (typeof globalThis !== 'undefined') globalThis.__pubkitXhs = debug;

  var panel = null;
  var currentSlot = null;
  var currentKey = null;
  var filling = false;

  function spec() {
    if (!adapters) {
      return { label: '小红书', titleLimit: 20, textLimit: 1000, imageLimit: 18, topicMode: 'inline' };
    }
    return adapters.getPlatform(PLATFORM);
  }

  function setLoginState() {
    debug.state = 'login';
    if (!panel) return;
    panel.setStatus('请先登录小红书创作服务平台，然后刷新本页', 'warn');
    panel.setDetail('检测到登录页/登录遮罩：未登录时平台不会渲染发布表单，填不进去也不会去登录。');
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
      panel.setDetail(detail + '\n正文已原样填入（未截断），但超过小红书上限 ' + res.limit + ' 字，请手动精简后再发布。');
      panel.setFillEnabled(true, '重新填入');
      panel.toast('正文超长：已填入，但请先精简', 'warn');
    } else if (res.ok) {
      panel.setStatus('已填好，待发布', 'ok');
      panel.setDetail(detail + '\n发布由你自己点「发布」——PubKit 不会代发。');
      panel.setFillEnabled(false, '已填好，待发布');
      panel.toast('已填好，待发布', 'ok');
    } else {
      panel.setStatus('填入失败，可重试', 'error');
      panel.setDetail(detail);
      panel.setFillEnabled(true, '重试填入');
      panel.toast('填入失败，可重试', 'error');
    }
    if (currentSlot) {
      shell.reportDraftResult(currentSlot, !!res.ok,
        (res.ok ? '已填入小红书发布页' : '填入失败：' + (res.detail || '')),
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
    } else {
      if (panel) {
        panel.setStatus('待填入', 'info');
        panel.setFillEnabled(true, '一键填入');
      }
    }
    return Promise.resolve({ ok: true });
  }

  function boot() {
    var win = typeof window !== 'undefined' ? window : null;
    var doc = typeof document !== 'undefined' ? document : null;
    if (!win || !doc) return;
    if (String(win.location && win.location.hostname || '').indexOf(HOST) < 0) return;

    panel = shell.createPanel({
      doc: doc, win: win, platform: PLATFORM, label: '小红书'
    });
    panel.setStatus('等待稿件…', 'info');
    panel.setFillEnabled(false);
    panel.setFillHandler(function () { runFill(); });

    var pipeline = shell.createSlotPipeline({
      platform: PLATFORM,
      isMine: function (slot) {
        if (!adapters) return true;
        var p = adapters.normalizePlatform(slot.platform);
        // 槽里没有 platform（旧的槽）按 wechat 处理，不归我们。
        return p === PLATFORM;
      },
      onSlot: onSlot
    });
    pipeline.start();
    debug.pipeline = pipeline;

    // 挂载守卫：只在发布页挂；登录页给登录提示；认不出来就一直等。
    var waited = 0;
    function tick() {
      try {
        var state = detectPage(win, doc);
        if (state.state === 'login') {
          setLoginState();
        } else if (state.state === 'editor') {
          debug.state = 'ready';
          // 只在「还没稿件」时刷新状态行：稿件一旦到达，状态行归填入流程管
          // （否则这里的轮询会把「正在填入… / 待填入」覆盖回「等待稿件…」）。
          if (panel && !currentSlot) {
            panel.setStatus('等待稿件…', 'info');
          }
          // 编辑器出现了：捡起启动期可能已经到达的槽（槽已经在管线里排队了，
          // 这里只是把状态切过来）。
          return;
        }
      } catch (e) {
        console.warn('[pubkit-xhs] 页面探测异常：', e && e.message);
      }
      waited += 250;
      if (waited >= 30000) {
        // 超时后降频（发布页可能是异步渲染的，晚点出现也认）。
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
    TITLE_LAYERS: TITLE_LAYERS,
    BODY_LAYERS: BODY_LAYERS,
    FILE_LAYERS: FILE_LAYERS,
    TOPIC_CONTAINER_SELECTORS: TOPIC_CONTAINER_SELECTORS,
    detectPage: detectPage,
    detectLogin: detectLogin,
    findBodyElement: findBodyElement,
    dedupeTags: dedupeTags,
    topicChips: topicChips,
    hasTopic: hasTopic,
    findSuggestion: findSuggestion,
    applyTopics: applyTopics,
    countThumbnails: countThumbnails,
    readToasts: readToasts,
    fillImages: fillImages,
    fillSlot: fillSlot,
    spec: spec,
    boot: boot
  };

  // 浏览器里也挂一份 api 到全局（同 content-x.js 的 __pubkitXApi、platform-shell.js
  // 的 __PubKitPlatform）：单测要能直接调 fillImages 这类内部函数做定点回归
  // （例：「上传成功后 input 被平台重建 → 重新查到一个新的」那条，走完整条
  // storage 管线是绕不到的——管线每次只传一次图）。
  if (typeof globalThis !== 'undefined') globalThis.__pubkitXhsApi = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    boot();
  }
})();
