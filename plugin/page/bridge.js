// 网页自动按钮入口：Skill 预览页 → 目标平台发布页（不需要 Agent / native messaging）。
//
// 这个 content script 匹配所有 http(s) / file 页面，但**只在 Skill 的预览产物页
// 上挂 UI**。判据是产物页的稳定骨架（skill/mp-wechat-layout/lib/render.js 的
// renderPage）：
//
//   <main class="pv-preview" id="pv-preview">
//     <div class="pv-zoom" id="pv-zoom">
//       <div class="pv-zoom-inner" id="pv-zoom-inner">
//         <!--pv-body--> …正文… <!--/pv-body-->
//
// 两个 id 必须同时存在才挂按钮：`#pv-preview`（预览区）与 `#pv-zoom-inner`
// （正文容器）。普通网页——包括 mp.weixin.qq.com 的编辑器页——都没有这对
// 组合，因此一个像素的 UI 都不会注入。
//
// 点击后只做一件事：把正文 HTML + 标题发给 service worker 的**既有**投递路由
// （`mpImport` / `importDraftFile`：开页与注入只有 SW 那一条实现）。这里**不**
// 自己开标签页、不碰 storage、不调 native messaging——避免出现第二条会漂移的路径。
//
// **三个平台**（weui 风格的选择器，初始选中产物页自己声明的那个——没有声明才
// 落到公众号）：renderPage 在 <head> 写 <meta name="pubkit-platform">，挂载时按
// 它预选，所以「忘了带 --platform 就投错地方」在网页入口上不会重演。预选不是
// 强切，用户随时能改，发布永远是用户自己点。
//   · 公众号 → `mpImport`，payload 带 `saveDraft:true`：正文填好后插件顺手点一下
//     编辑器底部的「保存为草稿」（只点保存类按钮，绝不碰「发表/群发」）。
//   · 小红书 / X → `importDraftFile`（v2 稿件）：走 SW 里那条**按平台路由**的
//     handleDraft（它知道小红书/X 的发布页 URL 与正文组装规则）。
//     **只填不发**：这两条链路不碰任何发布按钮，也不存草稿。
//
// 为什么不用 mpImport 走小红书/X：`mpImport` 对应 SW 的 handleImport，那条路
// **是公众号专属**（编辑器 URL 必须带 token，拿不到就不开页）。平台路由在
// handleDraft 里（routeForPlatform），所以非公众号走 importDraftFile。
//
// 正文边界标记与 skill/mp-wechat-layout/lib/push.js 的 PV_BODY_START /
// PV_BODY_END 逐字相同。content script 不能 require，所以只能抄字面量；
// tests/t_bridge_page.js 会拿这两个常量与 push.js 的导出逐字比对，防止两边
// 各改各的。
(function () {
  'use strict';

  // 同一帧里重复执行（例如扩展重载后旧脚本 + 新脚本）只挂一次。
  if (window.__pubkitPageBridgeLoaded) return;
  window.__pubkitPageBridgeLoaded = true;

  var HOST_ID = 'pubkit-page-bridge-host';
  var HOST_BOUND_ATTR = 'data-pubkit-bound';

  // 平台表（与 plugin/background/platform-adapters.js 的平台契约同语义）。
  //
  // 为什么这里抄一份而不是 require：content script 在浏览器的隔离世界里，
  // 没有模块系统，也拿不到 background 的文件；插件侧那份是 SW 里的
  // `importScripts` 脚本，两边的加载方式根本不同。**平台规则本身（标题/正文/
  // 图片上限、发布页 URL）的唯一事实源是 plugin/background/platform-adapters.js**，
  // 这里只抄「用户可见的标签 + 按钮文案 + 该走哪条 SW 路由」这三样。
  // 跨文件一致性由 tests/t_pubkit_skill.js 盯住（平台 id 集合与标签逐条对齐）。
  var PLATFORMS = [
    {
      id: 'wechat',
      label: '微信',
      action: '导入到公众号编辑器',
      sending: '正在打开公众号编辑器…',
      done: '已发送，编辑器会自动填入正文。',
      route: 'mpImport'
    },
    {
      id: 'xhs',
      label: '小红书',
      action: '导入到小红书发布页',
      sending: '正在打开小红书发布页…',
      done: '已发送，小红书发布页会自动填入正文。',
      route: 'importDraftFile'
    },
    {
      id: 'x',
      label: 'X',
      action: '导入到 X 发布页',
      sending: '正在打开 X 发布页…',
      done: '已发送，X 发布页会自动填入正文。',
      route: 'importDraftFile'
    }
  ];

  // 当前选中的平台（默认公众号）。
  //
  // **初始值来自产物页自己的声明**：渲染层（render.js 的 renderPage）在 <head> 写
  // <meta name="pubkit-platform">，挂载时按它预选（见 mount 的 readDeclaredPlatform）。
  // 产物页说自己是小红书稿，面板就预选小红书——「忘了带 --platform 就投错地方」
  // 不该在网页入口上重演。
  //
  // 预选**不是强切**：用户随时能点别的平台按钮，发布永远是用户自己点。
  var currentPlatform = 'wechat';

  // 渲染层的标题后缀映射（与 render.js 导出的 PLATFORM_TITLE_SUFFIX 同值，
  // t_bridge_page.js 有逐字比对）。
  var TITLE_SUFFIX = {
    wechat: ' · 公众号排版预览',
    xhs: ' · 小红书排版预览',
    x: ' · X 排版预览'
  };

  // 产物页声明的平台对应的标题后缀（document.title 回退时剥它）。
  // 与 currentPlatform 分开存：用户可以手动切平台，但 document.title 里挂着的
  // 永远是渲染层写的那一个后缀——按当前选中平台去剥，会把「 · 小红书排版预览」
  // 原样填进标题框。没有 meta 的旧产物页就是公众号那一个。
  var declaredTitleSuffix = TITLE_SUFFIX.wechat;

  // 与 push.js 的导出逐字一致（t_bridge_page.js 有比对断言）。
  var PV_BODY_START = '<!--pv-body-->';
  var PV_BODY_END = '<!--/pv-body-->';
  // 产物页声明目标平台的 meta 名（render.js 写在 <head>，push.js 的
  // readPlatformFromHtml 也读它）。content script 不能 require，只能抄字面量。
  var PV_PLATFORM_META = 'pubkit-platform';

  function platformById(id) {
    for (var i = 0; i < PLATFORMS.length; i++) {
      if (PLATFORMS[i].id === id) return PLATFORMS[i];
    }
    return null;
  }

  // 产物页声明的目标平台（<meta name="pubkit-platform" content="xhs">）。
  // 取不到 / 不合法 → null，调用方保持 wechat。
  //
  // **为什么这里降级、别处（push / publish）却「报错不降级」**：预览页上抛错等于
  // 整页不可用——按钮挂不上，用户连手动选平台的机会都没有。而这里降级的最坏结果
  // 只是预选错一项：徽章与标题后缀仍然是人在看，用户自己改选就完事了。承重的
  // 那道校验在 push.js 的 normalizePlatform 与 publish.js 的 resolvePlatform 里，
  // 那里报错才是「不投错稿」；本文件只负责「别把预览页搞死」。
  //
  // 两步不是重复劳动：CSS 属性选择器对**值**大小写敏感（name 不在 HTML 那批
  // 大小写不敏感属性里，jsdom 实测 `<meta name="PubKit-Platform">` 匹配不上
  // 小写的选择器），而 push.js 的 readPlatformFromHtml 是容忍 name/content
  // 大小写的。只走 querySelector 的话，手写成大写 name 的产物页会变成
  // 「push 认得、面板不认」——同一个产物页在两条入口上落到不同平台，
  // 正是本功能要消灭的那类分歧。
  function readDeclaredPlatform() {
    var meta = document.querySelector('meta[name="' + PV_PLATFORM_META + '"]');
    if (!meta) {
      var metas = document.getElementsByTagName('meta');
      for (var i = 0; i < metas.length; i++) {
        if (String(metas[i].getAttribute('name') || '').trim().toLowerCase() === PV_PLATFORM_META) {
          meta = metas[i];
          break;
        }
      }
    }
    if (!meta) return null;
    var id = String(meta.getAttribute('content') || '').trim().toLowerCase();
    return platformById(id) ? id : null;
  }

  function suffixOf(id) {
    return TITLE_SUFFIX[id] || TITLE_SUFFIX.wechat;
  }

  function currentSpec() {
    return platformById(currentPlatform) || PLATFORMS[0];
  }

  // ── 检测与提取 ──────────────────────────────────────────────

  // 只认「预览区 + 正文容器」同时存在。返回值带 inner，供正文提取复用。
  function findPreview() {
    var preview = document.getElementById('pv-preview');
    var inner = document.getElementById('pv-zoom-inner');
    if (!preview || !inner) return null;
    return { preview: preview, inner: inner };
  }

  // 标题：页头 h1 优先；没有就从 document.title 去掉**产物页声明的那个平台**的
  // 渲染层后缀（见 declaredTitleSuffix）。
  function readTitle() {
    var h1 = document.querySelector('.pv-header h1');
    var title = h1 ? String(h1.textContent || '').trim() : '';
    if (title) return title;

    var docTitle = String(document.title || '').trim();
    if (docTitle.length > declaredTitleSuffix.length
      && docTitle.slice(-declaredTitleSuffix.length) === declaredTitleSuffix) {
      docTitle = docTitle.slice(0, -declaredTitleSuffix.length).trim();
    }
    return docTitle;
  }

  // 正文：取 #pv-zoom-inner 的 innerHTML，剥掉两侧的正文边界标记。
  //
  // 先按字面量剥（渲染层写的永远是这两个精确字符串），再用宽松正则兜底
  // （`<!-- pv-body -->` 这类带空格的变体）。剥完 trim；空正文不发送。
  function readBody(inner) {
    var html = String(inner.innerHTML || '');
    html = html.split(PV_BODY_START).join('').split(PV_BODY_END).join('');
    html = html.replace(/<!--\s*pv-body\s*-->/gi, '')
      .replace(/<!--\s*\/pv-body\s*-->/gi, '');
    return html.trim();
  }

  // ── 相对图片地址 → 绝对地址 ────────────────────────────────
  //
  // 预览产物是**本地静态页**，图片一律写成相对路径
  // （`../../article-img/gen/card-1.png`）。这份 HTML 原样送进公众号编辑器后，
  // 相对路径是相对 **mp.weixin.qq.com** 解析的，一张图都加载不到。
  //
  // 真机实测（2026-11-18，ego lite 0.6.3.14，16 图预览页）：
  //   · 面板显示「图片 共 8 张，已处理 0 张」，8 行全是「待上传」；
  //   · 注入后正文里留下 16 个 src 还是相对路径的 <img>，mmbiz / data: 各 0 个；
  //   · 存完草稿微信自己把这一堆加载不出来的 <img> 全删了（16 → 0）。
  // 插件侧 classifyImages 把相对路径归进 local 桶、按设计**不自动上传**
  // （要用户手点「上传本地图片」挑文件），所以这条链从来不通。
  //
  // 在发出去之前按**预览页自己的 URL**解析成绝对地址，两种形态就都通了：
  //   · file:// 预览页 → file:///C:/…/card-1.png：SW 的 fetchImage 消息有
  //     file:///* host 权限，实测能直取本地 PNG（200 / image/png）；
  //   · http(s) 预览页 → https://…/card-1.png：插件按远程图下载后上传。
  //
  // 解析基准用 location.href 而不是手拼：浏览器自己就是拿这个 URL 把图渲染
  // 出来的，所以解析结果**必然**是那张图真实可取的地址。
  var DQ = String.fromCharCode(34);
  var SQ = String.fromCharCode(39);
  // 引号一律用 charCode 拼，正则里不写裸引号（仓库约定：抽取器会把引号当
  // 字符串定界，见 service-worker.js 的 srcValueOfTag 同款注释）。
  var IMG_SRC_RE = new RegExp('(^|\\s)(src\\s*=\\s*)(' + DQ + '([^' + DQ + ']*)' + DQ
    + '|' + SQ + '([^' + SQ + ']*)' + SQ + '|([^\\s>]+))', 'i');
  var BG_URL_RE = /(background-image\s*:\s*url\()([^)]*)(\))/gi;

  // 已经是绝对地址 / 内联数据 / 片段引用的值一律不碰（返回 null）。
  function toAbsoluteSrc(value, baseHref) {
    var v = String(value == null ? '' : value).trim();
    if (!v) return null;
    if (/^(data:|blob:|https?:|file:|\/\/|about:|#)/i.test(v)) return null;
    try {
      var u = new URL(v, baseHref);
      return (u && u.href) ? u.href : null;
    } catch (e) {
      return null;
    }
  }

  // 只改两处图片写法：<img src> 与 background-image:url()。正文里其它相对
  // 地址（<a href> 等）**不碰**——它们进了编辑器同样解析不到，但那不是本
  // 插件的职责范围，改多了只会扩大回归面。
  function absolutizeImageSrcs(html, baseHref) {
    var out = String(html || '').replace(/<img\b[^>]*>/gi, function (tag) {
      return tag.replace(IMG_SRC_RE, function (full, lead, head, q1, dq, sq, bare) {
        var raw = (dq != null) ? dq : ((sq != null) ? sq : bare);
        var abs = toAbsoluteSrc(raw, baseHref);
        if (!abs) return full;
        var quote = (dq != null) ? DQ : ((sq != null) ? SQ : '');
        return lead + head + quote + abs + quote;
      });
    });
    out = out.replace(BG_URL_RE, function (full, head, inside, close) {
      var v = String(inside == null ? '' : inside).replace(/^\s+/, '').replace(/\s+$/, '');
      var q0 = v.charAt(0);
      var quote = '';
      if (v.length >= 2 && (q0 === DQ || q0 === SQ) && v.charAt(v.length - 1) === q0) {
        quote = q0;
        v = v.slice(1, -1);
      }
      var abs = toAbsoluteSrc(v, baseHref);
      if (!abs) return full;
      // 引号风格沿用原来的（原来没引号就不补）：dataURL 的 base64 里没有
      // 空格/引号/括号，裸写在 url() 里合法，而微信的 validate 把「url() 里
      // 带引号」当错误（service-worker.js replaceImgSrc 同款结论）。
      return head + quote + abs + quote + close;
    });
    return out;
  }

  // ── UI（Shadow DOM 隔离，页面样式进不来、我们的样式也出不去） ──

  function buildHost() {
    var host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute(HOST_BOUND_ATTR, 'true');

    // 只读的开放 shadow root：页面脚本理论上能读到它，但页面本来就持有
    // 自己的 DOM；开放模式换来的是可测试性（E2E 能直接点按钮）。
    var root = host.attachShadow({ mode: 'open' });

    var style = document.createElement('style');
    style.textContent = [
      // all: initial 把页面继承下来的字体/颜色/行高全部清掉；宿主自身
      // 固定右下角、最高层。后续属性必须写在 all 之后才生效。
      ':host {',
      '  all: initial;',
      '  position: fixed;',
      '  right: 24px;',
      '  bottom: 24px;',
      '  z-index: 2147483647;',
      '  display: block;',
      '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;',
      '}',
      '.pk-wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }',
      // 平台选择器：三个小按钮一排，选中的那个填品牌绿。
      // order:-1 让它在**视觉上**排在主按钮上面（DOM 顺序仍以主按钮开头——
      // shadowRoot.querySelector('button') 取到的是主按钮，见 buildHost 的注释）。
      '.pk-picker {',
      '  order: -1;',
      '  display: flex;',
      '  gap: 6px;',
      '  align-items: center;',
      '}',
      '.pk-platform {',
      '  box-sizing: border-box;',
      '  min-height: 26px;',
      '  padding: 4px 10px;',
      '  border: 1px solid rgba(7, 193, 96, .35);',
      '  border-radius: 6px;',
      '  background: #FFFFFF;',
      '  color: #576B95;',
      '  font-family: inherit;',
      '  font-size: 12px;',
      '  line-height: 18px;',
      '  font-weight: 500;',
      '  cursor: pointer;',
      '  transition: background-color .15s ease, color .15s ease;',
      '  -webkit-appearance: none;',
      '  appearance: none;',
      '}',
      '.pk-platform:hover { background: rgba(7, 193, 96, .1); }',
      '.pk-platform:focus-visible { outline: 2px solid #07C160; outline-offset: 2px; }',
      '.pk-platform[aria-pressed="true"] {',
      '  background: #07C160;',
      '  border-color: #07C160;',
      '  color: #FFFFFF;',
      '}',
      '.pk-btn {',
      '  box-sizing: border-box;',
      '  display: inline-flex;',
      '  align-items: center;',
      '  justify-content: center;',
      '  min-height: 40px;',
      '  padding: 10px 16px;',
      '  border: 0;',
      '  border-radius: 8px;',
      '  background: #07C160;',
      '  color: #FFFFFF;',
      '  font-family: inherit;',
      '  font-size: 14px;',
      '  line-height: 20px;',
      '  font-weight: 500;',
      '  cursor: pointer;',
      '  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.16);',
      '  transition: background-color .15s ease, opacity .15s ease;',
      '  -webkit-appearance: none;',
      '  appearance: none;',
      '}',
      '.pk-btn:hover { background: #06AD56; }',
      '.pk-btn:active { background: #059B4D; }',
      '.pk-btn:focus-visible { outline: 2px solid #07C160; outline-offset: 2px; }',
      '.pk-btn:disabled { opacity: .6; cursor: default; }',
      '.pk-status {',
      '  box-sizing: border-box;',
      '  max-width: 280px;',
      '  padding: 8px 10px;',
      '  border-radius: 6px;',
      '  background: rgba(255, 255, 255, .97);',
      '  color: #1F2329;',
      '  font-size: 12px;',
      '  line-height: 18px;',
      '  box-shadow: 0 2px 8px rgba(0, 0, 0, .12);',
      '  word-break: break-word;',
      '}',
      '.pk-status[hidden] { display: none; }',
      '.pk-status[data-kind="ok"] { color: #07C160; }',
      '.pk-status[data-kind="error"] { color: #FA5151; }',
    ].join('\n');

    var wrap = document.createElement('div');
    wrap.className = 'pk-wrap';

    // 主按钮**排在 DOM 第一位**：shadowRoot.querySelector('button') 取到的必须是它
    // （单测与 E2E 都按这个取按钮；平台选择器的按钮在它后面）。
    var button = document.createElement('button');
    button.type = 'button';                    // 真按钮：Enter / Space 原生可激活
    button.className = 'pk-btn';
    button.textContent = currentSpec().action;
    button.setAttribute('aria-label', currentSpec().action);

    // 平台选择器：三个真按钮一排，用 aria-pressed 表示选中态。
    var picker = document.createElement('div');
    picker.className = 'pk-picker';
    picker.setAttribute('role', 'group');
    picker.setAttribute('aria-label', '目标平台');
    var platformButtons = [];
    for (var pi = 0; pi < PLATFORMS.length; pi++) {
      (function (spec) {
        var pb = document.createElement('button');
        pb.type = 'button';
        pb.className = 'pk-platform';
        pb.textContent = spec.label;
        pb.setAttribute('data-platform', spec.id);
        pb.setAttribute('aria-pressed', spec.id === currentPlatform ? 'true' : 'false');
        pb.setAttribute('aria-label', spec.action);
        pb.addEventListener('click', function () { selectPlatform(spec.id, button, platformButtons); });
        platformButtons.push(pb);
        picker.appendChild(pb);
      })(PLATFORMS[pi]);
    }

    var status = document.createElement('div');
    status.className = 'pk-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;

    // 预选产物页声明的平台：主按钮文案与三个平台按钮的 aria-pressed 都由
    // selectPlatform 一并刷新——它本来就是「换平台」的唯一入口，初始预选也走它，
    // 不另写一遍设置逻辑。currentPlatform 在 mount 里就已按声明改好，这一步
    // 对 wechat（缺省）是幂等的。
    selectPlatform(currentPlatform, button, platformButtons);

    wrap.appendChild(button);
    wrap.appendChild(picker);
    wrap.appendChild(status);
    root.appendChild(style);
    root.appendChild(wrap);

    button.addEventListener('click', function () { onImport(button, status); });

    return host;
  }

  // 换平台：更新选中态与主按钮文案。
  function selectPlatform(id, button, platformButtons) {
    if (!platformById(id)) return;
    currentPlatform = id;
    var spec = currentSpec();
    button.textContent = spec.action;
    button.setAttribute('aria-label', spec.action);
    for (var i = 0; i < platformButtons.length; i++) {
      var pb = platformButtons[i];
      pb.setAttribute('aria-pressed',
        pb.getAttribute('data-platform') === id ? 'true' : 'false');
    }
  }

  function setStatus(status, kind, text) {
    status.hidden = false;
    status.setAttribute('data-kind', kind);
    status.textContent = text;
  }

  function setBusy(button, busy) {
    button.disabled = !!busy;
    if (busy) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }

  // ── 点击 → 投递（mpImport / importDraftFile）→ 状态回执 ──────

  function onImport(button, status) {
    var found = findPreview();
    if (!found) {
      setStatus(status, 'error', '没有找到预览正文，无法导入。请刷新页面后再试。');
      return;
    }

    var html = absolutizeImageSrcs(readBody(found.inner), location.href);
    if (!html) {
      setStatus(status, 'error', '预览正文为空，无法导入。');
      return;
    }

    var title = readTitle();
    var spec = currentSpec();
    setBusy(button, true);
    setStatus(status, 'info', spec.sending);

    var responded = false;
    function finish(kind, text) {
      if (responded) return;
      responded = true;
      setBusy(button, false);
      setStatus(status, kind, text);
    }

    // 消息按平台分两条路：
    //   · 公众号 → mpImport（handleImport：新开带 token 的编辑器页 +
    //     saveDraft:true → 正文填好后顺手存草稿）；
    //   · 小红书 / X → importDraftFile（handleDraft：按平台路由到各自的
    //     发布页，正文按平台规则组装）。**不带 saveDraft**——这两条链路
    //     只填不发。
    var message = (spec.route === 'importDraftFile')
      ? {
        type: 'importDraftFile',
        payload: {
          version: 2,
          platform: spec.id,
          html: html,
          title: title,
          cover: null,
          images: [],
          tags: []
        }
      }
      : {
        type: 'mpImport',
        payload: { html: html, title: title, platform: spec.id, saveDraft: true }
      };

    try {
      chrome.runtime.sendMessage(
        message,
        function (resp) {
          // 扩展被重载 / 更新后，旧页面的消息端口会断开：Chrome 只在回调
          // 里通过 lastError 报告，必须读一下，否则会被当成「空响应」。
          var lastError = null;
          try { lastError = chrome.runtime.lastError; } catch (e) { /* 老浏览器 */ }
          if (lastError) {
            finish('error', '扩展已更新或重新加载，请刷新本页后再试。');
            return;
          }
          if (!resp) {
            finish('error', '没有收到扩展的响应，请刷新本页后再试。');
            return;
          }
          if (resp.ok && (resp.reason === 'queued' || resp.reason === 'injected')) {
            finish('ok', spec.done);
            return;
          }
          if (resp.ok && resp.reason === 'duplicate') {
            // 同一篇稿件此前已经送进这个平台的发布页：不重复开页。
            finish('ok', String(resp.detail || '这篇稿件此前已经送进去了，不重复开页。'));
            return;
          }
          if (resp.reason === 'no_token') {
            finish('error', '请先登录公众号后台（打开一次 mp.weixin.qq.com），再回来点导入。');
            return;
          }
          if (resp.reason === 'unsupported_platform') {
            // 平台不支持的文案**用服务端返回的 detail**：那句「哪个平台没接入」
            // 的事实只在插件侧知道，写死一份文案只会说错。
            finish('error', String(resp.detail || '这个平台还没接入。'));
            return;
          }
          finish('error', String(resp.detail || resp.reason || '导入失败，请稍后重试。'));
        }
      );
    } catch (e) {
      // 扩展上下文已失效时 sendMessage 会同步抛错（不只是 lastError）。
      finish('error', '无法连接扩展，请刷新本页后再试。');
    }
  }

  // ── 挂载 ────────────────────────────────────────────────────

  function mount() {
    if (!findPreview()) return;                       // 普通页面：什么都不做
    if (document.getElementById(HOST_ID)) return;     // 已挂过：不重复挂
    // 初始平台来自**产物页自己的声明**（<head> 里的 <meta name="pubkit-platform">，
    // 渲染层 renderPage 按 doc.platform 写）。产物页说自己是小红书稿，面板就
    // 预选小红书，而不是永远猜公众号。
    //
    // 预选不是强切：用户随时能点别的平台按钮，发布永远是用户自己点。
    // 声明不可信（没写 / 写了个不认识的平台）时保持 wechat——那一跳有页面标题
    // 后缀与页头徽章摆在眼前，用户看得见自己在看哪一篇。
    var declared = readDeclaredPlatform();
    if (declared) {
      currentPlatform = declared;
      declaredTitleSuffix = suffixOf(declared);
    }
    var host = buildHost();
    (document.body || document.documentElement).appendChild(host);
  }

  // document_idle 时 DOM 一般已就绪；万一脚本在解析中途执行，等
  // DOMContentLoaded 再看一次。只检查这一次，不做 MutationObserver——
  // 预览页是静态产物，晚到的 #pv-preview 不是需要支持的场景，而持续观察
  // 所有网页的 DOM 既费性能也扩大了误注入面。
  if (findPreview()) {
    mount();
  } else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  }
})();
