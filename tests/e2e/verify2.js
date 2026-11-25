const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");
const H = require("./lib/fresh-editor.js");

const EXT = path.join(__dirname, "..", "..", "plugin");
const HOST = "mp.weixin.qq.com";
const CERT_DIR = path.join(__dirname, "certs");
const SQ = "'";

// 这个 suite 的载荷：带内联样式的段落。内联样式在 CSS 内联化之后必须还在
// （微信正文区只认 inline style）。
const PAYLOAD = "<p style=" + SQ + "color:red" + SQ + ">Hello</p>";

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}

// 等「注入到正文」按钮回到可点状态。
//
// 为什么本地写一份：harness 的 injectAndWait 把「等按钮可点」和「点下去」
// 焊在一起了；而「连点两次」这条回归需要在**点下去之前**先确认按钮可点，
// 否则那一下会被 disabled 吞掉、断言变成空跑。判据跟 harness 里那份一致：
// 按钮 enabled 且文案不是「图片处理中」。
async function waitInjectReady(page, timeoutMs) {
  const limit = timeoutMs || 20000;
  return page.evaluate(async (lim) => {
    const btn = document.getElementById('mpi-inject-btn');
    if (!btn) return { ok: false, label: '', reason: 'no #mpi-inject-btn' };
    const probe = () => {
      const s = btn.querySelector('.mpi-btn-label');
      return ((s ? s.textContent : btn.textContent) || '').trim();
    };
    const t = Date.now();
    let lbl = '';
    while (Date.now() - t < lim) {
      lbl = probe();
      if (!btn.disabled && lbl.indexOf('图片处理中') < 0) return { ok: true, label: lbl };
      await new Promise(r => setTimeout(r, 100));
    }
    return { ok: false, label: lbl, disabled: !!btn.disabled, reason: 'inject button never became ready' };
  }, limit);
}

async function main() {
  // 假编辑器页面：**不带**官方 JSAPI 桩（stub:false）。
  //
  // 这个 suite 专门覆盖「官方通道不可用 → execCommand 回退」那条降级路，
  // 所以假编辑器里不能挂桩——挂了桩就变成走官方通道，等于没测回退。
  const server = https.createServer({
    key: fs.readFileSync(CERT_DIR + "/key.pem"),
    cert: fs.readFileSync(CERT_DIR + "/cert.pem")
  }, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(H.editorHtml({ stub: false }));
  }).listen(0);
  await new Promise(r => server.once("listening", r));
  const port = server.address().port;

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--no-proxy-server",
      "--disable-extensions-except=" + EXT,
      "--load-extension=" + EXT,
      "--ignore-certificate-errors",
      "--host-resolver-rules=MAP " + HOST + " 127.0.0.1:" + port
    ]
  });

  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });

  await page.goto("https://" + HOST + "/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77", { waitUntil: "load" });
  await new Promise(r => setTimeout(r, 2000));

  console.log("--- extension boots in real chrome ---");
  check("no page errors", errors.length === 0, errors.join(" | "));
  const swTargets = await browser.targets().filter(t => t.type() === "service_worker");
  console.log("  sw: " + swTargets.map(t => t.url()).join(","));
  check("service worker registered", swTargets.length > 0);
  check("sidebar injected into editor page", await page.evaluate(() => !!document.getElementById("mp-injector-root")) === true);
  check("editor present", await page.evaluate(() => !!document.querySelector(".ProseMirror")) === true);

  console.log("--- inject pipeline (real execCommand + real DOM) ---");
  const ta = await page.$("#mpi-html-input");
  await ta.type(PAYLOAD);
  await new Promise(r => setTimeout(r, 1200));
  const st = await page.evaluate(() => {
    const b = document.getElementById("mpi-inject-btn");
    const s = b.querySelector(".mpi-btn-label");
    return {
      enabled: !b.disabled,
      label: ((s ? s.textContent : b.textContent) || "").trim(),
      status: document.getElementById("mpi-image-status").textContent
    };
  });
  console.log("  " + JSON.stringify(st));
  check("inject button enabled after input", st.enabled === true, st.label);

  // 注入是 **async**：正文先落进编辑器，按钮文案要等 await injectHTML()
  // 兑现之后才翻成「清空内容」（injected=true → 重渲染）。
  //
  // 旧写法在正文出现的那一刻就读文案，读到的还是「注入中…」，于是后面
  // 「点一下=清空」那一步点了个寂寞，再往后整条断言链全歪。
  // 这里等产品自己给的「注入完成」信号：文案变成「清空内容」。
  const inj = await H.injectAndWait(page, PAYLOAD, { marker: "Hello" });
  console.log("  inject: " + JSON.stringify({ ok: inj.ok, label: inj.label, elapsed: inj.elapsed, error: inj.error }));
  console.log("  editor: " + inj.html);
  check("html landed in editor", inj.html.indexOf("Hello") >= 0, inj.html);
  check("inline style preserved", /color:\s*red/.test(inj.html), inj.html);
  check("button switched to clear label", inj.label.indexOf("清空") >= 0, inj.label);

  // ── 连点回归 ────────────────────────────────────────────────
  //
  // 旧 bug：注入还在飞的时候按钮被重新启用，用户（或脚本）再点一下，
  // 同一份内容落两遍（正文变成 HelloHello）。
  //
  // 这里复现那个操作：连点两下，**中间不等**（同一个同步块里连着两次
  // click）。修好之后第一下点完按钮就是 disabled 的，第二下必须是空操作。
  console.log("--- double-injection guard (regression) ---");
  const clr = await H.clearAndWait(page);
  console.log("  clear: " + JSON.stringify({ ok: clr.ok, label: clr.label, error: clr.error }));
  const ta2 = await page.$("#mpi-html-input");
  await ta2.type(PAYLOAD);
  const ready2 = await waitInjectReady(page);
  console.log("  ready: " + JSON.stringify(ready2));
  const clicks = await page.evaluate(() => {
    const b = document.getElementById("mpi-inject-btn");
    b.click();
    const afterFirst = { disabled: !!b.disabled };
    b.click();   // 注入还在飞：这一下必须被 disabled 吞掉
    return { afterFirst, afterSecond: { disabled: !!b.disabled } };
  });
  console.log("  clicks: " + JSON.stringify(clicks));
  // 选择器必须**限定在注入按钮里**：面板里还有「清空缓存」那个按钮，
  // 它的 .mpi-btn-label 在文档顺序上更靠前（在隐藏的设置区里），
  // 裸 .mpi-btn-label 会先命中它，等到天荒地老也等不到「清空内容」。
  const settled = await H.waitForText(page, "#mpi-inject-btn .mpi-btn-label", "清空内容");
  const dup = await page.evaluate(() => {
    const pm = document.querySelector(".rich_media_content .ProseMirror")
      || document.querySelector(".ProseMirror");
    return pm ? pm.innerHTML : "";
  });
  console.log("  editor: " + dup);
  const hellos = (dup.match(/Hello/g) || []).length;
  check("second immediate inject click does not duplicate content",
    ready2.ok === true && settled.ok === true && hellos === 1 && dup.indexOf("HelloHello") < 0,
    dup);

  console.log("--- clear round-trip ---");
  // 先等按钮回到「清空内容」——那才是「点一下=清空」的状态。
  // 直接点的话，按钮此刻可能还是「注入中…」，点下去什么也不会发生。
  await H.waitForText(page, "#mpi-inject-btn .mpi-btn-label", "清空内容");
  const cleared = await H.clearAndWait(page);
  console.log("  clear: " + JSON.stringify({ ok: cleared.ok, label: cleared.label, error: cleared.error }));
  check("editor cleared", cleared.html.indexOf("Hello") < 0, cleared.html);
  const cs = await page.evaluate(() => {
    const b = document.getElementById("mpi-inject-btn");
    const s = b.querySelector(".mpi-btn-label");
    return {
      ta: document.getElementById("mpi-html-input").value,
      lbl: ((s ? s.textContent : b.textContent) || "").trim()
    };
  });
  console.log("  " + JSON.stringify(cs));
  check("input cleared after clear", cs.ta === "", cs.ta);
  check("button back to inject label", cs.lbl.indexOf("注入到正文") >= 0, cs.lbl);

  console.log("--- protocol-relative remote image (regression) ---");
  const ta3 = await page.$("#mpi-html-input");
  await ta3.type("<img src=//cdn.example.com/a.png><p>x</p>");
  await new Promise(r => setTimeout(r, 1500));
  const pr = await page.evaluate(() => ({
    status: document.getElementById("mpi-image-status").textContent,
    rows: document.querySelectorAll(".mpi-image-item").length,
    actions: document.getElementById("mpi-image-actions").style.display
  }));
  console.log("  " + JSON.stringify(pr));
  check("protocol-relative url not treated as local file", pr.actions === "none", JSON.stringify(pr));
  check("protocol-relative url counted in image list", pr.rows === 1, String(pr.rows));

  await browser.close();
  server.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });
