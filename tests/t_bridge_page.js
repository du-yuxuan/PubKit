// plugin/page/bridge.js（网页自动按钮入口）的单元回归。
//
// 覆盖的是「Skill 预览产物页 → 公众号编辑器」这条**不经过 Agent / native
// messaging** 的入口：
//   1. 检测保守性：只有 #pv-preview + #pv-zoom-inner 同时存在的预览页才挂 UI，
//      普通网页一个 host 都不许有；
//   2. 提取正确性：正文取 #pv-zoom-inner，剥掉两侧 <!--pv-body--> 标记，
//      标题取 .pv-header h1（回退 document.title 去后缀）；
//   3. 消息契约：点击发 mpImport，payload = {html, title, saveDraft:true}；
//   4. 交互状态：飞行中禁用、响应后恢复；queued/injected → 成功文案，
//      no_token → 登录提示，lastError / 同步抛错 → 刷新提示；
//   5. 幂等：同一页执行两次只有一个 host；空正文报错且不发送；
//   6. 初始平台来自产物页自己的 <meta name="pubkit-platform"> 声明（预选，不是强切）。
//
// 文件名叫 t_bridge_page.js 而不是 t_bridge.js：后者已存在，覆盖的是
// content.js 的 storage / popup / postMessage 三条旧消息桥，不能覆盖。
const H = require('./harness.js');
const path = require('path');
const fs = require('fs');

const BRIDGE = path.join(__dirname, '..', 'plugin', 'page', 'bridge.js');
const PUSH = require(path.join(__dirname, '..', 'skill', 'pubkit', 'lib', 'shared', 'push.js'));

// bridge 的标题后缀映射（content script 没有模块系统，只能抄字面量）。
// 值直接取自 bridge.js 的 TITLE_SUFFIX（与兼容预览页 render.js 的
// PLATFORM_TITLE_SUFFIX 同值）；本测试不再 require layout 的 render.js。
const PLATFORM_TITLE_SUFFIX = {
  wechat: ' · 公众号排版预览',
  xhs: ' · 小红书排版预览',
  x: ' · X 排版预览',
};

// 造一个与 renderPage 同构的最小预览页。
// title === null 时不写 .pv-header h1（用于测 document.title 回退）。
// platform = 'xhs' 时按渲染层的形态写平台 meta；platformMeta 可整段替换它
// （测 name/content 的大小写变体）；两者都不给就是「旧产物页」（没有 meta）。
function previewHtml(opts) {
  const o = opts || {};
  const hasHeader = o.title !== null;
  const title = o.title == null ? '预览标题' : o.title;
  const docTitle = o.docTitle || (title + ' · 公众号排版预览');
  const meta = o.platformMeta !== undefined ? o.platformMeta
    : (o.platform ? '<meta name="pubkit-platform" content="' + o.platform + '">' : '');
  const body = o.body == null ? '<section data-block="1"><p>预览正文</p></section>' : o.body;
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">'
    + meta
    + '<title>' + docTitle + '</title></head><body>'
    + (hasHeader ? '<header class="pv-header"><h1>' + title + '</h1></header>' : '')
    + '<main class="pv-preview" id="pv-preview">'
    + '<div class="pv-zoom" id="pv-zoom">'
    + '<div class="pv-zoom-inner" id="pv-zoom-inner">'
    + '<!--pv-body-->' + body + '<!--/pv-body-->'
    + '</div></div></main>'
    + '</body></html>';
}

function loadBridge(w) {
  return H.load(w, BRIDGE);
}

function hostOf(w) {
  return w.document.getElementById('pubkit-page-bridge-host');
}

function parts(w) {
  const host = hostOf(w);
  const root = host && host.shadowRoot;
  return {
    host: host,
    root: root,
    button: root ? root.querySelector('button') : null,
    status: root ? root.querySelector('.pk-status') : null,
  };
}

// 取某个平台按钮的 aria-pressed（预选态的观测点）。
function pressedOf(w, id) {
  const root = hostOf(w).shadowRoot;
  const btns = Array.prototype.slice.call(root.querySelectorAll('.pk-platform'));
  const hit = btns.filter(function (b) { return b.getAttribute('data-platform') === id; })[0];
  return hit ? hit.getAttribute('aria-pressed') : null;
}

function stubSend(w, responder) {
  const calls = [];
  w.chrome.runtime.sendMessage = function (msg, cb) {
    calls.push(msg);
    if (responder) responder(msg, cb);
  };
  return calls;
}

try {
  // ── 0. 正文边界标记必须与 shared push 逐字一致 ──────────────
  // content script 不能 require，只能抄字面量；这里钉住两份定义不漂移。
  {
    const src = fs.readFileSync(BRIDGE, 'utf8');
    H.check('正文起始标记与 push 逐字一致',
      src.indexOf("'" + PUSH.PV_BODY_START + "'") >= 0, true);
    H.check('正文结束标记与 push 逐字一致',
      src.indexOf("'" + PUSH.PV_BODY_END + "'") >= 0, true);
    H.check('平台 meta 名与 push 逐字一致',
      src.indexOf("'" + PUSH.PV_PLATFORM_META + "'") >= 0, true);
  }

  // ── 0b. 按平台的标题后缀映射必须与兼容预览页逐字一致 ─────────
  //
  // bridge 的 TITLE_SUFFIX 与兼容预览页（例如 mpdesign 的 render.js）导出的
  // PLATFORM_TITLE_SUFFIX 是同一份语义的两处定义（content script 没有模块系统）。
  // 漂移的表现很具体：「· 小红书排版预览」漏一个字符，document.title 回退时
  // 那半截后缀就被原样填进标题框。期望值见上方 PLATFORM_TITLE_SUFFIX 字面量。
  {
    const src = fs.readFileSync(BRIDGE, 'utf8');
    const at = src.indexOf('var TITLE_SUFFIX = {');
    H.checkTrue('bridge 定义了按平台的后缀映射', at >= 0);
    const body = src.slice(at, src.indexOf('};', at));
    const ids = Object.keys(PLATFORM_TITLE_SUFFIX);
    const found = (body.match(/(?:^|\s)[a-z]+\s*:\s*'/g) || [])
      .map(function (s) { return s.trim().replace(/:\s*'$/, ''); });
    H.check('bridge 的后缀映射键集合 = 预览页',
      JSON.stringify(found.slice().sort()), JSON.stringify(ids.slice().sort()));
    for (const id of ids) {
      H.check('bridge 的 ' + id + ' 标题后缀与预览页逐字一致',
        body.indexOf(id + ": '" + PLATFORM_TITLE_SUFFIX[id] + "'") >= 0, true);
    }
  }

  // ── 1. 预览页自动挂按钮 ────────────────────────────────────
  {
    const w = H.makeDom(previewHtml({ title: '标题甲' }));
    const r = loadBridge(w);
    H.check('bridge 在预览页加载无异常', r.ok, true);
    const p = parts(w);
    H.check('预览页自动出现 host', !!p.host, true);
    H.check('host 带 data-pubkit-bound', p.host && p.host.getAttribute('data-pubkit-bound'), 'true');
    H.check('host 使用 Shadow DOM', !!(p.host && p.host.shadowRoot), true);
    H.check('shadow 内是真 <button>', p.button && p.button.tagName, 'BUTTON');
    H.check('按钮文案逐字一致', p.button && p.button.textContent, '导入到公众号编辑器');
    H.check('按钮 aria-label 逐字一致', p.button && p.button.getAttribute('aria-label'), '导入到公众号编辑器');
    H.check('按钮 type=button（键盘可激活）', p.button && p.button.type, 'button');
    H.check('初始状态行隐藏', p.status && p.status.hidden, true);
    H.check('初始按钮可点', p.button && p.button.disabled, false);
  }

  // ── 2. 普通网页不注入任何 UI ───────────────────────────────
  {
    const w = H.makeDom('<!DOCTYPE html><html><head><title>普通页</title></head>'
      + '<body><h1>普通网页</h1><main id="pv-preview"></main></body></html>');
    loadBridge(w);
    // 只有 #pv-preview、没有 #pv-zoom-inner：仍然不算预览页。
    H.check('普通页面（含孤立 #pv-preview）不注入 host', hostOf(w), null);
  }

  // ── 2b. 初始平台来自产物页声明 ─────────────────────────────
  //
  // 产物页自己说自己是小红书稿（<meta name="pubkit-platform" content="xhs">），
  // 面板就预选小红书——AI 生成小红书稿时忘了带 --platform，也不该在网页入口上
  // 投错地方。**预选不是强切**：用户随时能点别的平台，发布永远是用户自己点。
  {
    const w = H.makeDom(previewHtml({ title: '小红书稿', platform: 'xhs' }));
    const r = loadBridge(w);
    H.check('带平台 meta 的预览页加载无异常', r.ok, true);
    H.check('meta 声明 xhs → 主按钮换成小红书文案',
      parts(w).button.textContent, '导入到小红书发布页');
    H.check('meta 声明 xhs → 小红书按钮预选', pressedOf(w, 'xhs'), 'true');
    H.check('meta 声明 xhs → 公众号按钮未选中', pressedOf(w, 'wechat'), 'false');
    H.check('meta 声明 xhs → X 按钮未选中', pressedOf(w, 'x'), 'false');

    // 用户仍可改回公众号（预选不是强切）
    const root = hostOf(w).shadowRoot;
    const wechatBtn = Array.prototype.slice.call(root.querySelectorAll('.pk-platform'))
      .filter(function (b) { return b.getAttribute('data-platform') === 'wechat'; })[0];
    wechatBtn.click();
    H.check('预选后用户仍可手动切回公众号', pressedOf(w, 'wechat'), 'true');
    H.check('切回后主按钮文案跟着变',
      parts(w).button.textContent, '导入到公众号编辑器');
  }

  // name/content 的大小写变体也要认——shared push 的 readPlatformFromHtml 容忍，
  // 面板不认就会出现「同一个产物页在两条入口上落到不同平台」。
  {
    const w = H.makeDom(previewHtml({
      title: '大写声明',
      platformMeta: '<META NAME="PubKit-Platform" CONTENT="xhs">',
    }));
    loadBridge(w);
    H.check('meta 的 name/content 大写也认', pressedOf(w, 'xhs'), 'true');
  }

  // 声明不可信（写了个不认识的平台）→ 保持 wechat，不猜别的。
  {
    const w = H.makeDom(previewHtml({ title: '坏声明', platform: 'douyin' }));
    loadBridge(w);
    H.check('meta 写了不认识的平台 → 保持公众号',
      parts(w).button.textContent, '导入到公众号编辑器');
    H.check('meta 写了不认识的平台 → 公众号按钮仍是选中态', pressedOf(w, 'wechat'), 'true');
  }

  // 没有 meta 的旧产物页：仍是公众号（这条同时是第 1 节那条默认值的回归）。
  {
    const w = H.makeDom(previewHtml({ title: '旧产物页' }));
    loadBridge(w);
    H.check('旧产物页（无 meta）仍是公众号',
      parts(w).button.textContent, '导入到公众号编辑器');
  }

  // document.title 回退时剥的是**产物页声明的那个平台**的后缀。
  {
    const w = H.makeDom(previewHtml({
      title: null,
      platform: 'xhs',
      docTitle: '回退标题 · 小红书排版预览',
    }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    loadBridge(w);
    parts(w).button.click();
    H.check('xhs 产物页剥的是小红书后缀',
      calls[0] && calls[0].payload.title, '回退标题');
    H.check('xhs 产物页走 importDraftFile 路由', calls[0] && calls[0].type, 'importDraftFile');
    H.check('xhs 产物页 payload.platform = xhs',
      calls[0] && calls[0].payload.platform, 'xhs');
  }
  {
    // 剥错后缀等于把「 · 公众号排版预览」填进标题框——所以只剥声明平台那一个。
    const w = H.makeDom(previewHtml({
      title: null,
      platform: 'xhs',
      docTitle: '回退标题 · 公众号排版预览',
    }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    loadBridge(w);
    parts(w).button.click();
    H.check('xhs 产物页不剥公众号后缀',
      calls[0] && calls[0].payload.title, '回退标题 · 公众号排版预览');
  }

  // ── 3. 点击 → mpImport 契约 ────────────────────────────────
  {
    const w = H.makeDom(previewHtml({
      title: '标题乙',
      body: '<section data-block="1"><p>正文乙</p><img src="https://example.com/a.png"></section>',
    }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    loadBridge(w);
    const p = parts(w);
    p.button.click();

    H.check('点击只发一条消息', calls.length, 1);
    const msg = calls[0] || {};
    H.check('消息 type = mpImport', msg.type, 'mpImport');
    H.check('payload.saveDraft = true', msg.payload && msg.payload.saveDraft, true);
    H.check('payload.title 取页头 h1', msg.payload && msg.payload.title, '标题乙');
    const html = (msg.payload && msg.payload.html) || '';
    H.checkContains('payload.html 含正文', html, '正文乙');
    H.checkContains('payload.html 含正文内图片', html, 'https://example.com/a.png');
    H.check('payload.html 不含起始标记', html.indexOf('pv-body') >= 0, false);
    H.check('payload.html 不含结束标记', html.indexOf('/pv-body') >= 0, false);
    H.check('payload.html 不含预览壳', /pv-preview|<main|<header/.test(html), false);
    H.checkContains('成功状态文案', p.status.textContent, '已发送');
    H.check('成功状态 kind', p.status.getAttribute('data-kind'), 'ok');
    H.check('响应后按钮恢复', p.button.disabled, false);
  }

  // ── 3b. 相对图片地址 → 绝对地址（2026-11-18 修复）────────────
  //
  // 预览产物页的图片是相对路径，原样送进公众号编辑器后，相对路径是相对
  // **mp.weixin.qq.com** 解析的，一张图都加载不到。真机实测（16 图预览页）：
  // 面板「共 8 张，已处理 0 张」、8 行全「待上传」，正文里留下 16 个 src 仍是
  // 相对路径的 <img>（mmbiz 0 个 / data: 0 个），存完草稿微信自己把它们全删了
  // （16 → 0）。所以发出去之前必须按**预览页自己的 URL** 解析成绝对地址：
  // file:// 预览页 → file:///…（SW 的 fetchImage 有 file:///* 权限，能直取），
  // http(s) 预览页 → https://…（按远程图下载后上传）。
  {
    const w = H.makeDom(previewHtml({
      title: '相对图',
      body: '<section data-block="1"><p>正文</p>'
        + '<img src="../../article-img/gen/card-1.png">'
        + '<img src="images/card-2.png">'
        + '<img src="/rooted.png">'
        + '<img src="https://cdn.example.com/remote.png">'
        + '<img src="data:image/png;base64,AAAA">'
        + '<svg viewBox="0 0 10 10"><rect width="10" height="10" '
        + 'style="background-image:url(../../article-img/gen/bg.png)"></rect></svg>'
        + '</section>',
    }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    loadBridge(w);
    const p = parts(w);
    p.button.click();

    const html = (calls[0] && calls[0].payload && calls[0].payload.html) || '';
    const base = w.location.href;
    const abs = (rel) => new URL(rel, base).href;
    H.checkContains('相对 img src 解析成绝对地址', html, abs('../../article-img/gen/card-1.png'));
    H.checkContains('裸相对 img src 也解析', html, abs('images/card-2.png'));
    H.checkContains('根相对 img src 也解析', html, abs('/rooted.png'));
    H.checkContains('background-image 里的相对地址也解析', html, abs('../../article-img/gen/bg.png'));
    H.check('解析后不再留下 ../ 开头的 src', /src="\.\.\//.test(html), false);
    H.checkContains('远程地址原样不动', html, 'https://cdn.example.com/remote.png');
    H.checkContains('data: 地址原样不动', html, 'data:image/png;base64,AAAA');
    H.checkContains('正文标记仍然剥掉', html.indexOf('pv-body') >= 0, false);
    H.checkContains('成功状态文案不变', p.status.textContent, '已发送');
  }

  // ── 4. 飞行中禁用，响应后恢复 ──────────────────────────────
  {
    const w = H.makeDom(previewHtml());
    let pending = null;
    stubSend(w, (msg, cb) => { pending = cb; });
    loadBridge(w);
    const p = parts(w);
    p.button.click();

    H.check('飞行中按钮禁用', p.button.disabled, true);
    H.check('飞行中状态行可见', p.status.hidden, false);
    H.checkContains('飞行中提示打开编辑器', p.status.textContent, '正在打开公众号编辑器');
    H.check('飞行中 kind = info', p.status.getAttribute('data-kind'), 'info');

    pending({ ok: true, reason: 'injected' });
    H.check('injected 也按成功处理', p.status.getAttribute('data-kind'), 'ok');
    H.check('响应后按钮重新可点', p.button.disabled, false);
  }

  // ── 5. no_token → 登录提示 ─────────────────────────────────
  {
    const w = H.makeDom(previewHtml());
    stubSend(w, (msg, cb) => cb({
      ok: false,
      reason: 'no_token',
      detail: '没有找到公众号后台的登录凭据',
    }));
    loadBridge(w);
    const p = parts(w);
    p.button.click();
    H.check('no_token 显示错误态', p.status.getAttribute('data-kind'), 'error');
    H.checkContains('no_token 提示先登录后台', p.status.textContent, '请先登录公众号后台');
    H.check('no_token 后按钮恢复', p.button.disabled, false);
  }

  // ── 6. lastError（扩展重载）→ 刷新提示 ─────────────────────
  {
    const w = H.makeDom(previewHtml());
    stubSend(w, (msg, cb) => cb(undefined));
    w.chrome.runtime.lastError = { message: 'Extension context invalidated.' };
    loadBridge(w);
    const p = parts(w);
    p.button.click();
    H.check('lastError 显示错误态', p.status.getAttribute('data-kind'), 'error');
    H.checkContains('lastError 提示刷新', p.status.textContent, '刷新本页');
    H.check('lastError 后按钮恢复', p.button.disabled, false);
  }

  // ── 7. sendMessage 同步抛错（扩展上下文失效）───────────────
  {
    const w = H.makeDom(previewHtml());
    w.chrome.runtime.sendMessage = function () {
      throw new Error('Extension context invalidated.');
    };
    loadBridge(w);
    const p = parts(w);
    p.button.click();
    H.checkContains('同步抛错提示刷新', p.status.textContent, '刷新本页');
    H.check('同步抛错后按钮恢复', p.button.disabled, false);
  }

  // ── 8. 重复执行只有一个 host ───────────────────────────────
  {
    const w = H.makeDom(previewHtml());
    loadBridge(w);
    loadBridge(w);
    H.check('重复执行仍只有一个 host',
      w.document.querySelectorAll('#pubkit-page-bridge-host').length, 1);
  }

  // ── 9. 空正文：报错且不发送 ────────────────────────────────
  {
    const w = H.makeDom(previewHtml({ body: '   \n  ' }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    loadBridge(w);
    const p = parts(w);
    p.button.click();
    H.check('空正文不发送消息', calls.length, 0);
    H.check('空正文显示错误态', p.status.getAttribute('data-kind'), 'error');
    H.checkContains('空正文报错文案', p.status.textContent, '正文为空');
    H.check('空正文后按钮保持可点', p.button.disabled, false);
  }

  // ── 10. 标题回退：document.title 去掉固定后缀 ──────────────
  {
    const w = H.makeDom(previewHtml({
      title: null,
      docTitle: '回退标题 · 公众号排版预览',
    }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    loadBridge(w);
    parts(w).button.click();
    H.check('无页头 h1 时回退 document.title', calls[0] && calls[0].payload.title, '回退标题');
  }

  H.summary();
} catch (e) {
  console.error('THREW', e);
  process.exit(1);
}
