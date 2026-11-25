// plugin/page/bridge.js 的**平台选择**回归（三平台入口）。
//
// t_bridge_page.js 覆盖的是「预览页 → 公众号编辑器」那条默认路径（检测保守性、
// 正文/标题提取、mpImport 契约、五类回执、幂等）。本文件覆盖的是**多平台**：
//   1. 选择器：三个平台按钮（微信 / 小红书 / X），默认微信，aria-pressed 表示选中态；
//   2. 主按钮文案随平台变（微信仍是「导入到公众号编辑器」——既有契约不动）；
//   3. 路由：微信 → mpImport（带 saveDraft:true，公众号填好后顺手存草稿）；
//      小红书 / X → importDraftFile（v2 稿件，platform 随消息走，**不带 saveDraft**）；
//   4. 回执：queued / injected / duplicate / no_token / unsupported_platform
//      （用服务端 detail）/ lastError / 同步抛错；
//   5. DOM 顺序：主按钮必须是 shadow root 里的**第一个** button
//      （单测与 E2E 都按 querySelector('button') 取按钮）。
const H = require('./harness.js');
const path = require('path');
const fs = require('fs');

const BRIDGE = path.join(__dirname, '..', 'plugin', 'page', 'bridge.js');

function previewHtml(opts) {
  const o = opts || {};
  const title = o.title == null ? '预览标题' : o.title;
  const body = o.body == null ? '<section data-block="1"><p>预览正文</p></section>' : o.body;
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>'
    + title + ' · 公众号排版预览</title></head><body>'
    + '<header class="pv-header"><h1>' + title + '</h1></header>'
    + '<main class="pv-preview" id="pv-preview">'
    + '<div class="pv-zoom" id="pv-zoom">'
    + '<div class="pv-zoom-inner" id="pv-zoom-inner">'
    + '<!--pv-body-->' + body + '<!--/pv-body-->'
    + '</div></div></main>'
    + '</body></html>';
}

function load(w) {
  return H.load(w, BRIDGE);
}

function parts(w) {
  const host = w.document.getElementById('pubkit-page-bridge-host');
  const root = host && host.shadowRoot;
  const buttons = root ? Array.from(root.querySelectorAll('button')) : [];
  return {
    host: host,
    root: root,
    button: root ? root.querySelector('button') : null,
    buttons: buttons,
    platformButtons: root ? Array.from(root.querySelectorAll('.pk-platform')) : [],
    status: root ? root.querySelector('.pk-status') : null
  };
}

function stubSend(w, responder) {
  const calls = [];
  w.chrome.runtime.sendMessage = function (msg, cb) {
    calls.push(msg);
    if (responder) responder(msg, cb);
  };
  return calls;
}

function pick(platformButtons, id) {
  const b = platformButtons.find(function (x) { return x.getAttribute('data-platform') === id; });
  if (b) b.click();
  return !!b;
}

try {
  // ── 1. 选择器：三个平台、默认微信 ────────────────────────────
  {
    const w = H.makeDom(previewHtml());
    load(w);
    const p = parts(w);
    H.check('平台按钮恰好三个', p.platformButtons.length, 3);
    H.check('平台 id 依次是 wechat/xhs/x', p.platformButtons.map(function (b) {
      return b.getAttribute('data-platform');
    }).join(','), 'wechat,xhs,x');
    H.check('平台标签逐字一致', p.platformButtons.map(function (b) {
      return b.textContent;
    }).join(','), '微信,小红书,X');
    H.check('默认选中微信', p.platformButtons[0].getAttribute('aria-pressed'), 'true');
    H.check('默认未选中小红书', p.platformButtons[1].getAttribute('aria-pressed'), 'false');
    H.check('默认未选中 X', p.platformButtons[2].getAttribute('aria-pressed'), 'false');
    H.check('选择器有 role=group', p.root.querySelector('.pk-picker').getAttribute('role'), 'group');
    H.check('选择器有 aria-label', p.root.querySelector('.pk-picker').getAttribute('aria-label'), '目标平台');
  }

  // ── 2. 主按钮文案随平台变（微信文案不动） ────────────────────
  {
    const w = H.makeDom(previewHtml());
    load(w);
    const p = parts(w);
    H.check('默认主按钮文案 = 导入到公众号编辑器', p.button.textContent, '导入到公众号编辑器');
    H.check('默认主按钮 aria-label 一致', p.button.getAttribute('aria-label'), '导入到公众号编辑器');
    pick(p.platformButtons, 'xhs');
    H.check('切到小红书后主按钮文案变了', p.button.textContent, '导入到小红书发布页');
    H.check('切到小红书后 aria-label 跟着变', p.button.getAttribute('aria-label'), '导入到小红书发布页');
    H.check('切到小红书后选中态跟着走', p.platformButtons[1].getAttribute('aria-pressed'), 'true');
    H.check('切到小红书后微信不再是选中态', p.platformButtons[0].getAttribute('aria-pressed'), 'false');
    pick(p.platformButtons, 'x');
    H.check('切到 X 后主按钮文案', p.button.textContent, '导入到 X 发布页');
    pick(p.platformButtons, 'wechat');
    H.check('切回微信后文案复原', p.button.textContent, '导入到公众号编辑器');
  }

  // ── 3. DOM 顺序：主按钮是第一个 button ───────────────────────
  {
    const w = H.makeDom(previewHtml());
    load(w);
    const p = parts(w);
    H.check('shadow root 的第一个 button 是主按钮',
      p.buttons[0] && p.buttons[0].className, 'pk-btn');
    H.check('主按钮排在平台按钮之前',
      p.buttons.indexOf(p.button) < p.buttons.indexOf(p.platformButtons[0]), true);
  }

  // ── 4. 路由：微信 → mpImport（带 saveDraft） ─────────────────
  {
    const w = H.makeDom(previewHtml({ body: '<section data-block="1"><p>正文甲</p></section>' }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    load(w);
    const p = parts(w);
    p.button.click();
    H.check('只发一条消息', calls.length, 1);
    H.check('消息 type = mpImport', calls[0].type, 'mpImport');
    H.check('payload 带 saveDraft（公众号填好后存草稿）', calls[0].payload.saveDraft, true);
    H.check('payload 带 platform = wechat', calls[0].payload.platform, 'wechat');
    H.check('payload 带标题', calls[0].payload.title, '预览标题');
    H.checkContains('状态文案说已发送', p.status.textContent, '已发送');
    H.check('状态 kind = ok', p.status.getAttribute('data-kind'), 'ok');
  }

  // ── 5. 路由：小红书 → importDraftFile（v2 稿件，不带 saveDraft） ──
  {
    const w = H.makeDom(previewHtml({ body: '<section data-block="1"><p>正文乙</p></section>' }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    load(w);
    const p = parts(w);
    pick(p.platformButtons, 'xhs');
    p.button.click();
    H.check('只发一条消息', calls.length, 1);
    H.check('消息 type = importDraftFile', calls[0].type, 'importDraftFile');
    H.check('payload.version = 2', calls[0].payload.version, 2);
    H.check('payload.platform = xhs', calls[0].payload.platform, 'xhs');
    H.check('payload 带标题', calls[0].payload.title, '预览标题');
    H.checkContains('payload.html 含正文', calls[0].payload.html, '正文乙');
    H.check('payload 不带 saveDraft（只填不发）',
      'saveDraft' in calls[0].payload, false);
    H.check('payload 不含正文标记', calls[0].payload.html.indexOf('pv-body') >= 0, false);
    H.checkContains('状态文案说已发送', p.status.textContent, '已发送');
    H.checkContains('状态文案点名平台', p.status.textContent, '小红书');
  }

  // ── 6. 路由：X → importDraftFile（platform = x） ───────────────
  {
    const w = H.makeDom(previewHtml());
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    load(w);
    const p = parts(w);
    pick(p.platformButtons, 'x');
    p.button.click();
    H.check('消息 type = importDraftFile', calls[0].type, 'importDraftFile');
    H.check('payload.platform = x', calls[0].payload.platform, 'x');
    H.check('payload 不带 saveDraft', 'saveDraft' in calls[0].payload, false);
    H.checkContains('状态文案点名平台', p.status.textContent, 'X');
  }

  // ── 7. 回执：unsupported_platform 用服务端 detail ─────────────
  {
    const w = H.makeDom(previewHtml());
    stubSend(w, (msg, cb) => cb({
      ok: false,
      reason: 'unsupported_platform',
      detail: '尚未接入的平台：douyin（当前支持 wechat / xhs / x）'
    }));
    load(w);
    const p = parts(w);
    p.button.click();
    H.check('unsupported_platform 显示错误态', p.status.getAttribute('data-kind'), 'error');
    H.checkContains('unsupported_platform 用服务端 detail',
      p.status.textContent, '尚未接入的平台：douyin');
    H.checkNotContains('不再写死旧文案', p.status.textContent, '小红书发布链路尚未接入');
  }

  // ── 8. 回执：duplicate / no_token / injected ──────────────────
  {
    const w = H.makeDom(previewHtml());
    stubSend(w, (msg, cb) => cb({
      ok: true, reason: 'duplicate', detail: '这篇稿件此前已经送进小红书发布页，不重复开页。'
    }));
    load(w);
    const p = parts(w);
    pick(p.platformButtons, 'xhs');
    p.button.click();
    H.check('duplicate 不算失败', p.status.getAttribute('data-kind'), 'ok');
    H.checkContains('duplicate 显示服务端 detail', p.status.textContent, '不重复开页');
  }
  {
    const w = H.makeDom(previewHtml());
    stubSend(w, (msg, cb) => cb({
      ok: false, reason: 'no_token', detail: '没有找到公众号后台的登录凭据'
    }));
    load(w);
    const p = parts(w);
    p.button.click();
    H.check('no_token 显示错误态', p.status.getAttribute('data-kind'), 'error');
    H.checkContains('no_token 提示先登录后台', p.status.textContent, '请先登录公众号后台');
  }
  {
    const w = H.makeDom(previewHtml());
    stubSend(w, (msg, cb) => cb({ ok: true, reason: 'injected' }));
    load(w);
    const p = parts(w);
    p.button.click();
    H.check('injected 也按成功处理', p.status.getAttribute('data-kind'), 'ok');
  }

  // ── 9. 失败：lastError 与同步抛错 ────────────────────────────
  {
    const w = H.makeDom(previewHtml());
    stubSend(w, (msg, cb) => cb(undefined));
    w.chrome.runtime.lastError = { message: 'Extension context invalidated.' };
    load(w);
    const p = parts(w);
    p.button.click();
    H.check('lastError 显示错误态', p.status.getAttribute('data-kind'), 'error');
    H.checkContains('lastError 提示刷新', p.status.textContent, '刷新本页');
  }
  {
    const w = H.makeDom(previewHtml());
    w.chrome.runtime.sendMessage = function () { throw new Error('Extension context invalidated.'); };
    load(w);
    const p = parts(w);
    p.button.click();
    H.checkContains('同步抛错提示刷新', p.status.textContent, '刷新本页');
  }

  // ── 10. 空正文：不发送 ───────────────────────────────────────
  {
    const w = H.makeDom(previewHtml({ body: '   \n  ' }));
    const calls = stubSend(w, (msg, cb) => cb({ ok: true, reason: 'queued' }));
    load(w);
    const p = parts(w);
    pick(p.platformButtons, 'xhs');
    p.button.click();
    H.check('空正文不发送消息', calls.length, 0);
    H.check('空正文显示错误态', p.status.getAttribute('data-kind'), 'error');
  }

  // ── 11. 普通网页不注入任何 UI（含选择器） ────────────────────
  {
    const w = H.makeDom('<!DOCTYPE html><html><head><title>普通页</title></head>'
      + '<body><h1>普通网页</h1></body></html>');
    load(w);
    H.check('普通页面不注入 host', w.document.getElementById('pubkit-page-bridge-host'), null);
  }

  // ── 12. 源码层：平台 id 与插件那份契约一致 ───────────────────
  //
  // bridge.js 是 content script，拿不到 background 的模块，所以平台表抄了
  // 一份。抄的那份不许漂移：平台 id 集合必须与 plugin/background/
  // platform-adapters.js 一致。
  {
    const ADAPTERS = require(path.join(__dirname, '..', 'plugin', 'background', 'platform-adapters.js'));
    const src = fs.readFileSync(BRIDGE, 'utf8');
    for (const id of ADAPTERS.supportedPlatformIds()) {
      H.check('bridge 支持平台 ' + id, src.indexOf("id: '" + id + "'") >= 0, true);
    }
    H.check('bridge 只认这三个平台',
      (src.match(/id: '(wechat|xhs|x)'/g) || []).length, 3);
  }

  H.summary();
} catch (e) {
  console.error('THREW', e);
  process.exit(1);
}
