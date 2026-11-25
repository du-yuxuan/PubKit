// verify24 — 三平台入口（bridge / popup）的**平台选择**路径 E2E。
//
// 被测链路：
//   ① Skill 预览产物页 → bridge.js 的平台选择器（微信 / 小红书 / X）
//      → 按所选平台发消息 → SW 打开发布页 → 状态行显示「已发送」
//   ② 扩展弹窗 → 平台选择器 → 「打开发布页」按所选平台开页
//      → 拖入裸 HTML 时按所选平台路由（platform 随 payload 走）
//
// 为什么必须真机 E2E：
//   · content_scripts / 扩展页的行为只有浏览器认（jsdom 测不了「页面一打开
//     选择器就在」与「SW 真的按 platform 开了哪个页」）；
//   · 「点一下 → SW → chrome.tabs.create → 开的是**哪个平台**的发布页」跨了
//     三个进程边界，任何一环以为对上了都只有真浏览器能暴露。
//
// **不碰真实平台**：三个域名（mp.weixin.qq.com / creator.xiaohongshu.com / x.com）
// 全部用 --host-resolver-rules 指到本地 HTTPS 假服务器，不登录、不发布、
// 不访问真实微信。
//
// 本 suite 只覆盖**平台选择**这一层；公众号那侧的正文注入与自动存草稿由
// verify21.js 覆盖（那里的默认平台仍是公众号）。
const puppeteer = require('puppeteer');
const path = require('path');
const https = require('https');
const fs = require('fs');
const H = require('./lib/fresh-editor.js');

const EXT = path.join(__dirname, '..', '..', 'plugin');
const SKILL = path.join(__dirname, '..', '..', 'skill', 'mp-wechat-layout');
const CERT_DIR = path.join(__dirname, 'certs');
const HOST = 'mp.weixin.qq.com';
const XHS_HOST = 'creator.xiaohongshu.com';
const X_HOST = 'x.com';
const TOKEN = 'verify24-test-token';
const PREVIEW_TITLE = 'verify24 预览标题';
const BODY_MARKER = 'verify24-body-marker';

// 真实渲染层：预览页骨架必须与 skill 产物完全一致（与 verify21 同款理由）。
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

// 假发布页：小红书 / X 的落地页。页面上放一个标记，用来确认「开的确实是
// 那个平台的发布页」，而不是又开了一个公众号编辑器。
function publishHtml(host) {
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>'
    + host + ' 发布页</title></head><body><h1 id="fake-publish-host">'
    + host + '</h1><p>verify24 假发布页</p></body></html>';
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}

// 读 bridge 的 UI 状态（Shadow DOM 里���按钮 + 平台选择器 + 状态行）。
function readBridgeUi(page) {
  return page.evaluate(() => {
    const host = document.getElementById('pubkit-page-bridge-host');
    const root = host && host.shadowRoot;
    const btn = root ? root.querySelector('button') : null;
    const status = root ? root.querySelector('.pk-status') : null;
    const pb = root ? Array.from(root.querySelectorAll('.pk-platform')) : [];
    return {
      host: !!host,
      mainText: btn ? (btn.textContent || '').trim() : null,
      mainAria: btn ? btn.getAttribute('aria-label') : null,
      platforms: pb.map((b) => ({
        id: b.getAttribute('data-platform'),
        label: (b.textContent || '').trim(),
        pressed: b.getAttribute('aria-pressed')
      })),
      statusText: status ? (status.textContent || '').trim() : '',
      statusKind: status ? status.getAttribute('data-kind') : null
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
        disabled: btn ? !!btn.disabled : null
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

// 全部标签页的 id 快照（用来做「差集 = 新开的那个」）。
async function snapshotAllIds(browser) {
  const ids = new Set();
  for (const p of await browser.pages()) ids.add(H.pageId(p));
  return ids;
}

// 等一个**新开的**、URL 里带指定片段的标签页。
//
// 为什么不用 fresh-editor.js 的 waitForFreshEditorPage：那个只认 appmsg_edit
// 页，这里要等的是小红书 / X 的发布页。
async function waitForNewPage(browser, beforeIds, urlPart, timeoutMs) {
  const t0 = Date.now();
  const limit = timeoutMs || 20000;
  while (Date.now() - t0 < limit) {
    await H.sleep(300);
    const pages = await browser.pages();
    for (const p of pages) {
      const id = H.pageId(p);
      if (beforeIds.has(id)) continue;
      let url = '';
      try { url = p.url() || ''; } catch (e) { continue; }   // 页正被关闭时会抛
      if (url.indexOf(urlPart) >= 0) return p;
    }
  }
  return null;
}

// 关掉一个标签页并等它从浏览器里消失。
//
// 为什么要等：popup 的「打开发布页」对小红书/X 是**先查已有页、有就聚焦**，
// 上一段刚关的页若还在 tabs 列表里，就会命中「已有」分支而不开新页——断言会
// 因为「没等到新页」假红。
async function closeAndSettle(page) {
  if (!page) return;
  const id = H.pageId(page);
  try { await page.close(); } catch (e) { return; }
  for (let i = 0; i < 30; i++) {
    await H.sleep(100);
    const pages = await browser.pages();
    if (!pages.some(p => H.pageId(p) === id)) return;
  }
}

// 读假发布页上的域名标记（确认开的确实是那个平台的发布页）。
function readFakeHost(page) {
  return page.evaluate(() => {
    const el = document.getElementById('fake-publish-host');
    return el ? el.textContent : null;
  });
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
    const host = String(req.headers.host || '').split(':')[0];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    // 小红书 / X 的假发布页
    if (host === XHS_HOST || host === X_HOST) { res.end(publishHtml(host)); return; }
    // 公众号编辑器页（verify21 同款：带假 JSAPI 桩）
    if (url.indexOf('appmsg_edit') >= 0) { res.end(H.editorHtml()); return; }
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
      // 三个域名全指到本地假服务器：不登录、不发布、不访问真实平台。
      '--host-resolver-rules=MAP ' + HOST + ' 127.0.0.1:' + port
      + ', MAP ' + XHS_HOST + ' 127.0.0.1:' + port
      + ', MAP ' + X_HOST + ' 127.0.0.1:' + port
    ],
    protocolTimeout: 180000
  });

  // ── ① 预览页：平台选择器自动出现 ────────────────────────────
  const previewPage = await browser.newPage();
  const pageErrors = [];
  previewPage.on('pageerror', e => pageErrors.push('preview pageerror: ' + e.message));
  await previewPage.goto('https://' + HOST + '/preview.html?token=' + TOKEN,
    { waitUntil: 'load' });

  await previewPage.waitForFunction(() => {
    const host = document.getElementById('pubkit-page-bridge-host');
    const root = host && host.shadowRoot;
    return !!(root && root.querySelector('.pk-platform'));
  }, { timeout: 30000 });

  let ui = await readBridgeUi(previewPage);
  console.log('  ' + JSON.stringify(ui));
  check('预览页自动出现 bridge host', ui.host === true, JSON.stringify(ui));
  check('平台选择器有三个平台', ui.platforms.length, 3);
  check('平台 id 依次是 wechat/xhs/x', ui.platforms.map(p => p.id).join(','), 'wechat,xhs,x');
  check('平台标签逐字一致', ui.platforms.map(p => p.label).join(','), '微信,小红书,X');
  check('默认选中微信', ui.platforms[0].pressed, 'true');
  check('默认未选中小红书', ui.platforms[1].pressed, 'false');
  check('默认未选中 X', ui.platforms[2].pressed, 'false');
  check('默认主按钮文案 = 导入到公众号编辑器（既有契约不动）',
    ui.mainText, '导入到公众号编辑器');

  // ── ② 选小红书 → 发消息 → 开小红书发布页 ────────────────────
  await previewPage.evaluate(() => {
    const root = document.getElementById('pubkit-page-bridge-host').shadowRoot;
    root.querySelector('.pk-platform[data-platform="xhs"]').click();
  });
  ui = await readBridgeUi(previewPage);
  check('切到小红书后主按钮文案变了', ui.mainText, '导入到小红书发布页');
  check('切到小红书后选中态跟着走', ui.platforms[1].pressed, 'true');
  check('切到小红书后微信不再是选中态', ui.platforms[0].pressed, 'false');

  let before = await snapshotAllIds(browser);
  await previewPage.evaluate(() => {
    const root = document.getElementById('pubkit-page-bridge-host').shadowRoot;
    root.querySelector('button').click();
  });
  const xhsPage = await waitForNewPage(browser, before, XHS_HOST, 25000);
  check('点「导入到小红书发布页」开的是小红书发布页', !!xhsPage,
    xhsPage ? xhsPage.url() : '没等到新标签页');
  if (xhsPage) {
    const host = await readFakeHost(xhsPage);
    check('打开的确实是小红书发布页', host === XHS_HOST, String(host));
    await closeAndSettle(xhsPage);
  }
  let status = await waitForBridgeStatus(previewPage, '已发送', 15000);
  console.log('  status(xhs): ' + JSON.stringify(status));
  check('小红书状态行显示发送成功', status.ok === true && status.kind === 'ok',
    JSON.stringify(status));
  check('状态文案点名平台', status.text.indexOf('小红书') >= 0, String(status.text));

  // ── ③ 选 X → 开 X 发布页 ────────────────────────────────────
  await previewPage.evaluate(() => {
    const root = document.getElementById('pubkit-page-bridge-host').shadowRoot;
    root.querySelector('.pk-platform[data-platform="x"]').click();
  });
  ui = await readBridgeUi(previewPage);
  check('切到 X 后主按钮文案', ui.mainText, '导入到 X 发布页');

  before = await snapshotAllIds(browser);
  await previewPage.evaluate(() => {
    const root = document.getElementById('pubkit-page-bridge-host').shadowRoot;
    root.querySelector('button').click();
  });
  const xPage = await waitForNewPage(browser, before, X_HOST, 25000);
  check('点「导入到 X 发布页」开的是 X 发布页', !!xPage,
    xPage ? xPage.url() : '没等到新标签页');
  if (xPage) {
    const host = await readFakeHost(xPage);
    check('打开的确实是 X 发布页', host === X_HOST, String(host));
    await closeAndSettle(xPage);
  }
  status = await waitForBridgeStatus(previewPage, '已发送', 15000);
  check('X 状态行显示发送成功', status.ok === true && status.kind === 'ok',
    JSON.stringify(status));

  // ── ④ 切回微信：仍然走公众号编辑器（既有路径没被改坏）────────
  await previewPage.evaluate(() => {
    const root = document.getElementById('pubkit-page-bridge-host').shadowRoot;
    root.querySelector('.pk-platform[data-platform="wechat"]').click();
  });
  ui = await readBridgeUi(previewPage);
  check('切回微信后主按钮文案复原', ui.mainText, '导入到公众号编辑器');

  before = await snapshotAllIds(browser);
  await previewPage.evaluate(() => {
    const root = document.getElementById('pubkit-page-bridge-host').shadowRoot;
    root.querySelector('button').click();
  });
  const wxPage = await waitForNewPage(browser, before, 'appmsg_edit', 25000);
  check('切回微信后开的是公众号编辑器页', !!wxPage,
    wxPage ? wxPage.url() : '没等到新标签页');
  if (wxPage) {
    // 编辑器页 URL 必须带 token：真机上少了它微信会跳「请重新登录」，
    // 正文区永远不渲染（verify21 同款断言）。
    check('编辑器页 URL 带 token',
      /[?&]token=/.test(wxPage.url() || ''), wxPage.url());
    await closeAndSettle(wxPage);
  }
  status = await waitForBridgeStatus(previewPage, '已发送', 15000);
  check('微信状态行显示发送成功', status.ok === true && status.kind === 'ok',
    JSON.stringify(status));
  check('预览页没有被导航或关闭',
    !previewPage.isClosed() && (previewPage.url() || '').indexOf('preview.html') >= 0,
    previewPage.isClosed() ? 'closed' : previewPage.url());
  check('预览页无脚本异常', pageErrors.length === 0, pageErrors.join(' | '));

  // ── ⑤ 扩展弹窗：平台选择器 + 打开发布页 + 拖拽按平台路由 ────
  const swTarget = browser.targets().find(t => t.type() === 'service_worker'
    && (t.url() || '').indexOf('chrome-extension://') === 0);
  const extId = swTarget ? ((swTarget.url().match(/^chrome-extension:\/\/([a-p]+)\//) || [])[1]) : null;
  check('拿得到扩展 id（用来打开 popup 页）', !!extId, String(extId));

  if (extId) {
    const popup = await browser.newPage();
    const popupErrors = [];
    popup.on('pageerror', e => popupErrors.push('popup pageerror: ' + e.message));
    await popup.goto('chrome-extension://' + extId + '/popup/popup.html',
      { waitUntil: 'load' });
    await H.sleep(600);

    const readPicker = () => popup.evaluate(() => ({
      platforms: Array.from(document.querySelectorAll('.mpi-platform')).map(b => ({
        id: b.getAttribute('data-platform'),
        label: (b.textContent || '').trim(),
        pressed: b.getAttribute('aria-pressed')
      })),
      hint: (document.getElementById('mpi-platforms-hint') || {}).textContent || '',
      openDesc: (document.getElementById('mpi-open-editor-desc') || {}).textContent || '',
      openBtn: (document.getElementById('openEditorBtn') || {}).textContent || ''
    }));

    let picker = await readPicker();
    console.log('  popup: ' + JSON.stringify(picker));
    check('popup 里有三个平台按钮', picker.platforms.length, 3);
    check('popup 平台 id 依次是 wechat/xhs/x',
      picker.platforms.map(p => p.id).join(','), 'wechat,xhs,x');
    check('popup 默认选中微信', picker.platforms[0].pressed, 'true');
    check('popup 默认未选中小红书', picker.platforms[1].pressed, 'false');
    check('popup 默认未选中 X', picker.platforms[2].pressed, 'false');
    check('popup 的「打开发布页」按钮存在', picker.openBtn.indexOf('打开发布页') >= 0,
      picker.openBtn);

    // 切到小红书：提示文案跟着变
    await popup.evaluate(() => {
      document.querySelector('.mpi-platform[data-platform="xhs"]').click();
    });
    picker = await readPicker();
    check('popup 切到小红书后选中态跟着走', picker.platforms[1].pressed, 'true');
    check('popup 切到小红书后微信不再是选中态', picker.platforms[0].pressed, 'false');
    check('popup 提示文案点名小红书', picker.hint.indexOf('小红书') >= 0, picker.hint);
    check('popup 按钮说明点名小红书', picker.openDesc.indexOf('小红书') >= 0, picker.openDesc);

    // 「打开发布页」按所选平台开页
    before = await snapshotAllIds(browser);
    await popup.evaluate(() => document.getElementById('openEditorBtn').click());
    const popupXhs = await waitForNewPage(browser, before, XHS_HOST, 25000);
    check('popup「打开发布页」开的是小红书发布页', !!popupXhs,
      popupXhs ? popupXhs.url() : '没等到新标签页');
    if (popupXhs) {
      const host = await readFakeHost(popupXhs);
      check('popup 打开的确实是小红书发布页', host === XHS_HOST, String(host));
      await closeAndSettle(popupXhs);
    }

    // 拖入裸 HTML：按所选平台路由（platform 随 payload 走）
    before = await snapshotAllIds(browser);
    await popup.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['<p>verify24 拖拽正文</p>'], 'verify24.html',
        { type: 'text/html' }));
      const ev = new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: dt
      });
      document.getElementById('mpi-drop-zone').dispatchEvent(ev);
    });
    const dropped = await waitForNewPage(browser, before, XHS_HOST, 25000);
    check('拖入裸 HTML 按所选平台开页（小红书）', !!dropped,
      dropped ? dropped.url() : '没等到新标签页');
    if (dropped) {
      const host = await readFakeHost(dropped);
      check('拖拽打开的确实是小红书发布页', host === XHS_HOST, String(host));
      await closeAndSettle(dropped);
    }
    const dropStatus = await popup.evaluate(() => {
      const el = document.getElementById('mpi-drop-status');
      return el ? (el.textContent || '').trim() : '';
    });
    console.log('  dropStatus: ' + JSON.stringify(dropStatus));
    check('拖拽回执点名平台', dropStatus.indexOf('小红书') >= 0, dropStatus);
    check('popup 页无脚本异常', popupErrors.length === 0, popupErrors.join(' | '));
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
