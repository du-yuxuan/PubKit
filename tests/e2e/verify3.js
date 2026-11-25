const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");

// 共用工具：假编辑器页面 + 「注入/清空」的等待器。
// 见 tests/e2e/lib/fresh-editor.js。
const H = require("./lib/fresh-editor.js");

const EXT = path.join(__dirname, "..", "..", "plugin");
const HOST = "mp.weixin.qq.com";
const CERT_DIR = path.join(__dirname, "certs");
const SQ = String.fromCharCode(39);
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}

// 把内容写进侧栏输入框并触发冒泡的 input 事件。
//
// 为什么直接赋值而不是 ta.type()：type() 是**追加**，上一份 HTML 会留在
// 输入框里，于是图片列表里出现两张图（第一行的名字还是上一张的），
// 「只有一行、标签是 a.png」这种断言永远不成立。直接赋值 = 覆盖。
//
// 为什么必须冒泡：content script 监听的是 input 事件，事件不冒泡它收不到。
async function typeHtml(page, html) {
  return page.evaluate((h) => {
    const ta = document.getElementById('mpi-html-input');
    if (!ta) throw new Error('no #mpi-html-input');
    ta.value = h;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, html);
}

// 等图片列表稳定成「n 行，第一行的名字是 name」。
//
// 为什么不能只睡固定时长：图片分类/上传是异步的，读早了拿到的是上一份
// HTML 的行数（2026-11-13 verify3 实测：读到 2 行、第一行还是旧图）。
async function waitForImageRows(page, count, name) {
  try {
    await page.waitForFunction((n, want) => {
      const items = document.querySelectorAll('.mpi-image-item');
      if (items.length !== n) return false;
      if (!want) return true;
      const el = items[0].querySelector('.mpi-image-name');
      return !!el && (el.textContent || '').trim() === want;
    }, { timeout: 20000 }, count, name);
    return true;
  } catch (e) {
    return false;
  }
}

// 装上 lib/fresh-editor.js 的 injectAndWait / clearAndWait 在**页内**轮询时
// 要用的两个探针（pageLabel / pageEditorHtml）。
//
// 为什么需要：那两个函数是在 page.evaluate 里跑的，页内必须能按**名字**
// 找到它们（闭包带不过去）。helper 文件当前没有定义它们，所以这里补上。
// 已存在就不覆盖——helper 之后自己带上时以它为准。
async function installPageProbes(page) {
  await page.evaluate(() => {
    if (typeof window.pageLabel !== 'function') {
      window.pageLabel = function (btn) {
        var s = btn && btn.querySelector ? btn.querySelector('.mpi-btn-label') : null;
        return ((s ? s.textContent : (btn ? btn.textContent : '')) || '').trim();
      };
    }
    if (typeof window.pageEditorHtml !== 'function') {
      window.pageEditorHtml = function () {
        var pm = document.querySelector('.rich_media_content .ProseMirror')
          || document.querySelector('.ProseMirror');
        return pm ? pm.innerHTML : '';
      };
    }
  });
}

async function main() {
  const server = https.createServer({
    key: fs.readFileSync(CERT_DIR + "/key.pem"),
    cert: fs.readFileSync(CERT_DIR + "/cert.pem")
  }, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    // 假编辑器页面：默认带官方 JSAPI 桩（真机上注入走的就是这条通道）。
    res.end(H.editorHtml());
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
  const errs = [];
  page.on("pageerror", e => errs.push("pageerror: " + e.message));
  page.on("console", m => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (t.indexOf("Failed to load resource") >= 0) return;
    errs.push("console: " + t);
  });
  await page.goto("https://" + HOST + "/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77", { waitUntil: "load" });
  await new Promise(r => setTimeout(r, 1800));
  await installPageProbes(page);
  // Seed the upload cache so no network upload is needed. The CDN url below
  // deliberately contains $& and $1, which String.replace would expand.
  const SRC = "https://img.example.com/pic$&x$1.png";
  const CDN = "https://mmbiz.qpic.cn/mmbiz_png/$&orig$1_abc/640";
  const PAYLOAD = "<img src=" + SQ + SRC + SQ + "><p>ok</p>";
  const seedObj = {};
  seedObj[SRC] = { cdnUrl: CDN, hash: "", uploadTime: Date.now() };
  const sw = await browser.targets().find(t => t.type() === "service_worker");
  const worker = await sw.worker();
  await worker.evaluate((k, v) => {
    return new Promise(res => chrome.storage.local.set({ [k]: v }, res));
  }, "mp_injector_uploaded_images", seedObj);
  console.log("--- dollar-sign cdn url regression ---");
  // 先把 HTML 送进输入框，等图片分类/缓存命中跑完，再看徽标。
  await typeHtml(page, PAYLOAD);
  // 等徽标出现再读状态（固定 sleep 会在分类/缓存命中之前读到空列表）。
  await H.waitForText(page, ".mpi-image-item .mpi-badge", "已上传", { timeoutMs: 20000 });
  const st = await page.evaluate(() => ({
    status: document.getElementById("mpi-image-status").textContent,
    badge: (document.querySelector(".mpi-image-item .mpi-badge") || {}).textContent || null
  }));
  console.log("  " + JSON.stringify(st));
  check("remote image resolved from cache", st.badge === "已上传", JSON.stringify(st));
  // 注入现在是 **async**（优先走微信官方 JSAPI，回退 DOM 方案），
  // 所以点完要等它落进正文区才能读。
  //
  // 判据用产品自己给的信号：按钮文案变成「清空内容」= 注入完成。
  // （旧写法盯正文里的 "<section"——可空占位符本身就含 "<section"，
  //   于是第一拍就「通过」，读到的是还没落地的占位符。）
  const inj = await H.injectAndWait(page, PAYLOAD, { marker: "mmbiz.qpic.cn" });
  const injected = inj.html || "";
  console.log("  inject: " + JSON.stringify({ ok: inj.ok, label: inj.label, elapsed: inj.elapsed, error: inj.error || null }));
  console.log("  editor: " + injected);
  check("cdn url with $& not mangled by replace", injected.indexOf(CDN.replace(/&/g, "&amp;")) >= 0, injected);
  check("original src fully replaced", injected.indexOf(SRC) < 0 && injected.indexOf(SRC.replace(/&/g, "&amp;")) < 0, injected);
  const imgTag = injected.match(/<img[^>]*>/);
  check("img tag well formed", !!imgTag && imgTag[0].slice(0, 5) === "<img " && imgTag[0].indexOf("src=") > 0, imgTag && imgTag[0]);
  // clear again for the settings-button test
  //
  // 必须等注入结束再点：注入没落定时按钮是「注入到正文」，点下去是**再注入
  // 一次**（而不是清空）。同一个按钮的文案就是「下一个动作」，所以清空
  // 也走同一个按钮。
  const cleared = await H.clearAndWait(page);
  console.log("  clear: " + JSON.stringify(cleared));
  // 设置改为**内联展开**（用户要求不用弹窗/浮窗），所以这里不再断言
  // 「齿轮打开弹窗页」，而是断言「齿轮就地展开面板内的设置区，且不打开任何弹窗」。
  console.log("--- settings button opens the inline section (no popup) ---");
  const settings = await page.evaluate(() => {
    const btn = document.getElementById("mpi-settings-btn");
    if (!btn) return { btn: false };
    const before = document.getElementById("mpi-settings-section").style.display;
    try { btn.click(); } catch (e) { return { btn: true, threw: String(e) }; }
    return { btn: true, threw: null, before };
  });
  await new Promise(r => setTimeout(r, 300));
  let popupTarget = null;
  for (let i = 0; i < 8; i++) {
    popupTarget = (await browser.targets()).find(t => (t.url() || "").indexOf("/popup/popup.html") >= 0) || null;
    if (popupTarget) break;
    await new Promise(r => setTimeout(r, 150));
  }
  const cs = fs.readFileSync(EXT + "/content/content.js", "utf8");
  const swSrc = fs.readFileSync(EXT + "/background/service-worker.js", "utf8");
  const after = await page.evaluate(() => ({
    display: document.getElementById("mpi-settings-section").style.display,
    insidePanel: !!document.querySelector("#mp-injector-root #mpi-settings-section")
  }));
  console.log("  " + JSON.stringify({ settings, after, popupTarget: !!popupTarget }));
  check("settings button exists and click does not throw", settings.btn === true && !settings.threw, JSON.stringify(settings));
  check("settings section expands inline", after.display, "block");
  check("settings section lives inside the panel", after.insidePanel);
  check("no popup page was opened", !popupTarget, String(popupTarget && popupTarget.url()));
  check("content no longer asks for the extension popup", cs.indexOf("type: 'openPopup'") < 0);
  check("content toggles the inline settings section", cs.indexOf("uiSettingsOpen") >= 0);
  // service worker 侧的 openPopup 处理器保留着：popup 仍是工具栏入口的可用后备
  check("service worker still handles type openPopup", swSrc.indexOf("'openPopup'") >= 0 && swSrc.indexOf("msg.type === 'openPopup'") >= 0);
  check("content no longer uses legacy action key", cs.indexOf("action: 'openPopup'") < 0);
  console.log("--- protocol-relative url classification ---");
  // 输入框里只留这一份 HTML（直接赋值 = 覆盖，不追加），否则图片列表里
  // 会有上一份 HTML 的那张图，行数变成 2。
  await typeHtml(page, "<img src=//cdn.example.com/a.png>");
  await waitForImageRows(page, 1, "a.png");
  const pr = await page.evaluate(() => ({
    rows: document.querySelectorAll(".mpi-image-item").length,
    actions: document.getElementById("mpi-image-actions").style.display,
    label: (document.querySelector(".mpi-image-item .mpi-image-name") || {}).textContent || null
  }));
  console.log("  " + JSON.stringify(pr));
  check("protocol-relative not classified as local", pr.actions === "none", JSON.stringify(pr));
  check("protocol-relative listed as remote", pr.rows === 1 && pr.label === "a.png", JSON.stringify(pr));
  check("no page errors", errs.length === 0, errs.join(" | "));
  await browser.close();
  server.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("FATAL", e); process.exit(2); });
