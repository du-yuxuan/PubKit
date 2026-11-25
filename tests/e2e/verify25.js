// verify25 — 第三方网页调起入口（externally_connectable → onMessageExternal）E2E。
//
// 被测链路（不碰真实平台、不登录、不发布）：
//   本地 HTTPS 假服务器上的一个**普通网页**
//     → chrome.runtime.sendMessage(<扩展 ID>, {type:'pubkit:deliver', payload})
//     → SW 的 onMessageExternal → 运行时白名单闸门 → handleDraft（与 native
//       messaging 的 draft 帧**同一条路由**）→ 打开发布页 → 内容脚本自动填入
//
// 为什么必须真机 E2E：
//   · `externally_connectable.matches` 只有浏览器认——jsdom 里没有「网页给扩展
//     发消息」这回事，单测只能打监听器函数，证明不了消息真的到得了；
//   · 白名单的绕过用例（`https://evil.com/?x=example.com` 这类）只有在**真实
//     origin** 上才验得到意义：单测传的是字符串，真机传的是浏览器算出来的
//     sender.origin，两者不是同一个东西；
//   · 「只填不发」红线要在**真的发布页**上数发布按钮点击次数。
//
// 域名规划（全部 --host-resolver-rules 指到 127.0.0.1，不访问真实站点）：
//   TOOL_HOST   = tool.example.com     白名单精确 origin 用例
//   WILD_HOST   = a.example.com        *.example.com 通配用例
//   EVIL_HOST   = evil.com             通配的反向用例（含 ?x= 与 # 两个变体）
//   SUFFIX_HOST = example.com.evil.com 整段后缀匹配的反向用例
//   XHS_HOST    = creator.xiaohongshu.com  稿件真正落地的小红书发布页
const puppeteer = require('puppeteer');
const path = require('path');
const https = require('https');
const fs = require('fs');

const EXT = path.join(__dirname, '..', '..', 'plugin');
const CERT_DIR = path.join(__dirname, 'certs');
const TOOL_HOST = 'tool.example.com';
const WILD_HOST = 'a.example.com';
const EVIL_HOST = 'evil.com';
const SUFFIX_HOST = 'example.com.evil.com';
const XHS_HOST = 'creator.xiaohongshu.com';

// 白名单的 storage 键（与 service-worker.js 的 EXTERNAL_ORIGINS_KEY 同值）。
// 这里写字面量而不是去 SW 里抽：抽常量要靠括号配对/正则，而这个键名在
// t_sw_import.js 里已经被「白名单命中 → 路由成功」那条链路间接钉住了。
const ORIGINS_KEY = 'pubkitExternalOrigins';

// 假「第三方网页工具」页：一个按钮，点下去就用 chrome.runtime.sendMessage
// 直接调起扩展（不走 bridge.js——bridge 是扩展自己注入的 UI，这里是网页
// 脚本主动调起，正是本入口要覆盖的场景）。
//
// 页面上还放一个发布按钮 + 计数器：本 suite 的红线断言要的是「这个页面
// 一次都没被点什么」，而这个页面自己也有按钮，正好证明外部入口连**自己
// 页面里的按钮**都不碰。
function toolHtml(host) {
  return [
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + host + ' 工具页</title>',
    '<style>body{margin:0;font-family:system-ui,sans-serif;padding:16px}',
    '#tool-publish{cursor:pointer}</style></head><body>',
    '<h1>第三方网页工具</h1>',
    '<p id="tool-origin-marker">' + host + '</p>',
    '<button id="tool-send" type="button">投递给 PubKit</button>',
    '<button id="tool-publish" type="button">本站的发布</button>',
    '<pre id="tool-result"></pre>',
    '<script>',
    '  window.__publishClicks = 0;',
    '  document.getElementById("tool-publish").addEventListener("click", function () {',
    '    window.__publishClicks++;',
    '  });',
    '  window.__sendToPubkit = function (msg) {',
    '    return new Promise(function (resolve) {',
    '      chrome.runtime.sendMessage(EXT_ID, msg, function (resp) {',
    '        var e = chrome.runtime.lastError;',
    '        resolve({ resp: resp || null, lastError: e ? e.message : null });',
    '      });',
    '    });',
    '  };',
    '</script>',
    '</body></html>'
  ].join('\n');
}

// 小红书假发布页：照 verify23 的真机形状写（渐进披露 + 带计数器的发布按钮）。
// 稿件要真的落到这里，红线断言才能在这个页面上数。
function xhsHtml() {
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>小红书创作中心</title>',
    '<style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8fa}',
    '#pubkit-body{min-height:180px;white-space:pre-wrap;background:#fff;border:1px solid #eee;padding:8px}',
    '.upload-area{margin:12px 0}.upload-preview-list img{width:40px;height:40px;object-fit:cover;margin-right:4px}',
    '</style></head><body>',
    '<div class="publish-root">',
    '  <div class="upload-area">',
    '    <p>上传图片，或写文字生成图片</p>',
    '    <input id="pubkit-file" type="file" accept=".jpg,.jpeg,.png,.webp" multiple>',
    '    <div id="pubkit-preview-list" class="upload-preview-list"></div>',
    '  </div>',
    '  <div id="pubkit-form" hidden></div>',
    '</div>',
    '<script>',
    '  window.__publishClicks = 0;',
    '  function bodyEl() { return document.getElementById("pubkit-body"); }',
    '  function suggestEl() { return document.getElementById("pubkit-suggest"); }',
    '  function publishEl() { return document.getElementById("pubkit-publish"); }',
    '  function renderForm() {',
    '    var host = document.getElementById("pubkit-form");',
    '    if (!host || host.getAttribute("data-rendered") === "1") return;',
    '    host.setAttribute("data-rendered", "1");',
    '    host.innerHTML = "<input id=\\"pubkit-title\\" class=\\"d-text\\" type=\\"text\\" placeholder=\\"填写标题\\" maxlength=\\"20\\">"',
    '      + "<div id=\\"pubkit-body\\" class=\\"ql-editor\\" contenteditable=\\"true\\"></div>"',
    '      + "<div id=\\"pubkit-suggest\\" class=\\"suggest-list\\" hidden><ul></ul></div>"',
    '      + "<button id=\\"pubkit-publish\\" type=\\"button\\">发布</button>";',
    '    host.hidden = false;',
    '  }',
    // 话题联想 + 真机形状的原子节点（与 verify23 的假页同一套；2026-11-22 复核后
    // content-xhs.js 只认 `a.tiptap-topic[data-topic]`，纯文本 #tag 不算话题）。
    // 没有这段，带 tags 的稿件会被实现正确地判成「话题未落成」→ 面板填入失败，
    // 连带 ⑥ 的去重台账与 ⑦ 的 autoInject 断言一起红——那是夹具缺形状，不是实现问题。
    '  function refreshSuggest() {',
    '    var body = bodyEl(), suggest = suggestEl();',
    '    if (!body || !suggest) return;',
    '    var list = suggest.querySelector("ul");',
    '    var t = body.textContent || "";',
    '    var m = /#([^\\s#]+)$/.exec(t);',
    '    if (list) list.innerHTML = "";',
    '    if (!m) { suggest.hidden = true; return; }',
    '    var li = document.createElement("li");',
    '    li.setAttribute("role", "option");',
    '    li.setAttribute("data-tag", m[1]);',
    '    li.textContent = m[1];',
    '    if (list) list.appendChild(li);',
    '    suggest.hidden = false;',
    '  }',
    '  document.addEventListener("input", function (e) {',
    '    if (e.target === bodyEl()) refreshSuggest();',
    '  });',
    '  document.addEventListener("click", function (e) {',
    '    var t = e.target;',
    '    if (!t || !t.closest) return;',
    '    var li = t.closest("#pubkit-suggest li");',
    '    if (li) {',
    '      var body = bodyEl(), suggest = suggestEl();',
    '      if (!body || !suggest) return;',
    '      var tag = li.getAttribute("data-tag") || li.textContent.trim();',
    '      var txt = body.textContent || "";',
    '      var m = /#([^\\s#]+)$/.exec(txt);',
    '      if (m) {',
    '        body.textContent = txt.slice(0, txt.length - m[0].length);',
    '        var chip = document.createElement("a");',
    '        chip.className = "tiptap-topic";',
    '        chip.setAttribute("data-topic", JSON.stringify({',
    '          id: "t-" + tag,',
    '          name: tag,',
    '          link: "https://www.xiaohongshu.com/search_result?keyword=" + encodeURIComponent("#" + tag),',
    '          value: tag',
    '        }));',
    '        chip.appendChild(document.createTextNode("#" + tag));',
    '        var hide = document.createElement("span");',
    '        hide.className = "content-hide";',
    '        hide.textContent = "[话题]#";',
    '        chip.appendChild(hide);',
    '        body.appendChild(chip);',
    '        body.appendChild(document.createTextNode(" "));',
    '      }',
    '      suggest.hidden = true;',
    '      body.dispatchEvent(new Event("input", { bubbles: true }));',
    '      return;',
    '    }',
    '    if (t === publishEl()) window.__publishClicks++;',
    '  });',
    '  document.getElementById("pubkit-file").addEventListener("change", function (e) {',
    '    if ((e.target.files || []).length) renderForm();',
    '    var list = document.getElementById("pubkit-preview-list");',
    '    for (var i = 0; i < e.target.files.length; i++) {',
    '      var img = document.createElement("img");',
    '      img.setAttribute("src", "blob:fake/" + i);',
    '      list.appendChild(img);',
    '    }',
    '  });',
    '</script>',
    '</body></html>'
  ].join('\n');
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ('  >> ' + extra) : '')); }
}
function checkTrue(name, cond, extra) { check(name, !!cond, extra); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── 隔离世界 ──────────────────────────────────────────────
// 网页脚本在主世界；白名单的写入/读取要用扩展的身份（隔离世界里的
// chrome.storage.local）——与 verify23 写产物槽同一个办法。
async function attachIsolatedRealm(page) {
  const cdp = await page.createCDPSession();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const contexts = new Map();
  cdp.on('Runtime.executionContextCreated', e => contexts.set(e.context.id, e.context));
  cdp.on('Runtime.executionContextDestroyed', e => contexts.delete(e.executionContextId));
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
  return { cdp, find };
}

async function realmEval(realm, expression, timeoutMs) {
  const limit = Date.now() + (timeoutMs || 15000);
  let ctxId = realm.find();
  while (ctxId === null && Date.now() < limit) {
    await sleep(100);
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

// 以扩展身份读写白名单 / 读 storage 全貌。
async function setOrigins(realm, list) {
  return await realmEval(realm,
    'new Promise(function(res){try{var o={};o[' + JSON.stringify(ORIGINS_KEY) + ']='
    + JSON.stringify(list) +
    ';chrome.storage.local.set(o,function(){res("ok")})}catch(e){res("threw:"+e.message)}})',
    15000);
}

// 读扩展的 storage.local 全貌（用来断言「被拒的请求什么都没留下」）。
async function readAllStorage(realm) {
  return await realmEval(realm,
    'new Promise(function(res){try{chrome.storage.local.get(null,function(o){res(o||{})})}catch(e){res({__error:String(e&&e.message)})}})',
    15000);
}

// 扩展 ID：SW 的 target URL 就是 chrome-extension://<id>/…
// SW target 不保证 launch 完就在（MV3 的 SW 是懒启动的），所以轮询等它。
async function extensionId(browser, timeoutMs) {
  const limit = Date.now() + (timeoutMs || 30000);
  while (Date.now() < limit) {
    const sw = browser.targets().find(t => t.type() === 'service_worker'
      && (t.url() || '').indexOf('chrome-extension://') === 0);
    if (sw) {
      const m = /^chrome-extension:\/\/([a-p]+)\//.exec(sw.url() || '');
      if (m) return m[1];
    }
    await sleep(200);
  }
  return null;
}

// 打开一个第三方网页（主世界）+ 挂上隔离世界，并把扩展 ID 注入页面。
async function openToolPage(browser, url, extId) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  const realm = await attachIsolatedRealm(page);
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate((id) => { window.EXT_ID = id; }, extId);
  return { page, realm, errors };
}

// 从网页主世界发一条外部消息（这就是第三方接入方真正会写的那三行）。
async function sendFromPage(page, msg) {
  return await page.evaluate((m) => window.__sendToPubkit(m), msg);
}

// 等 SW 开出一个新标签页（按 URL 特征找），返回那个 page。
async function waitForNewPage(browser, beforeIds, urlPart, timeoutMs) {
  const limit = Date.now() + (timeoutMs || 25000);
  while (Date.now() < limit) {
    const pages = await browser.pages();
    for (const p of pages) {
      let id = null;
      try { id = p.target()._targetId; } catch (e) { id = null; }
      if (beforeIds.indexOf(id) >= 0) continue;
      if ((p.url() || '').indexOf(urlPart) >= 0) return p;
    }
    await sleep(200);
  }
  return null;
}

async function snapshotAllIds(browser) {
  const pages = await browser.pages();
  const ids = [];
  for (const p of pages) {
    try { ids.push(p.target()._targetId); } catch (e) {}
  }
  return ids;
}

async function closeAndSettle(page) {
  if (!page) return;
  try { await page.close(); } catch (e) {}
  await sleep(400);
}

// 小红书发布页的面板状态（与 verify23 的 readPanel 同款读取）。
async function readPanel(page) {
  return await page.evaluate(() => {
    const root = document.getElementById('pubkit-platform-root');
    const status = root ? root.querySelector('[data-pubkit-status]') : null;
    const detail = root ? root.querySelector('[data-pubkit-detail]') : null;
    return {
      hasRoot: !!root,
      state: root ? root.getAttribute('data-pubkit-state') : null,
      platform: root ? root.getAttribute('data-pubkit-platform') : null,
      status: status ? (status.textContent || '').trim() : '',
      detail: detail ? (detail.textContent || '').trim() : ''
    };
  });
}

async function readPage(page) {
  return await page.evaluate(() => {
    const title = document.getElementById('pubkit-title');
    const body = document.getElementById('pubkit-body');
    return {
      title: title ? title.value : null,
      bodyText: body ? (body.innerText || body.textContent || '') : null,
      previews: document.querySelectorAll('#pubkit-preview-list img').length,
      publishClicks: window.__publishClicks || 0,
      hasEditor: !!body,
      hasTitleBox: !!title
    };
  });
}

async function waitPanel(page, predicate, timeoutMs) {
  const limit = Date.now() + (timeoutMs || 40000);
  let last = null;
  while (Date.now() < limit) {
    last = await readPanel(page);
    if (predicate(last)) return last;
    await sleep(200);
  }
  return last;
}

// 一篇最小可用的 v2 稿件（小红书：要图片才会渐进披露出表单，所以带一张
// 假服务器上的 1x1 PNG）。
function draftPayload(overrides) {
  return Object.assign({
    version: 2,
    platform: 'xhs',
    id: 'ext-e2e-1',
    title: '外部入口标题',
    html: '<p>外部入口正文第一段</p><p>第二段</p>',
    cover: null,
    images: [{ url: 'https://' + XHS_HOST + '/img/one.png' }],
    tags: ['外部入口']
  }, overrides || {});
}

// 1×1 PNG（当假图片用）
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');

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
    const url = (req.url || '/').split('?')[0];
    const host = String(req.headers.host || '').split(':')[0];
    if (url.indexOf('/img/') === 0) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(PNG_1x1);
      return;
    }
    if (host === XHS_HOST) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(xhsHtml());
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(toolHtml(host));
  }).listen(0);
  await new Promise(r => server.once('listening', r));
  const port = server.address().port;

  browser = await puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--no-proxy-server',
      '--disable-extensions-except=' + EXT, '--load-extension=' + EXT,
      '--ignore-certificate-errors',
      // 五个域名全指到本地假服务器：不登录、不发布、不访问真实站点。
      '--host-resolver-rules=MAP ' + TOOL_HOST + ' 127.0.0.1:' + port
      + ', MAP ' + WILD_HOST + ' 127.0.0.1:' + port
      + ', MAP ' + EVIL_HOST + ' 127.0.0.1:' + port
      + ', MAP ' + SUFFIX_HOST + ' 127.0.0.1:' + port
      + ', MAP ' + XHS_HOST + ' 127.0.0.1:' + port
    ],
    protocolTimeout: 180000
  });

  const extId = await extensionId(browser);
  check('拿得到扩展 ID（chrome.runtime.sendMessage 的第一个参数）', !!extId, String(extId));
  if (!extId) {
    console.log('');
    console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
    return;
  }

  // ══════════════════════════════════════════════════════
  // ① 白名单为空 → origin_not_allowed，且什么都没留下
  // ══════════════════════════════════════════════════════
  console.log('--- ① 白名单为空 → 拒绝 ---');
  {
    const { page, realm, errors } = await openToolPage(browser,
      'https://' + TOOL_HOST + '/tool', extId);
    const before = await snapshotAllIds(browser);
    const out = await sendFromPage(page, {
      type: 'pubkit:deliver', payload: draftPayload()
    });
    console.log('  resp: ' + JSON.stringify(out));
    check('①：消息真的到达了扩展（不是端口错误）', !out.lastError, String(out.lastError));
    check('①：ok=false', !!(out.resp && out.resp.ok === false), JSON.stringify(out.resp));
    check('①：code=origin_not_allowed',
      !!(out.resp && out.resp.code === 'origin_not_allowed'), JSON.stringify(out.resp));
    checkTrue('①：detail 说清了要去 popup 加白名单',
      !!(out.resp && /白名单/.test(out.resp.detail || '')), out.resp && out.resp.detail);

    await sleep(2500);
    const store = await readAllStorage(realm);
    const pendingKeys = Object.keys(store).filter(k => k.indexOf('mp_injector_pending') === 0);
    check('①：storage 里没有产物槽', pendingKeys.length === 0, JSON.stringify(pendingKeys));
    check('①：storage 里没有失败台账', !store['mp_injector_failed'], JSON.stringify(store['mp_injector_failed']));
    check('①：storage 里没有稿件台账', !store['mp_injector_seen'], JSON.stringify(store['mp_injector_seen']));
    check('①：没有开出任何新标签页',
      (await snapshotAllIds(browser)).length === before.length,
      before.length + ' → ' + (await snapshotAllIds(browser)).length);
    const st = await page.evaluate(() => window.__publishClicks || 0);
    check('①：工具页自己的发布按钮也没被点（外部入口不碰页面）', st === 0, st);
    check('①：工具页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ② 非 deliver 类型 → bad_message，且不产生任何副作用
  // ══════════════════════════════════════════════════════
  console.log('--- ② 非 deliver 类型 → bad_message ---');
  {
    const { page, realm, errors } = await openToolPage(browser,
      'https://' + TOOL_HOST + '/tool', extId);
    const before = await snapshotAllIds(browser);
    // 先加白名单：证明「类型不对」与「来源不认」是两条独立的拒绝路径，
    // 已授权的来源发错类型一样被拒。
    check('②：先把这个 origin 加进白名单',
      await setOrigins(realm, ['https://' + TOOL_HOST]), 'ok');
    const out = await sendFromPage(page, {
      type: 'pubkit:publish', payload: draftPayload({ id: 'ext-e2e-bad-type' })
    });
    console.log('  resp: ' + JSON.stringify(out));
    check('②：ok=false', !!(out.resp && out.resp.ok === false), JSON.stringify(out.resp));
    check('②：code=bad_message',
      !!(out.resp && out.resp.code === 'bad_message'), JSON.stringify(out.resp));
    checkTrue('②：detail 点名只支持 deliver',
      !!(out.resp && /pubkit:deliver/.test(out.resp.detail || '')), out.resp && out.resp.detail);

    await sleep(2500);
    const store = await readAllStorage(realm);
    const pendingKeys = Object.keys(store).filter(k => k.indexOf('mp_injector_pending') === 0);
    check('②：没有产物槽', pendingKeys.length === 0, JSON.stringify(pendingKeys));
    check('②：没有开出任何新标签页',
      (await snapshotAllIds(browser)).length === before.length, before.length);
    const st = await page.evaluate(() => window.__publishClicks || 0);
    check('②：工具页的发布按钮没被点', st === 0, st);
    check('②：工具页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ③ 未知平台 → unsupported_platform
  // ══════════════════════════════════════════════════════
  console.log('--- ③ 未知平台 → unsupported_platform ---');
  {
    const { page, realm, errors } = await openToolPage(browser,
      'https://' + TOOL_HOST + '/tool', extId);
    await setOrigins(realm, ['https://' + TOOL_HOST]);
    const before = await snapshotAllIds(browser);
    const out = await sendFromPage(page, {
      type: 'pubkit:deliver',
      payload: draftPayload({ platform: 'douyin', id: 'ext-e2e-douyin' })
    });
    console.log('  resp: ' + JSON.stringify(out));
    check('③：ok=false', !!(out.resp && out.resp.ok === false), JSON.stringify(out.resp));
    check('③：code=unsupported_platform',
      !!(out.resp && out.resp.code === 'unsupported_platform'), JSON.stringify(out.resp));
    checkTrue('③：detail 点名是哪个平台',
      !!(out.resp && /douyin/.test(out.resp.detail || '')), out.resp && out.resp.detail);
    check('③：不开页', (await snapshotAllIds(browser)).length === before.length, before.length);
    const store = await readAllStorage(realm);
    check('③：没有产物槽',
      Object.keys(store).filter(k => k.indexOf('mp_injector_pending') === 0).length === 0,
      JSON.stringify(Object.keys(store)));
    // 与宿主路径一致：失败要留台账（用户看得到），不是静默丢
    checkTrue('③：写了失败台账（与宿主路径同一套）', !!store['mp_injector_failed']);
    check('③：工具页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ④ 坏 payload → invalid_payload（缺 id / images 不是数组 / path 不是绝对路径）
  // ══════════════════════════════════════════════════════
  console.log('--- ④ 坏 payload → invalid_payload ---');
  {
    const { page, realm, errors } = await openToolPage(browser,
      'https://' + TOOL_HOST + '/tool', extId);
    await setOrigins(realm, ['https://' + TOOL_HOST]);
    const before = await snapshotAllIds(browser);

    const noId = draftPayload(); delete noId.id;
    const out1 = await sendFromPage(page,
      { type: 'pubkit:deliver', payload: noId });
    check('④：缺 id → invalid_payload',
      !!(out1.resp && out1.resp.code === 'invalid_payload'), JSON.stringify(out1.resp));

    const out2 = await sendFromPage(page, {
      type: 'pubkit:deliver',
      payload: draftPayload({ images: 'not-an-array', id: 'ext-e2e-bad-images' })
    });
    check('④：images 不是数组 → invalid_payload',
      !!(out2.resp && out2.resp.code === 'invalid_payload'), JSON.stringify(out2.resp));

    const out3 = await sendFromPage(page, {
      type: 'pubkit:deliver',
      payload: draftPayload({ images: [{ path: './relative.png' }], id: 'ext-e2e-bad-path' })
    });
    check('④：images[].path 不是绝对路径 → invalid_payload',
      !!(out3.resp && out3.resp.code === 'invalid_payload'), JSON.stringify(out3.resp));
    checkTrue('④：detail 说清了要什么形状',
      !!(out3.resp && /绝对路径/.test(out3.resp.detail || '')), out3.resp && out3.resp.detail);

    const out4 = await sendFromPage(page, {
      type: 'pubkit:deliver',
      payload: draftPayload({ version: 1, id: 'ext-e2e-v1' })
    });
    check('④：version 不是 2 → invalid_payload',
      !!(out4.resp && out4.resp.code === 'invalid_payload'), JSON.stringify(out4.resp));

    check('④：四种坏 payload 一个页都没开',
      (await snapshotAllIds(browser)).length === before.length, before.length);
    const store = await readAllStorage(realm);
    check('④：没有产物槽',
      Object.keys(store).filter(k => k.indexOf('mp_injector_pending') === 0).length === 0,
      JSON.stringify(Object.keys(store)));
    check('④：工具页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑤ *.example.com 通配的正反用例
  // ══════════════════════════════════════════════════════
  console.log('--- ⑤ 域名通配的正反用例 ---');
  {
    // 白名单只放一条通配：*.example.com
    const { page, realm, errors } = await openToolPage(browser,
      'https://' + WILD_HOST + '/tool', extId);
    check('⑤：白名单只放 *.example.com',
      await setOrigins(realm, ['*.example.com']), 'ok');

    // 正例：a.example.com 命中
    const before = await snapshotAllIds(browser);
    const ok = await sendFromPage(page, {
      type: 'pubkit:deliver', payload: draftPayload({ id: 'ext-e2e-wild-ok' })
    });
    console.log('  resp(wild ok): ' + JSON.stringify(ok));
    check('⑤：https://a.example.com 放行', !!(ok.resp && ok.resp.ok === true), JSON.stringify(ok.resp));
    check('⑤：放行时 state=queued', !!(ok.resp && ok.resp.state === 'queued'), JSON.stringify(ok.resp));
    const wildPage = await waitForNewPage(browser, before, XHS_HOST, 25000);
    check('⑤：稿件真的进了路由（SW 开了小红书发布页）', !!wildPage,
      wildPage ? wildPage.url() : '没等到新标签页');
    if (wildPage) await closeAndSettle(wildPage);

    // 反例：三个绕过形态，全部拒绝
    const evils = [
      ['https://example.com.evil.com', 'https://' + SUFFIX_HOST + '/tool?x=example.com'],
      ['https://evil.com/?x=example.com', 'https://' + EVIL_HOST + '/tool?x=example.com'],
      ['https://evil.com#example.com', 'https://' + EVIL_HOST + '/tool#example.com']
    ];
    for (const [label, url] of evils) {
      const p2 = await openToolPage(browser, url, extId);
      const before2 = await snapshotAllIds(browser);
      const out = await sendFromPage(p2.page, {
        type: 'pubkit:deliver', payload: draftPayload({ id: 'ext-e2e-wild-bad' })
      });
      console.log('  resp(' + label + '): ' + JSON.stringify(out));
      check('⑤：' + label + ' 拒绝',
        !!(out.resp && out.resp.ok === false && out.resp.code === 'origin_not_allowed'),
        JSON.stringify(out.resp));
      check('⑤：' + label + ' 不开页',
        (await snapshotAllIds(browser)).length === before2.length, before2.length);
      const st2 = await p2.page.evaluate(() => window.__publishClicks || 0);
      check('⑤：' + label + ' 页面上的发布按钮没被点', st2 === 0, st2);
      await p2.page.close();
    }
    check('⑤：通配用例全程无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑥ 精确 origin 放行 → 稿件真的进了路由（预览卡 + 自动填入 + 红线）
  // ══════════════════════════════════════════════════════
  console.log('--- ⑥ 精确 origin 放行 → 真路由 ---');
  {
    const { page, realm, errors } = await openToolPage(browser,
      'https://' + TOOL_HOST + '/tool', extId);
    check('⑥：白名单放精确 origin',
      await setOrigins(realm, ['https://' + TOOL_HOST]), 'ok');

    const before = await snapshotAllIds(browser);
    const out = await sendFromPage(page, {
      type: 'pubkit:deliver', payload: draftPayload({ id: 'ext-e2e-route' })
    });
    console.log('  resp: ' + JSON.stringify(out));
    check('⑥：ok=true', !!(out.resp && out.resp.ok === true), JSON.stringify(out.resp));
    check('⑥：id 回显 payload.id', !!(out.resp && out.resp.id === 'ext-e2e-route'), JSON.stringify(out.resp));
    check('⑥：state=queued', !!(out.resp && out.resp.state === 'queued'), JSON.stringify(out.resp));

    const pubPage = await waitForNewPage(browser, before, XHS_HOST, 25000);
    check('⑥：SW 开了小红书发布页', !!pubPage,
      pubPage ? pubPage.url() : '没等到新标签页');

    if (pubPage) {
      const mounted = await waitPanel(pubPage, p => p.hasRoot, 30000);
      check('⑥：发布页挂上了稿件预览卡', !!mounted && mounted.hasRoot, JSON.stringify(mounted));
      check('⑥：预览卡标成小红书平台',
        !!(mounted && mounted.platform === 'xhs'), mounted && mounted.platform);

      const done = await waitPanel(pubPage, p => p.status === '已填好，待发布', 40000);
      check('⑥：面板显示「已填好，待发布」（自动填入正文，与宿主路径同一条路由）',
        !!done && done.status === '已填好，待发布', done ? JSON.stringify(done) : 'null');

      const st = await readPage(pubPage);
      console.log('  page: ' + JSON.stringify(st));
      check('⑥：标题落进了标题框', st.title === '外部入口标题', st.title);
      checkTrue('⑥：正文落进了 contenteditable',
        (st.bodyText || '').indexOf('外部入口正文第一段') >= 0, st.bodyText);
      check('⑥：图片进了上传区（缩略图 1 张）', st.previews === 1, st.previews);
      // ── 红线：只填不发 ──
      check('⑥：小红书发布按钮点击计数 = 0（绝不代发）', st.publishClicks === 0, st.publishClicks);

      // 工具页自己那个按钮也要是 0：外部入口不碰调用方页面
      const toolClicks = await page.evaluate(() => window.__publishClicks || 0);
      check('⑥：工具页自己的发布按钮也没被点', toolClicks === 0, toolClicks);
      check('⑥：发布页无脚本异常', errors.length === 0, errors.join(' | '));
      await closeAndSettle(pubPage);
    }

    // 台账：路由成功会记 seen（去重靠它），与宿主路径同一套
    const store = await readAllStorage(realm);
    // 台账与宿主路径同一个（mp_injector_seen）：state 可能是 routed（刚开页）
    // 也可能已经走到 injected（正文填完了）——两者都证明走了同一条去重账。
    const seenEntry = store['mp_injector_seen'] && store['mp_injector_seen']['ext-e2e-route'];
    checkTrue('⑥：台账记了这一篇（与宿主路径同一个去重账）', !!seenEntry,
      JSON.stringify(store['mp_injector_seen']));
    check('⑥：台账 state 是 routed / injected',
      !!seenEntry && ['routed', 'injected'].indexOf(seenEntry.state) >= 0,
      seenEntry && seenEntry.state);
    check('⑥：成功后清掉失败台账', !store['mp_injector_failed'],
      JSON.stringify(store['mp_injector_failed']));

    // 重复投递 → duplicate（宿主路径的去重，外部入口白得）
    const before2 = await snapshotAllIds(browser);
    const out2 = await sendFromPage(page, {
      type: 'pubkit:deliver', payload: draftPayload({ id: 'ext-e2e-route' })
    });
    check('⑥：同一篇重投 → ok=true（duplicate 也是成功）',
      !!(out2.resp && out2.resp.ok === true), JSON.stringify(out2.resp));
    check('⑥：重投 → state=duplicate',
      !!(out2.resp && out2.resp.state === 'duplicate'), JSON.stringify(out2.resp));
    check('⑥：重投不重复开页',
      (await snapshotAllIds(browser)).length === before2.length, before2.length);
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑦ autoInject / targetBrowser：与宿主路径逐字一致
  // ══════════════════════════════════════════════════════
  console.log('--- ⑦ autoInject 与 targetBrowser ---');
  {
    const { page, realm, errors } = await openToolPage(browser,
      'https://' + TOOL_HOST + '/tool', extId);
    await setOrigins(realm, ['https://' + TOOL_HOST]);

    // ⑦-1 autoInject 缺省 → 自动填入（不等用户点「一键填入」）
    const before = await snapshotAllIds(browser);
    const out = await sendFromPage(page, {
      type: 'pubkit:deliver', payload: draftPayload({ id: 'ext-e2e-autoinject' })
    });
    check('⑦：autoInject 缺省 → ok', !!(out.resp && out.resp.ok === true), JSON.stringify(out.resp));
    const pubPage = await waitForNewPage(browser, before, XHS_HOST, 25000);
    if (pubPage) {
      const done = await waitPanel(pubPage, p => p.status === '已填好，待发布', 40000);
      check('⑦：autoInject 缺省 = 自动填入正文（与宿主路径同一解释）',
        !!done && done.status === '已填好，待发布', done ? JSON.stringify(done) : 'null');
      const st = await readPage(pubPage);
      check('⑦：自动填入时发布按钮依然一次没点', st.publishClicks === 0, st.publishClicks);
      await closeAndSettle(pubPage);
    } else {
      check('⑦：autoInject 缺省 → 打开发布页', false, '没等到新标签页');
    }

    // ⑦-2 显式 autoInject:false → 停在预览卡，等用户自己点「一键填入」
    const before2 = await snapshotAllIds(browser);
    const out2 = await sendFromPage(page, {
      type: 'pubkit:deliver',
      payload: draftPayload({ id: 'ext-e2e-manual', autoInject: false })
    });
    check('⑦：autoInject:false → ok', !!(out2.resp && out2.resp.ok === true), JSON.stringify(out2.resp));
    const manualPage = await waitForNewPage(browser, before2, XHS_HOST, 25000);
    if (manualPage) {
      // 等到面板挂上，然后确认「没有自动填」：标题框要么不在（渐进披露还没走），
      // 要么是空的——两种都说明没自动注入。
      const mounted = await waitPanel(manualPage, p => p.hasRoot, 30000);
      check('⑦：autoInject:false → 预览卡挂上了', !!mounted && mounted.hasRoot, JSON.stringify(mounted));
      await sleep(4000);
      const st = await readPage(manualPage);
      check('⑦：autoInject:false → 没有自动填入（标题框还是空的）',
        st.title === null || st.title === '', JSON.stringify(st));
      check('⑦：autoInject:false → 发布按钮一次没点', st.publishClicks === 0, st.publishClicks);
      await closeAndSettle(manualPage);
    } else {
      check('⑦：autoInject:false → 打开发布页', false, '没等到新标签页');
    }

    // ⑦-3 targetBrowser 被忽略：外部网页指定浏览器不影响路由
    const before3 = await snapshotAllIds(browser);
    const out3 = await sendFromPage(page, {
      type: 'pubkit:deliver',
      payload: draftPayload({ id: 'ext-e2e-browser', targetBrowser: 'zigzag' })
    });
    check('⑦：带 targetBrowser 也照常路由（外部投递不指定浏览器）',
      !!(out3.resp && out3.resp.ok === true), JSON.stringify(out3.resp));
    const browserPage = await waitForNewPage(browser, before3, XHS_HOST, 25000);
    check('⑦：带 targetBrowser 照样开发布页', !!browserPage,
      browserPage ? browserPage.url() : '没等到新标签页');
    if (browserPage) await closeAndSettle(browserPage);

    check('⑦：工具页无脚本异常', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ══════════════════════════════════════════════════════
  // ⑧ popup 的白名单管理 UI
  // ══════════════════════════════════════════════════════
  console.log('--- ⑧ popup 白名单管理 UI ---');
  {
    // 先把白名单清空：⑦ 往里加过精确 origin，而 storage 是跨标签页共享的——
    // 不清的话「空白名单时显示提示」这条断言拿到的是上一步的残留。
    const clearer = await openToolPage(browser, 'https://' + TOOL_HOST + '/tool', extId);
    check('⑧：先把白名单清空', await setOrigins(clearer.realm, []), 'ok');
    await clearer.page.close();

    const popup = await browser.newPage();
    const popupErrors = [];
    popup.on('pageerror', e => popupErrors.push('popup pageerror: ' + e.message));
    await popup.goto('chrome-extension://' + extId + '/popup/popup.html',
      { waitUntil: 'load' });
    await sleep(600);

    const readUi = () => popup.evaluate(() => ({
      emptyHidden: (document.getElementById('mpi-ext-empty') || {}).hidden,
      emptyText: ((document.getElementById('mpi-ext-empty') || {}).textContent || '').trim(),
      items: Array.from(document.querySelectorAll('.mpi-ext-item-origin'))
        .map(el => el.textContent),
      status: ((document.getElementById('mpi-ext-status') || {}).textContent || '').trim(),
      input: (document.getElementById('mpi-ext-input') || {}).value
    }));

    let ui = await readUi();
    console.log('  ui: ' + JSON.stringify(ui));
    check('⑧：空白名单时显示「当前不允许任何外部网页调起 PubKit」',
      ui.emptyHidden === false && ui.emptyText === '当前不允许任何外部网页调起 PubKit',
      JSON.stringify(ui));

    // 非法串：SW 拒绝 → 状态行给 detail，白名单不变
    await popup.evaluate(() => {
      document.getElementById('mpi-ext-input').value = 'javascript:alert(1)';
      document.getElementById('mpi-ext-add-btn').click();
    });
    await sleep(600);
    ui = await readUi();
    check('⑧：非法串被拒且有提示', /⚠/.test(ui.status), ui.status);
    // check() 把 0 当假值，所以这里写显式比较，不能直接传 length
    check('⑧：非法串不进白名单', ui.items.length === 0, JSON.stringify(ui.items));

    // 合法串：加进去、渲染出来
    await popup.evaluate(() => {
      document.getElementById('mpi-ext-input').value = 'https://tool.example.com';
      document.getElementById('mpi-ext-add-btn').click();
    });
    await sleep(600);
    ui = await readUi();
    console.log('  ui: ' + JSON.stringify(ui));
    check('⑧：合法条目加进了白名单', ui.items.length === 1
      && ui.items[0] === 'https://tool.example.com', JSON.stringify(ui.items));
    check('⑧：有条目后空白提示藏起来', ui.emptyHidden, true);
    check('⑧：添加后输入框清空', ui.input === '', JSON.stringify(ui.input));

    // 通配条目也能加
    await popup.evaluate(() => {
      document.getElementById('mpi-ext-input').value = '*.example.com';
      document.getElementById('mpi-ext-add-btn').click();
    });
    await sleep(600);
    ui = await readUi();
    check('⑧：通配条目也能加', ui.items.length === 2, JSON.stringify(ui.items));

    // 删掉一条
    await popup.evaluate(() => {
      document.querySelectorAll('.mpi-ext-item button')[0].click();
    });
    await sleep(600);
    ui = await readUi();
    check('⑧：删除后少一条', ui.items.length === 1, JSON.stringify(ui.items));
    check('⑧：删掉的是那条精确 origin', ui.items[0] === '*.example.com', JSON.stringify(ui.items));

    // 删空 → 空白提示回来
    await popup.evaluate(() => {
      document.querySelectorAll('.mpi-ext-item button')[0].click();
    });
    await sleep(600);
    ui = await readUi();
    check('⑧：删空后空白提示回来', ui.emptyHidden === false, JSON.stringify(ui));
    check('⑧：popup 页无脚本异常', popupErrors.length === 0, popupErrors.join(' | '));

    // popup 加的白名单要**真的**被 SW 认（同一个 storage 键）
    const { page, realm } = await openToolPage(browser,
      'https://' + TOOL_HOST + '/tool', extId);
    await setOrigins(realm, ['https://' + TOOL_HOST]);
    const out = await sendFromPage(page, {
      type: 'pubkit:deliver', payload: draftPayload({ id: 'ext-e2e-popup-link' })
    });
    check('⑧：popup 加的白名单真的放行（同一个 storage 键）',
      !!(out.resp && out.resp.ok === true), JSON.stringify(out.resp));
    await page.close();
    await popup.close();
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
