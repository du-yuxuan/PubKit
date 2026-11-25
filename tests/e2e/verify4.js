// Real-Chrome E2E for the popup "quick inject" path.
//
// tests/t_popup.js proves the popup's click -> sendMessage wiring and its four
// response branches against a jsdom stub. This suite proves the other half:
// a REAL chrome.runtime.sendMessage({type:'mpImport'}) issued by the REAL popup
// page reaches the REAL service worker, which opens a NEW editor tab, and the
// REAL content script in that new tab lands the HTML in the REAL ProseMirror
// editor. Neither half is provable on its own.
//
// 新契约（service worker 改成「总是新开一个编辑器标签页」）：
//   · popup 点「注入到编辑器」→ SW 开一个**新**的编辑器页 → 内容自动注入进去
//   · 用户**原来开着**的那个编辑器页不再被注入（不劫持正在写的稿子）
//   · popup 的提示语来自 SW 的 detail（不再是固定的「已注入编辑器正文」）
//
// The popup is opened with CDP Target.createTarget because chrome-extension://
// pages are not reachable through an http(s) navigation.
const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");
const H = require("./lib/fresh-editor.js");

const EXT = path.join(__dirname, "..", "..", "plugin");
const HOST = "mp.weixin.qq.com";
const CERT_DIR = path.join(__dirname, "certs");
const NL = String.fromCharCode(10);
const EDITOR_URL = H.editorUrl();

function editorHtml() {
  return [
    "<!DOCTYPE html><html><head><meta charset=utf-8><title>editor</title></head><body>",
    "<textarea id=title></textarea>",
    "<div class=editor_content_placeholder>ph</div>",
    "<div class=ProseMirror contenteditable=true><section><span leaf><br class=ProseMirror-trailingBreak></span></section></div>",
    "</body></html>"
  ].join(NL);
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}

async function main() {
  const server = https.createServer({
    key: fs.readFileSync(CERT_DIR + "/key.pem"),
    cert: fs.readFileSync(CERT_DIR + "/cert.pem")
  }, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(editorHtml());
  }).listen(0);
  await new Promise(r => server.once("listening", r));
  const port = server.address().port;

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox", "--disable-setuid-sandbox",
      "--no-proxy-server",
      "--disable-extensions-except=" + EXT,
      "--load-extension=" + EXT,
      "--ignore-certificate-errors",
      "--host-resolver-rules=MAP " + HOST + " 127.0.0.1:" + port
    ],
    // The popup's click handler is async (it awaits the image pipeline before
    // answering), so a click can outlive the default 30S protocol timeout.
    protocolTimeout: 120000
  });

  // The editor tab must exist for the service worker to pick up the token.
  const page = await browser.newPage();
  const errs = [];
  page.on("pageerror", e => errs.push("pageerror: " + e.message));
  page.on("console", m => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.indexOf("Failed to load resource") >= 0) return;
    errs.push("console: " + t);
  });

  await page.goto(EDITOR_URL, { waitUntil: "load" });
  await H.sleep(1800);

  console.log("--- editor page is up ---");
  check("editor present", await page.evaluate(() => !!document.querySelector(".ProseMirror")) === true);
  check("sidebar injected", await page.evaluate(() => !!document.getElementById("mp-injector-root")) === true);

  // Open the real popup document. alert() blocks, so stub it before clicking.
  const swTarget = await browser.targets().find(t => t.type() === "service_worker");
  const swUrl = swTarget.url();
  const extOrigin = swUrl.slice(0, swUrl.indexOf("/background/"));
  const cdp = await page.createCDPSession();

  // 打开一个真实的 popup 文档。
  //
  // 做成函数是因为 popup 现在**注入成功后会自己关掉**（它会挡住编辑器）。
  // 这是正确的产品行为，所以测试要能反复打开新的 popup，而不是复用同一个。
  async function openPopup() {
    const created = await cdp.send("Target.createTarget", { url: extOrigin + "/popup/popup.html" });
    const tid = created.targetId;
    await H.sleep(1000);
    try { await cdp.send("Target.activateTarget", { targetId: tid }); } catch (e) {}
    await H.sleep(600);
    const t = (await browser.targets()).find(x => (x._targetId || "") === tid);
    const p = await t.page();
    // alert() 会阻塞页面，先 stub 掉。
    await p.evaluate(() => { window.alert = () => {}; }).catch(() => {});
    return p;
  }

  // 取 service worker 的执行上下文（用来操作 chrome.storage.local）。
  //
  // 为什么不能直接 browser.targets().find(...) 就用：MV3 的 service worker
  // 是 event page，空闲时会被停掉，target 可能已经消失、worker() 也拿不到
  // 执行上下文。这里轮询一小会儿，拿到**活的** worker 为止。
  async function swWorker(timeoutMs) {
    const limit = timeoutMs || 15000;
    const t0 = Date.now();
    while (Date.now() - t0 < limit) {
      const t = (await browser.targets()).find(x => x.type() === "service_worker");
      if (t) {
        try { return await t.worker(); } catch (e) { /* SW 正在重启，再等等 */ }
      }
      await H.sleep(300);
    }
    throw new Error("service worker 不可达");
  }

  const popupErrs = [];
  let popup = await openPopup();
  popup.on("pageerror", e => popupErrs.push("pageerror: " + e.message));
  popup.on("console", m => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.indexOf("Failed to load resource") >= 0) return;
    popupErrs.push("console: " + t);
  });

  console.log("--- real popup document loads ---");
  check("popup opened at extension origin", popup.url().indexOf(extOrigin + "/popup/popup.html") === 0, popup.url());
  const dom = await popup.evaluate(() => ({
    quickHtml: !!document.getElementById("quickHtml"),
    btn: !!document.getElementById("quickInjectBtn"),
    disabled: (document.getElementById("quickInjectBtn") || {}).disabled,
    deadUi: !!document.getElementById("setLocalPathBtn") || !!document.getElementById("localPath")
  }));
  console.log("  " + JSON.stringify(dom));
  check("popup elements present", dom.quickHtml === true && dom.btn === true);
  check("inject button starts disabled", dom.disabled === true);
  check("dead local-path UI is gone", dom.deadUi === false);

  console.log("--- popup mpImport reaches the real content script ---");
  const PAYLOAD = "<p style=" + String.fromCharCode(34) + "color:red" + String.fromCharCode(34) + ">QuickFromPopup</p>";
  //
  // popup 把注入交给 service worker 的 mpImport（那边负责「新开编辑器标签页
  // → 写 pending（带 targetTabId）→ 目标页的 content script 自动注入」，
  // 不再自己发 chrome.tabs.sendMessage）。
  // 所以这里拦截的是 chrome.runtime.sendMessage。
  //
  // 点击前先记下编辑器页的 id 集合，之后用差集找出「新开的那一个」——
  // browser.pages() 的顺序不保证是打开顺序，不能靠「最后一个」来判断。
  const beforeIds = await H.snapshotEditorIds(browser);
  const res = await popup.evaluate(async (payload) => {
    const ta = document.getElementById("quickHtml");
    const btn = document.getElementById("quickInjectBtn");
    ta.value = payload;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    const sent = [];
    const origSend = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = function (msg, cb) {
      sent.push({ type: msg && msg.type, html: msg && msg.payload && msg.payload.html });
      return origSend.call(chrome.runtime, msg, cb);
    };
    const alerts = [];
    window.alert = (m) => alerts.push(m);
    btn.click();
    await new Promise(r => setTimeout(r, 3500));
    return { sent: sent, alerts: alerts, ta: ta.value, disabled: btn.disabled };
  }, PAYLOAD);
  console.log("  popup: " + JSON.stringify(res));

  check("typing enabled the button", res.sent.length === 1);
  check("popup sent type mpImport", res.sent.length === 1 && res.sent[0].type === "mpImport",
    JSON.stringify(res.sent));
  check("popup sent the raw html", res.sent.length === 1 && res.sent[0].html === PAYLOAD,
    JSON.stringify(res.sent));
  // 新契约：SW 走的是「总是新开一个编辑器标签页」，回执是 reason=queued，
  // popup 显示的是 SW 的 detail——不再是固定的「已注入编辑器正文」。
  check("popup got the queued branch (新开标签页的提示)",
    res.alerts.join("|").indexOf("已打开新的编辑器标签页") >= 0,
    JSON.stringify(res.alerts));
  check("popup cleared its textarea", res.ta === "", res.ta);
  check("popup re-disabled its button", res.disabled === true);

  // ── 新开的那个编辑器页 ──
  const fresh = await H.waitForFreshEditorPage(browser, beforeIds, 30000);
  check("service worker opened a NEW editor tab", !!fresh);
  if (fresh) {
    check("the new editor tab carries the token (否则微信跳「请重新登录」)",
      fresh.url().indexOf("token=") >= 0, fresh.url().slice(0, 140));

    // 等新页的正文区渲染 + 自动注入（真实后台约 7.7s，这里轮询等）
    // 判据用内容标记而不是长度：popup 的载荷只有一个 <p>，撑不到 200 字节。
    const injected = await H.waitForEditor(fresh, { contains: "QuickFromPopup" });
    check("the new editor tab got the content injected",
      !!injected && injected.html.indexOf("QuickFromPopup") >= 0,
      injected ? "pmLen=" + injected.pmLen + " html=" + injected.html.slice(0, 100) : "null");
    check("inline style survived the real pipeline",
      !!injected && /color:\s*red/.test(injected.html), injected ? injected.html.slice(0, 120) : "null");
  }

  // ── 原来开着的那一页不能被塞进内容 ──
  // 这是新契约的核心：用户正在写的稿子不该被劫持。
  const untouched = await H.readEditor(page);
  check("the pre-existing editor tab was left alone (不劫持用户正在写的稿)",
    !!untouched && untouched.pmLen < 200 && untouched.html.indexOf("QuickFromPopup") < 0,
    untouched ? "pmLen=" + untouched.pmLen : "null");

  console.log("--- popup title reaches the real textarea#title ---");
  // 上一次注入成功后 popup 自己关掉了，重新开一个
  const beforeIds2 = await H.snapshotEditorIds(browser);
  popup = await openPopup();
  const titled = await popup.evaluate(async () => {
    const ta = document.getElementById("quickHtml");
    const ti = document.getElementById("quickTitle");
    const btn = document.getElementById("quickInjectBtn");
    ti.value = "弹窗标题";
    ta.value = "<p>TitledRun</p>";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    btn.click();
    await new Promise(r => setTimeout(r, 3500));
    return { ti: ti.value, sent: true };
  });
  const fresh2 = await H.waitForFreshEditorPage(browser, beforeIds2, 30000);
  check("a second editor tab was opened for the titled run", !!fresh2);
  const titledState = fresh2
    ? await H.waitForEditor(fresh2, { contains: "TitledRun" })
    : null;
  console.log("  popup title cleared: " + JSON.stringify(titled) + " / editor title: " +
    JSON.stringify(titledState && titledState.title));
  check("popup title written to real textarea#title",
    !!titledState && titledState.title === "弹窗标题", titledState ? JSON.stringify(titledState.title) : "null");
  check("titled run also injected the body",
    !!titledState && titledState.html.indexOf("TitledRun") >= 0,
    titledState ? titledState.html.slice(0, 120) : "null");
  check("popup cleared its title input after success", titled.ti === "", titled.ti);

  console.log("--- injectNow is repeatable after the clear toggle ---");
  // 清空按钮作用在**注入过的那一页**（新开的那个）。
  if (fresh) {
    await fresh.evaluate(() => {
      const b = document.getElementById("mpi-inject-btn");
      if (b) b.click();
    });
    await H.sleep(600);
    const cleared = await H.readEditor(fresh);
    check("sidebar clear button emptied the editor",
      !!cleared && cleared.html.indexOf("QuickFromPopup") < 0,
      cleared ? cleared.html.slice(0, 120) : "null");
  }

  const beforeIds3 = await H.snapshotEditorIds(browser);
  popup = await openPopup();
  const res2 = await popup.evaluate(async () => {
    const ta = document.getElementById("quickHtml");
    const btn = document.getElementById("quickInjectBtn");
    ta.value = "<p>SecondRun</p>";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    btn.click();
    await new Promise(r => setTimeout(r, 3500));
    return { ta: ta.value };
  });
  const fresh3 = await H.waitForFreshEditorPage(browser, beforeIds3, 30000);
  const second = fresh3 ? await H.waitForEditor(fresh3, { contains: "SecondRun" }) : null;
  console.log("  editor: " + (second ? second.html.slice(0, 120) : "null"));
  check("second injectNow also lands", !!second && second.html.indexOf("SecondRun") >= 0,
    second ? second.html.slice(0, 120) : "null");
  check("second injectNow cleared the popup", res2.ta === "", res2.ta);

  console.log("--- no editor tab -> popup warns, keeps the text ---");
  //
  // 这一节要验证的是 **no_token** 分支：浏览器里**哪儿都没有登录凭据**时，
  // SW 必须明确报错（提到「登录」），且 popup **不能**把用户写的内容清掉。
  //
  // 为什么必须先把「凭据」清干净（这是本节之前一直红的真正原因）：
  //
  // service worker 有一条**故意加的** token 缓存（见 service-worker.js 的
  // 「token 缓存（2026-11-08 修 no_token）」注释块）：每次从已打开的 mp 页面
  // URL 里取到 token 就写进 chrome.storage.local['mp_injector_token']；
  // 之后 buildEditorUrl(tabs) 在「已打开的标签页里取不到 token」时会**回退
  // 到这个缓存**。
  //
  // 而本套件前面的步骤开过好几个带 token= 的编辑器页——那些 token 全被
  // 缓存了。于是本节「关掉所有编辑器页」之后，SW 照样能从缓存里拼出带
  // token 的编辑器 URL，返回 {ok:true, reason:'queued'}，popup 于是清空
  // textarea 并提示「已打开新的编辑器标签页」——**永远走不到 no_token 分支**。
  //
  // 所以这里在点「注入」之前把缓存清掉，让场景名副其实：没有开着任何
  // mp.weixin.qq.com 页面，也没有缓存的 token。
  await page.goto("about:blank");
  await H.sleep(800);
  // 把所有编辑器页关掉，模拟「一个编辑器页都没开」的场景。
  for (const p of await H.editorPages(browser)) await p.close().catch(() => {});
  await H.sleep(500);
  // 兜底：SW 取 token 的范围是整个 mp.weixin.qq.com/*（不只是 appmsg_edit
  // 那些）。把**任何** mp.weixin.qq.com 的页都关掉，免得留下一个带 token
  // 的后台页让场景变成假的。
  for (const p of await browser.pages()) {
    if ((p.url() || "").indexOf(HOST) >= 0) await p.close().catch(() => {});
  }
  await H.sleep(300);

  // 清掉 SW 缓存的 token（service worker 自己的 chrome.storage.local）。
  // 手法与 verify3.js 播种 mp_injector_uploaded_images 一致：拿 SW target →
  // worker() → 在 worker 上下文里 evaluate。remove 的回调必须**等它回来**
  // 才能点「注入」，否则点击可能抢在删除之前读到旧 token。
  const worker = await swWorker();
  await worker.evaluate(() =>
    new Promise(res => chrome.storage.local.remove("mp_injector_token", res)));

  // 前置条件自检：把「场景是真的」写成断言，免得以后又被无声地绕过去。
  const mpTabsLeft = await worker.evaluate(() =>
    chrome.tabs.query({ url: "https://mp.weixin.qq.com/*" }).then(ts => ts.map(t => t.url)));
  const tokenLeft = await worker.evaluate(() =>
    chrome.storage.local.get("mp_injector_token").then(o => o.mp_injector_token || ""));
  console.log("  mp tabs left: " + JSON.stringify(mpTabsLeft) +
    " / cached token: " + JSON.stringify(tokenLeft));
  check("no editor tab -> 前置条件：一个 mp 页面都没开着",
    mpTabsLeft.length === 0, JSON.stringify(mpTabsLeft));
  check("no editor tab -> 前置条件：token 缓存已清空",
    tokenLeft === "", JSON.stringify(tokenLeft));

  popup = await openPopup();
  const res3 = await popup.evaluate(async () => {
    const ta = document.getElementById("quickHtml");
    const btn = document.getElementById("quickInjectBtn");
    ta.value = "<p>NoTab</p>";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    // A native dialog is modal and races the puppeteer dialog handler, so the
    // popup's alert is stubbed in-page and observed from its return value.
    const alerts = [];
    window.alert = (m) => alerts.push(m);
    btn.click();
    await new Promise(r => setTimeout(r, 1500));
    return { ta: ta.value, disabled: btn.disabled, alerts: alerts };
  });
  console.log("  alerts: " + JSON.stringify(res3.alerts));
  check("no editor tab -> alert about opening the editor",
    res3.alerts.some(x => x.indexOf("编辑器") >= 0), JSON.stringify(res3.alerts));
  // 新契约：拿不到登录凭据（token）时**不开编辑器**，直接明确报错。
  // 开了也只会得到一个「请重新登录」页——正文区永远不渲染，用户还以为
  // 内容已经进去了。所以这里要看到「先登录」的提示，且输入框**保留**内容
  // （不能因为失败就把用户写的东西弄丢）。
  check("no editor tab -> 明确提示需要登录凭据",
    res3.alerts.some(x => x.indexOf("登录") >= 0),
    JSON.stringify(res3.alerts));
  check("no editor tab -> textarea preserved（失败不该丢内容）", res3.ta === "<p>NoTab</p>", res3.ta);

  check("no page errors on either page", errs.length === 0 && popupErrs.length === 0,
    (errs.concat(popupErrs)).join(" | "));

  await browser.close();
  server.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });
