// verify21 — 网页自动按钮入口的全链路 E2E（不需要 Agent / native messaging）。
//
// 被测链路：
//   Skill 预览产物页（真实 renderPage 骨架，URL 带 token）
//     → 扩展的 page/bridge.js 自动挂出「导入到公众号编辑器」按钮
//     → 用户点按钮 → chrome.runtime.sendMessage({type:'mpImport'})
//     → service worker 的既有 handleImport 新开一个带 token 的编辑器页
//     → 新页 content script 自动把正文注入 ProseMirror
//
// 为什么必须真机 E2E：
//   · content_scripts 的 matches / run_at 只有浏览器认，单测验不了「页面一打开
//     按钮就自己出现」；
//   · 点击 → SW → chrome.tabs.create → storage 分槽 → 新页消费，这条链跨四个
//     进程边界，任何一段的接口以为对上了都只有真浏览器能暴露。
//
// 保守性断言（本 suite 的重点之一）：
//   · 普通网页不注入任何 UI；
//   · 只有 #pv-preview、没有 #pv-zoom-inner 的页面也不注入；
//   · 新开的 mp.weixin.qq.com 编辑器页同样不注入（检测只看预览结构，不看 URL）。
//
// 自动存草稿（saveDraft）断言（本 suite 的第二个重点）：
//   · 网页按钮发的是 {saveDraft:true}，正文注入成功后 content script 必须
//     替用户点一下编辑器底部的「保存为草稿」，**只点一次**；
//   · 同一屏上的「预览」「发表」一次都不能碰——点了发表就是真发布；
//   · 反过来，槽里**没有** saveDraft 的普通导入，一次都不该点。
//
// 测试环境与 verify17/20 同款：本地 HTTPS 假服务器 + --host-resolver-rules
// 把 mp.weixin.qq.com 指到 127.0.0.1，不需要真实微信账号。预览页 URL 带
// token=，SW 才能从已开标签页里取到登录凭据去开编辑器（真机契约）。
const puppeteer = require('puppeteer');
const path = require('path');
const https = require('https');
const fs = require('fs');
const H = require('./lib/fresh-editor.js');

const EXT = path.join(__dirname, '..', '..', 'plugin');
const SKILL = path.join(__dirname, '..', '..', 'skill', 'mp-wechat-layout');
const CERT_DIR = path.join(__dirname, 'certs');
const HOST = 'mp.weixin.qq.com';
const TOKEN = 'verify21token0001';
const PREVIEW_TITLE = 'verify21 预览标题';
const BODY_MARKER = 'verify21-body-marker';
const ORDINARY_MARKER = 'verify21-ordinary-page';
// 普通导入（槽里没有 saveDraft）用的正文标记。
const PLAIN_MARKER = 'verify21-plain-no-save-draft';

// 真实渲染层：预览页骨架必须与 skill 产物完全一致（#pv-preview /
// #pv-zoom / #pv-zoom-inner / <!--pv-body--> 标记 / .pv-header h1）。
// 手抄一份骨架会让测试验的是「我以为的产物」，不是用户真正拿到的产物。
const R = require(path.join(SKILL, 'lib', 'render.js'));

function previewHtml() {
  const body = '<section data-block="1"><p>' + BODY_MARKER + '</p>'
    + '<h2>正文小标题</h2></section>';
  return R.renderPage(
    PREVIEW_TITLE,
    body,
    { meta: { components: ['raw-html'], svgCount: 0, imageCount: 0, styleBytes: 0 } },
    { errors: [], warnings: [], stats: {} }
  );
}

// 普通网页：没有任何 pv-* 结构。
function ordinaryHtml() {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>普通网页</title></head>'
    + '<body><h1>' + ORDINARY_MARKER + '</h1><p>这里不是排版预览页。</p></body></html>';
}

// 半套结构：只有 #pv-preview，没有 #pv-zoom-inner。
// 检测必须同时要求两者——少一个都不许挂按钮。
function halfPreviewHtml() {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>半套预览</title></head>'
    + '<body><main class="pv-preview" id="pv-preview"><p>' + BODY_MARKER + '</p></main></body></html>';
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}

// 读 bridge 的 UI 状态（Shadow DOM 里的按钮 + 状态行）。
// page.evaluate 的闭包带不过外部函数，所以每处都完整写一遍。
function readBridgeUi(page) {
  return page.evaluate(() => {
    const host = document.getElementById('pubkit-page-bridge-host');
    const root = host && host.shadowRoot;
    const btn = root ? root.querySelector('button') : null;
    const status = root ? root.querySelector('.pk-status') : null;
    return {
      host: !!host,
      bound: host ? host.getAttribute('data-pubkit-bound') : null,
      tag: btn ? btn.tagName : null,
      text: btn ? (btn.textContent || '').trim() : '',
      aria: btn ? btn.getAttribute('aria-label') : null,
      disabled: btn ? !!btn.disabled : null,
      statusText: status ? (status.textContent || '').trim() : '',
      statusHidden: status ? !!status.hidden : null,
      statusKind: status ? status.getAttribute('data-kind') : null,
    };
  });
}

// 轮询等状态行出现某段文字（状态行在 Shadow DOM 里，不能复用
// fresh-editor.js 的 waitForText —— 那个走 document.querySelector）。
function waitForBridgeStatus(page, want, timeoutMs) {
  return page.evaluate(async (wantText, limit) => {
    const read = () => {
      const host = document.getElementById('pubkit-page-bridge-host');
      const root = host && host.shadowRoot;
      const status = root ? root.querySelector('.pk-status') : null;
      const btn = root ? root.querySelector('button') : null;
      return {
        text: status ? (status.textContent || '').trim() : '',
        hidden: status ? !!status.hidden : null,
        kind: status ? status.getAttribute('data-kind') : null,
        disabled: btn ? !!btn.disabled : null,
      };
    };
    let seen = read();
    const t = Date.now();
    while (Date.now() - t < limit) {
      seen = read();
      if (seen.text.indexOf(wantText) >= 0) {
        return Object.assign({ ok: true }, seen);
      }
      await new Promise(r => setTimeout(r, 100));
    }
    return Object.assign({ ok: false }, seen);
  }, want, timeoutMs);
}

// 在 content script 的**隔离世界**里求值。
//
// 为什么必须走隔离世界：page.evaluate 跑在页面主世界，那里没有
// chrome.runtime / chrome.storage（扩展 API 只在隔离世界里）。第 ④ 段要
// 「以 content script 的身份写一份**没有** saveDraft 的产物槽」，只能从这里进。
//
// 怎么认出隔离世界：origin 是 chrome-extension://、auxData.type 是 isolated、
// 且挂在主 frame 上（verify13 同款判据）。
//
// **必须在 goto 之前 attach**：Runtime.executionContextCreated 只在
// Runtime.enable 之后才推。content script 是 document_idle 才跑的，它的隔离
// 世界在页面加载那一刻创建——attach 晚了就收不到那条事件，只能拿到
// __noRealm（verify13 的 openCase 也是先 attach 再 goto）。
async function attachIsolatedRealm(page) {
  const cdp = await page.createCDPSession();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const contexts = new Map();
  const onCreate = e => contexts.set(e.context.id, e.context);
  const onDestroy = e => contexts.delete(e.executionContextId);
  cdp.on('Runtime.executionContextCreated', onCreate);
  cdp.on('Runtime.executionContextDestroyed', onDestroy);
  const tree = await cdp.send('Page.getFrameTree');
  const mainFrameId = tree.frameTree.frame.id;
  const find = () => {
    for (const [id, c] of contexts) {
      if (c.origin && c.origin.indexOf('chrome-extension://') === 0
        && c.auxData && c.auxData.type === 'isolated'
        && c.auxData.frameId === mainFrameId) return id;
    }
    return null;
  };
  return { cdp: cdp, find: find };
}

async function realmEval(realm, expression, timeoutMs) {
  const limit = Date.now() + (timeoutMs || 15000);
  let ctxId = realm.find();
  while (ctxId === null && Date.now() < limit) {
    await H.sleep(100);
    ctxId = realm.find();
  }
  if (ctxId === null) return { __noRealm: true };
  const r = await realm.cdp.send('Runtime.evaluate', {
    expression: expression,
    contextId: ctxId,
    returnByValue: true,
    awaitPromise: true
  });
  if (r.exceptionDetails) {
    return { __error: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || '') };
  }
  return r.result.value;
}

let server = null;
let browser = null;

async function cleanup() {
  try { if (browser) await browser.close(); } catch (e) {}
  try { if (server) server.close(); } catch (e) {}
}

async function main() {
  server = https.createServer({
    key: fs.readFileSync(path.join(CERT_DIR, 'key.pem')),
    cert: fs.readFileSync(path.join(CERT_DIR, 'cert.pem'))
  }, (req, res) => {
    const url = req.url || '';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (url.indexOf('appmsg_edit') >= 0) { res.end(H.editorHtml()); return; }
    if (url.indexOf('ordinary.html') >= 0) { res.end(ordinaryHtml()); return; }
    if (url.indexOf('half-preview.html') >= 0) { res.end(halfPreviewHtml()); return; }
    res.end(previewHtml());
  }).listen(0);
  await new Promise(r => server.once('listening', r));
  const port = server.address().port;

  browser = await puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--no-proxy-server',
      '--disable-extensions-except=' + EXT, '--load-extension=' + EXT,
      '--ignore-certificate-errors',
      '--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1:' + port
    ],
    protocolTimeout: 180000
  });

  // ── ① 预览页：按钮必须自动出现 ────────────────────────────
  const previewPage = await browser.newPage();
  const pageErrors = [];
  previewPage.on('pageerror', e => pageErrors.push('preview pageerror: ' + e.message));
  await previewPage.goto('https://' + HOST + '/preview.html?token=' + TOKEN,
    { waitUntil: 'load' });

  await previewPage.waitForFunction(() => {
    const host = document.getElementById('pubkit-page-bridge-host');
    const root = host && host.shadowRoot;
    return !!(root && root.querySelector('button'));
  }, { timeout: 30000 });

  const ui = await readBridgeUi(previewPage);
  console.log('  ' + JSON.stringify(ui));
  check('预览页自动出现 bridge host', ui.host === true, JSON.stringify(ui));
  check('host 带 data-pubkit-bound', ui.bound === 'true', String(ui.bound));
  check('按钮是真 <button>', ui.tag === 'BUTTON', String(ui.tag));
  check('按钮文案 = 导入到公众号编辑器', ui.text === '导入到公众号编辑器', ui.text);
  check('按钮 aria-label = 导入到公众号编辑器', ui.aria === '导入到公众号编辑器', String(ui.aria));
  check('按钮初始可点', ui.disabled === false, String(ui.disabled));
  check('状态行初始隐藏', ui.statusHidden === true, String(ui.statusHidden));

  // ── ② 点击 → 新编辑器页 → 正文落进 ProseMirror ────────────
  const beforeIds = await H.snapshotEditorIds(browser);
  await previewPage.evaluate(() => {
    const host = document.getElementById('pubkit-page-bridge-host');
    host.shadowRoot.querySelector('button').click();
  });

  // 飞行态：SW 的往返通常几十毫秒，这里只记录不断言（单测已钉死禁用/恢复）。
  const flying = await readBridgeUi(previewPage);
  console.log('  flying: ' + JSON.stringify(flying));

  const fresh = await H.waitForFreshEditorPage(browser, beforeIds, 30000);
  check('点击后 SW 新开了编辑器标签页', !!fresh);

  if (fresh) {
    const state = await H.waitForEditor(fresh, { contains: BODY_MARKER, timeoutMs: 40000 });
    console.log('  editor: ' + JSON.stringify(state && {
      pmLen: state.pmLen,
      title: state.title,
      hasMarker: state.html.indexOf(BODY_MARKER) >= 0,
      hasPvComment: state.html.indexOf('pv-body') >= 0,
    }));
    check('正文落进新编辑器 ProseMirror', !!state && state.pmLen > 0
      && state.html.indexOf(BODY_MARKER) >= 0, state ? String(state.pmLen) : 'null');
    check('正文里没有 pv-body 标记残留', !!state && state.html.indexOf('pv-body') < 0,
      state ? state.html.slice(0, 200) : 'null');
    check('标题写进编辑器', !!state && state.title === PREVIEW_TITLE,
      state ? JSON.stringify(state.title) : 'null');

    const editorUi = await fresh.evaluate(() => ({
      bridge: !!document.getElementById('pubkit-page-bridge-host'),
      pv: !!document.getElementById('pv-preview')
    }));
    check('编辑器页不挂网页按钮（检测只看预览结构）', editorUi.bridge === false,
      JSON.stringify(editorUi));

    // ── ②b 自动存草稿：点「保存为草稿」一次，别的一个都不碰 ──
    const clicks = await H.waitForSaveDraftClicks(fresh, 1, { timeoutMs: 20000 });
    console.log('  saveDraft: ' + JSON.stringify(clicks));
    check('正文注入后自动点了「保存为草稿」', !!clicks && clicks.saved === 1,
      JSON.stringify(clicks));
    check('「保存为草稿」点了之后页面有反应（按钮被置灰）',
      !!clicks && clicks.saveDisabled === true, JSON.stringify(clicks));
    check('没有点「预览」', !!clicks && clicks.preview === 0, JSON.stringify(clicks));
    check('没有点「发表」', !!clicks && clicks.publish === 0, JSON.stringify(clicks));

    // 再等 3 秒（content.js 点完只观察 1.5 秒）：SPA 重渲染、重复消息、
    // 定时器都不能让它再点一次。
    await H.sleep(3000);
    const again = await H.readSaveDraftClicks(fresh);
    console.log('  saveDraft(3s later): ' + JSON.stringify(again));
    check('等 3 秒后仍然只点过一次「保存为草稿」', !!again && again.saved === 1,
      JSON.stringify(again));
    check('等 3 秒后「发表」依旧是 0 次', !!again && again.publish === 0,
      JSON.stringify(again));
  }

  const status = await waitForBridgeStatus(previewPage, '已发送', 15000);
  console.log('  status: ' + JSON.stringify(status));
  check('状态行显示发送成功', status.ok === true && status.kind === 'ok', JSON.stringify(status));
  check('响应后按钮重新可点', status.disabled === false, String(status.disabled));
  check('预览页没有被导航或关闭',
    !previewPage.isClosed() && (previewPage.url() || '').indexOf('preview.html') >= 0,
    previewPage.isClosed() ? 'closed' : previewPage.url());
  check('预览页无脚本异常', pageErrors.length === 0, pageErrors.join(' | '));

  // ── ③ 保守性：普通网页 / 半套结构都不注入 ─────────────────
  const ordinary = await browser.newPage();
  await ordinary.goto('https://' + HOST + '/ordinary.html', { waitUntil: 'load' });
  await H.sleep(1500);
  const ordinaryUi = await ordinary.evaluate(() => ({
    host: !!document.getElementById('pubkit-page-bridge-host'),
    marker: (document.body.textContent || '').indexOf('verify21-ordinary-page') >= 0
  }));
  console.log('  ordinary: ' + JSON.stringify(ordinaryUi));
  check('普通网页不注入按钮', ordinaryUi.host === false && ordinaryUi.marker === true,
    JSON.stringify(ordinaryUi));

  const half = await browser.newPage();
  await half.goto('https://' + HOST + '/half-preview.html', { waitUntil: 'load' });
  await H.sleep(1500);
  const halfUi = await half.evaluate(() => ({
    host: !!document.getElementById('pubkit-page-bridge-host'),
    preview: !!document.getElementById('pv-preview'),
    zoomInner: !!document.getElementById('pv-zoom-inner')
  }));
  console.log('  half-preview: ' + JSON.stringify(halfUi));
  check('只有 #pv-preview、没有 #pv-zoom-inner 时不注入',
    halfUi.host === false && halfUi.preview === true && halfUi.zoomInner === false,
    JSON.stringify(halfUi));

  // ── ④ 普通导入（槽里没有 saveDraft）一次都不点保存 ─────────
  //
  // 为什么另开一个编辑器页：上面那个页的「保存为草稿」已经被点过一次了，
  // 在它上面再断言只能写 saved===1（没涨），读起来像「又点了一次」。
  // 换一个从没收到过 saveDraft 的页，期望值是干净的 0。
  //
  // 为什么用隔离世界直接写槽，而不是再走一遍网页按钮：网页按钮那条
  // （bridge.js）把 saveDraft:true 写死在 payload 里，**没法用它测「不带」**。
  // 这里以 content script 的身份写一份形状与 SW 一致、但没有 saveDraft 的
  // 产物槽（带 targetTabId，所以只有这一个页会消费），走的还是同一条
  // 「storage.onChanged → 队列 → 注入」真实路径，只是入口换成普通导入。
  const plainPage = await browser.newPage();
  const plainErrors = [];
  plainPage.on('pageerror', e => plainErrors.push('plain pageerror: ' + e.message));
  // 先挂 CDP 再导航：隔离世界在页面加载那一刻才创建，见 attachIsolatedRealm。
  const plainRealm = await attachIsolatedRealm(plainPage);
  await plainPage.goto(H.editorUrl(), { waitUntil: 'domcontentloaded' });
  await plainPage.waitForFunction(
    () => !!document.querySelector('.ProseMirror'), { timeout: 30000 });

  const plainTabId = await realmEval(plainRealm,
    "new Promise(function(res){try{chrome.runtime.sendMessage({type:'whoAmI'},function(r){res(r&&r.tabId)})}catch(e){res(null)}})",
    15000);
  console.log('  plain tabId: ' + JSON.stringify(plainTabId));
  check('拿到了普通导入页的 tabId', typeof plainTabId === 'number', String(plainTabId));

  if (typeof plainTabId === 'number') {
    const wrote = await realmEval(plainRealm,
      "new Promise(function(res){try{var o={};o['mp_injector_pending:'+" + plainTabId + "]="
      + "{html:" + JSON.stringify('<p>' + PLAIN_MARKER + '</p>')
      + ",title:'',autoInject:true,draft:false,targetTabId:" + plainTabId
      + ",writtenAt:Date.now()};chrome.storage.local.set(o,function(){res('ok')})"
      + "}catch(e){res('threw:'+e.message)}})",
      15000);
    console.log('  plain write: ' + JSON.stringify(wrote));
    check('普通导入的产物槽写进去了', wrote === 'ok', String(wrote));

    const plainState = await H.waitForEditorMarker(plainPage, PLAIN_MARKER, { timeoutMs: 40000 });
    check('普通导入的正文落进编辑器', !!plainState && plainState.ok === true,
      JSON.stringify(plainState && plainState.ok));

    await H.sleep(2500);   // 越过 maybeSaveDraft 的 1.5s 观察窗口
    const plainClicks = await H.readSaveDraftClicks(plainPage);
    console.log('  plain saveDraft: ' + JSON.stringify(plainClicks));
    check('没有 saveDraft 的导入不点「保存为草稿」',
      !!plainClicks && plainClicks.saved === 0, JSON.stringify(plainClicks));
    check('没有 saveDraft 的导入也不点「发表」',
      !!plainClicks && plainClicks.publish === 0, JSON.stringify(plainClicks));
    check('普通导入页无脚本异常', plainErrors.length === 0, plainErrors.join(' | '));
  }

  console.log('');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
}

main()
  .then(async () => {
    await cleanup();
    process.exit(fail ? 1 : 0);
  })
  .catch(async (e) => {
    console.error('FATAL', e);
    await cleanup();
    process.exit(2);
  });
