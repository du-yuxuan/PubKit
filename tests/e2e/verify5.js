// Real-Chrome E2E for the documented 重点回归项 that previously had only
// jsdom coverage: image classification side effects, failed-upload <img>
// removal, title injection, and the SVG warning banner. These behaviours live
// in the sidebar DOM, so only a real page load can prove them end to end.
//
// 注入是**异步**的：content.js 走一条写入路径阶梯（组件 setContent →
// ProseMirror dispatch → 官方 JSAPI → execCommand），只有 await injectHTML()
// 兑现之后，产品才把按钮文案从「注入到正文」翻成「清空内容」。
//
// 旧版这个 suite 点完按钮死等 800ms / 700ms 就去读正文——那时内容还没落地，
// 读到的还是空占位符，于是：
//   · 「失败图被删掉」那一节读到的是空正文（三条只查「不存在」的断言因此空过）；
//   · 「给标题用例做重置」的那次点击落在注入尚未落定的窗口里，被当成了**又一次
//     注入**；下一次点击（标题用例本该注入的那次）于是被当成**清空**——清空会
//     连 #mpi-title-input 一起抹掉，标题断言全灭；
//   · SVG 净化那一节在内容落地前就读了正文。
//
// 现在统一用 tests/e2e/lib/fresh-editor.js 的等待原语：以产品自己的按钮文案
// （清空内容 = 注入完成）为完成信号，不再猜固定时长。
const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");
const H = require("./lib/fresh-editor.js");

const EXT = path.join(__dirname, "..", "..", "plugin");
const HOST = "mp.weixin.qq.com";
const CERT_DIR = path.join(__dirname, "certs");
const Q = String.fromCharCode(34);

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = H.sleep;

// 把 HTML 写进侧栏输入框（模拟用户粘贴），并触发冒泡的 input 事件。
function typeHtml(page, html) {
  return page.evaluate((h) => {
    const ta = document.getElementById("mpi-html-input");
    ta.value = h;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }, html);
}

// 等侧栏把当前 HTML 处理完（防抖 300ms + 图片分类/上传）。
//
// 判据用产品自己的按钮状态，不猜时长：
//   · 处理中：按钮禁用（文案「注入中…」/「图片处理中」）；
//   · 注入完成后：文案「清空内容」；
//   · 处理完、还没注入：文案「注入到正文」**且**按钮可点。
// 所以「注入到正文 + 可点」只在处理完之后出现——前提是调用前按钮不是这个
// 状态（每个用例都从「禁用」或「清空内容」起步）。
async function waitProcessed(page, timeoutMs) {
  return page.evaluate(async (limit) => {
    const btn = document.getElementById("mpi-inject-btn");
    const labelOf = () => {
      const s = btn.querySelector(".mpi-btn-label");
      return ((s ? s.textContent : btn.textContent) || "").trim();
    };
    const t = Date.now();
    let label = labelOf();
    while (Date.now() - t < limit) {
      label = labelOf();
      if (!btn.disabled && label.indexOf("注入到正文") >= 0) return { ok: true, label };
      await new Promise(r => setTimeout(r, 100));
    }
    return { ok: false, label, disabled: !!btn.disabled };
  }, timeoutMs || 20000);
}

// 清空输入框，并等侧栏回到「没有可注入内容」（按钮禁用）。
//
// 为什么需要：下一份 HTML 写进去之后，「按钮重新可点」就是「**新**内容处理
// 完了」的证据。如果按钮本来就可用（上一份 HTML 处理完、还没注入），光看
// 「可点」会立刻返回，读到的还是上一份内容的结论。
async function clearHtmlInput(page, timeoutMs) {
  await typeHtml(page, "");
  return page.evaluate(async (limit) => {
    const btn = document.getElementById("mpi-inject-btn");
    const t = Date.now();
    while (Date.now() - t < limit) {
      if (btn.disabled) return { ok: true };
      await new Promise(r => setTimeout(r, 100));
    }
    return { ok: false, disabled: !!btn.disabled };
  }, timeoutMs || 10000);
}

async function main() {
  const server = https.createServer({
    key: fs.readFileSync(CERT_DIR + "/key.pem"),
    cert: fs.readFileSync(CERT_DIR + "/cert.pem")
  }, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    // 假编辑器用共用 harness 的那一份：默认带官方 JSAPI 桩
    // （window.__MP_Editor_JSAPI__）。这个 suite 走的是真机真正走的官方
    // 通道，而不是「JSAPI 不可用 → execCommand 回退」那条降级路径。
    res.end(H.editorHtml());
  }).listen(0);
  await new Promise(r => server.once("listening", r));
  const port = server.address().port;

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox", "--disable-setuid-sandbox", "--no-proxy-server",
      "--disable-extensions-except=" + EXT,
      "--load-extension=" + EXT,
      "--ignore-certificate-errors",
      "--host-resolver-rules=MAP " + HOST + " 127.0.0.1:" + port
    ],
    // 注入阶梯本身要跑几秒，等待原语又可能在页内轮询几十秒；
    // 协议超时必须比任何一次 page.evaluate 都长。
    protocolTimeout: 240000
  });

  const page = await browser.newPage();
  const errs = [];
  page.on("pageerror", e => errs.push("pageerror: " + e.message));
  page.on("console", m => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.indexOf("Failed to load resource") >= 0) return;
    errs.push("console: " + t);
  });

  await page.goto(H.editorUrl(), { waitUntil: "load" });
  await sleep(1800);

  console.log("--- wechat-hosted images are skipped, not uploaded ---");
  const MMBIZ = "https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png";
  await typeHtml(page, "<p>body</p><img src=" + Q + MMBIZ + Q + ">");
  await waitProcessed(page, 20000);
  const skipRes = await page.evaluate(() => ({
    section: document.getElementById("mpi-image-section").style.display,
    rows: document.getElementById("mpi-image-list").textContent,
    actions: document.getElementById("mpi-image-actions").style.display,
    disabled: document.getElementById("mpi-inject-btn").disabled
  }));
  console.log("  " + JSON.stringify(skipRes));
  check("wechat-hosted image shows no image section", skipRes.section === "none", skipRes.section);
  check("wechat-hosted image is not listed", skipRes.rows === "", skipRes.rows);
  check("wechat-hosted image needs no upload action", skipRes.actions === "none", skipRes.actions);
  check("wechat-hosted image does not block inject", skipRes.disabled === false);
  // A skipped image is neither listed nor blocks injection: that pair of
  // assertions above is the user-visible contract.

  console.log("--- unreachable remote image fails loudly ---");
  const BAD = "https://img.invalid.example/dead.png";
  const BAD_HTML = "<p>KeepMe</p><img src=" + Q + BAD + Q + "><p>After</p>";
  await typeHtml(page, BAD_HTML);
  // 等失败被**报告**出来，而不是死等固定时长：DNS 解析失败可能要好几秒，
  // 慢网络下 6 秒不一定够（旧版就写死了 6000ms）。
  const failedBadge = await H.waitForBadge(page, "失败", { timeoutMs: 30000 });
  console.log("  badge: " + JSON.stringify(failedBadge));
  const failRes = await page.evaluate(() => ({
    status: document.getElementById("mpi-image-status").textContent,
    badge: (document.querySelector(".mpi-image-item .mpi-badge") || {}).textContent || null,
    nameClass: (document.querySelector(".mpi-image-name") || {}).className || "",
  }));
  console.log("  " + JSON.stringify(failRes));
  check("unreachable remote image marked failed", failRes.badge === "失败", failRes.badge);
  check("failed image name styled as failed", failRes.nameClass.indexOf("failed") >= 0, failRes.nameClass);

  console.log("--- failed img is dropped, neighbours survive ---");
  // 注入并**等它真的落定**（按钮文案变成「清空内容」才算完）。marker 让
  // 「内容没落地」直接体现在回执里，而不是被下游断言误读成别的问题。
  const injRes = await H.injectAndWait(page, BAD_HTML, { marker: "KeepMe", timeoutMs: 60000 });
  console.log("  inject: " + JSON.stringify({ ok: injRes.ok, label: injRes.label, elapsed: injRes.elapsed, error: injRes.error }));
  console.log("  editor: " + injRes.html);
  check("failed img removed from editor", injRes.html.indexOf("<img") < 0, injRes.html);
  check("content before failed img kept", injRes.html.indexOf("KeepMe") >= 0, injRes.html);
  check("content after failed img kept", injRes.html.indexOf("After") >= 0, injRes.html);
  check("no stray src attribute left behind", injRes.html.indexOf("dead.png") < 0, injRes.html);

  // reset for the title tests —— 必须是一次**真的清空**。
  //
  // 旧版这里只是再点一次按钮：那次点击落在「注入还没落定」的窗口里，被当成
  // 又一次注入；下一次点击（标题用例的注入）就被当成清空，把 #mpi-title-input
  // 一起抹掉。现在先等注入完成（文案=清空内容），再点（=清空），并等文案回到
  // 「注入到正文」、正文回到空占位符。
  const cleared = await H.clearAndWait(page, { timeoutMs: 30000 });
  console.log("  cleared: " + JSON.stringify({ ok: cleared.ok, label: cleared.label, error: cleared.error }));

  console.log("--- title input writes the headline ---");
  await typeHtml(page, "<p>Body</p>");
  await waitProcessed(page, 20000);
  await page.evaluate(() => {
    const ti = document.getElementById("mpi-title-input");
    ti.value = "  My Headline  ";
    ti.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // 注入并等落定：标题由产品在注入时（await injectHTML 之前）写进
  // textarea#title，正文随后落地。
  const titleInj = await H.injectAndWait(page, "<p>Body</p>", { marker: "Body", timeoutMs: 60000 });
  console.log("  inject: " + JSON.stringify({ ok: titleInj.ok, label: titleInj.label, elapsed: titleInj.elapsed, error: titleInj.error }));
  const titleRes = await page.evaluate(() => ({
    title: document.getElementById("title").value,
    editor: document.querySelector(".ProseMirror").innerHTML
  }));
  console.log("  " + JSON.stringify(titleRes));
  check("title written to textarea#title", titleRes.title === "My Headline", titleRes.title);
  check("title trimmed of surrounding blanks", titleRes.title === titleRes.title.trim(), titleRes.title);
  check("body still injected alongside title", titleRes.editor.indexOf("Body") >= 0, titleRes.editor);

  console.log("--- editing html does not wipe the title ---");
  // 此刻按钮文案是「清空内容」（上一节注入完成），写入新 HTML 会让它先回到
  // 「注入到正文」+ 禁用，处理完再恢复可点——所以 waitProcessed 不会早退。
  await typeHtml(page, "<p>Second</p>");
  await waitProcessed(page, 20000);
  const keepRes = await page.evaluate(() => document.getElementById("mpi-title-input").value);
  check("title input survives html reprocessing", keepRes === "  My Headline  ", keepRes);

  console.log("--- svg pitfall warning reaches the sidebar ---");
  // 先清空输入框：这样「按钮重新可点」才能证明**新**内容处理完了
  // （上一份 HTML 处理完、还没注入时按钮本来就是可点的）。
  await clearHtmlInput(page, 10000);
  await typeHtml(page, "<svg viewBox=" + Q + "0 0 750 200" + Q + "><rect width=" + Q + "100%" + Q + " height=" + Q + "10" + Q + "/></svg>");
  await waitProcessed(page, 20000);
  const warnRes = await page.evaluate(() => {
    const w = document.getElementById("mpi-warn");
    return { display: w.style.display, text: w.textContent };
  });
  console.log("  " + JSON.stringify(warnRes));
  check("warn banner shown for width=100%", warnRes.display === "block", warnRes.display);
  check("warn banner explains the pitfall", warnRes.text.indexOf("100%") >= 0, warnRes.text);

  console.log("--- svg sanitize runs in the real page ---");
  // 官方通道是**追加**语义（跟真机的微信编辑器一致），正文区里此刻还留着前
  // 几个用例的段落和微信自己的空正文占位符
  // （<section><span leaf=""><br class="ProseMirror-trailingBreak"></span></section>）。
  // 那个占位符自带 class=，会盖掉「SVG 上的 class 被剥掉」这个信号——先把
  // 正文区清空，让下面的断言只看**注入进去的那段 SVG**。
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    if (pm) pm.innerHTML = "";
  });
  const svgInj = await H.injectAndWait(
    page,
    "<svg id=" + Q + "root" + Q + " class=" + Q + "c" + Q + "><rect id=" + Q + "r" + Q + " width=" + Q + "10" + Q + " height=" + Q + "10" + Q + "/><text>hi</text></svg>",
    { marker: "<svg", timeoutMs: 60000 }
  );
  console.log("  inject: " + JSON.stringify({ ok: svgInj.ok, label: svgInj.label, elapsed: svgInj.elapsed, error: svgInj.error }));
  const svgRes = svgInj.html;
  console.log("  processed: " + svgRes);
  check("svg root id stripped", svgRes.indexOf("id=") < 0, svgRes);
  check("svg root class stripped", svgRes.indexOf("class=") < 0, svgRes);
  check("text wrapped in tspan leaf", svgRes.indexOf("<tspan leaf=") >= 0, svgRes);
  check("outline none injected", svgRes.indexOf("outline") >= 0, svgRes);

  check("no page errors", errs.length === 0, errs.join(" | "));

  await browser.close();
  server.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });
