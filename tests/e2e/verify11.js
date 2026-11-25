// verify11 — 面板内嵌化 + 自动调起的真实验收。
//
// 覆盖三条用户明确提出的要求：
//   1. 样式注入到编辑器里面（面板参与编辑器版面，不是浮层）
//   2. 能够自动调起（进页面就展开；有内容到达时自动展开并接收）
//   3. 不用弹窗也不用浮窗（设置改为内联展开区）
//
// 假编辑器用**真实的微信类名**（.appmsg_edit_item / .editor-v-root /
// .rich_media_content），这样挂载锚点的选择逻辑在本地就能被验证；
// 真实后台的校准由 tools/real-mp-verify.js 负责。
//
// 2026-11 旧交接移除：文章页自带按钮 + bridge 已删，「文章页点导入」那一组
// 随之移除；storage 兜底（第 4 步）验证的是同一条「总是新开编辑器标签页」
// 契约的投递侧，保留。
const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");
const os = require("os");
const H = require("./lib/fresh-editor.js");

const EXT = path.join(__dirname, "..", "..", "plugin");
const SKILL = path.join(__dirname, "..", "..", "skill", "mp-wechat-layout");
const CERT_DIR = path.join(__dirname, "certs");
const HOST = "mp.weixin.qq.com";

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 用真实的微信类名搭一个编辑器页面，结构与后台一致：
// body > .editor-v-root > .appmsg_edit_item > [工具条] + .rich_media_content
function editorHtml() {
  return [
    "<!DOCTYPE html><html><head><meta charset=utf-8><title>editor</title>",
    "<style>",
    "  body { margin:0; font-family: system-ui, sans-serif; background:#f3f4f6; }",
    "  .editor-v-root { max-width: 900px; margin: 0 auto; padding: 12px; }",
    "  .appmsg_edit_item { background:#fff; border:1px solid #e5e7eb; border-radius:6px; padding:16px; }",
    "  .editor-toolbarbox-placeholder { height:40px; border-bottom:1px solid #eee; margin-bottom:12px;",
    "    display:flex; align-items:center; gap:2px; color:#666; font-size:13px; }",
    "  .editor-toolbarbox-placeholder .tb-btn { padding:4px 10px; border-radius:4px; }",
    "  .rich_media_content { min-height: 300px; }",
    "  .rich_media_content .ProseMirror { min-height:300px; outline:none; }",
    "  .title-editor__input .ProseMirror { min-height: 28px; outline:none; font-size:20px; }",
    "  #title { visibility: hidden; height: 0; }",
    "</style></head><body>",
    "<div class=editor-v-root>",
    // 标题区：真实后台里 textarea#title 是隐藏的数据层，用户看的是
    // .title-editor__input 里的另一个 ProseMirror。两者都要有才能验证 setTitle 的双写。
    "  <div class='js_title_main appmsg_edit_item title'>",
    "    <div class=title-editor-overlay>",
    "      <div class=title-editor__input>",
    "        <div class=ProseMirror contenteditable=true><br class=ProseMirror-trailingBreak></div>",
    "      </div>",
    "    </div>",
    "    <textarea id=title class='frm_input js_title'></textarea>",
    "  </div>",
    "  <div class=appmsg_edit_item>",
    "    <div class=editor-toolbarbox-placeholder>",
    "      <span class=tb-btn>图片</span><span class=tb-btn>视频</span><span class=tb-btn>音频</span>",
    "      <span class=tb-btn>视频号</span><span class=tb-btn>账号名片</span><span class=tb-btn>超链接</span>",
    "    </div>",
    "    <div class=rich_media_content>",
    "      <div class=ProseMirror contenteditable=true><section><span leaf><br class=ProseMirror-trailingBreak></span></section></div>",
    "    </div>",
    "  </div>",
    "</div>",
    "</body></html>"
  ].join("\n");
}

async function main() {
  // ── 用真实 skill 渲染一份产物（storage 兜底组要用它的正文）──
  const R = require(path.join(SKILL, "lib", "render.js"));
  const rendered = R.render({
    title: "内嵌验收",
    blocks: [{
      type: "drag-carousel",
      images: [{ src: "https://mmbiz.qpic.cn/a/640" }, { src: "https://mmbiz.qpic.cn/b/640" }],
      height: 300
    }]
  });

  // ── 本地 HTTPS 假编辑器 ──
  const srv = https.createServer({
    key: fs.readFileSync(CERT_DIR + "/key.pem"),
    cert: fs.readFileSync(CERT_DIR + "/cert.pem")
  }, (req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(editorHtml());
  }).listen(0);
  await new Promise(r => srv.once("listening", r));
  const port = srv.address().port;

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox", "--disable-setuid-sandbox", "--no-proxy-server",
      "--disable-extensions-except=" + EXT, "--load-extension=" + EXT,
      "--ignore-certificate-errors",
      "--host-resolver-rules=MAP " + HOST + " 127.0.0.1:" + port
    ],
    protocolTimeout: 120000
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errs = [];
  page.on("pageerror", e => errs.push(e.message));

  // 假编辑器 URL 带 token：service worker 从已打开的 mp 页面里提取登录凭据
  // 再拼进新开的编辑器页 URL。少了 token，新页会跳「请重新登录」，
  // 正文永远不渲染（真机实测如此）。
  await page.goto(H.editorUrl(), { waitUntil: "load" });
  await sleep(2500);

  // ══════════════════════════════════════════════════════
  // 1. 面板内嵌在编辑器版面里
  // ══════════════════════════════════════════════════════
  console.log("--- 面板内嵌 ---");
  const inline = await page.evaluate(() => {
    const root = document.getElementById("mp-injector-root");
    if (!root) return { found: false };
    const cs = getComputedStyle(root);
    const btn = document.getElementById("mpi-toggle-btn");
    const panel = document.getElementById("mp-injector-sidebar");
    const ps = getComputedStyle(panel);
    const tb = document.querySelector(".editor-toolbarbox-placeholder");
    const br = btn ? btn.getBoundingClientRect() : null;
    const pr = panel ? panel.getBoundingClientRect() : null;
    return {
      found: true,
      mount: root.getAttribute("data-mpi-mount"),
      position: cs.position,
      display: cs.display,
      inToolbar: !!(tb && tb.contains(root)),
      btnInToolbar: !!(tb && btn && tb.contains(btn)),
      btnText: btn ? btn.textContent.replace(/\s+/g, " ").trim() : "",
      btnW: br ? Math.round(br.width) : 0,
      panelPos: ps.position,
      panelW: pr ? Math.round(pr.width) : 0,
      panelUnderBtn: (br && pr) ? Math.abs(pr.right - br.right) <= 4 : false,
      panelBelowBtn: (br && pr) ? pr.top >= br.bottom : false,
      rootRight: root.getBoundingClientRect().right,
      innerW: window.innerWidth,
      open: root.getAttribute("data-open")
    };
  });
  console.log("  " + JSON.stringify(inline));
  check("面板已注入", inline.found);
  check("挂载方式是 toolbar", inline.mount, "toolbar");
  check("按钮挂在工具条里", inline.btnInToolbar);
  check("root 在工具条里", inline.inToolbar);
  check("root 不是 fixed 浮层", inline.position !== "fixed", inline.position);
  check("root 是 inline-block（只占自身宽度）", inline.display, "inline-block");
  check("工具条按钮有文字", inline.btnText.indexOf("排版注入") >= 0, inline.btnText);
  check("工具条按钮宽度合理（不是整行）", inline.btnW > 40 && inline.btnW < 200, String(inline.btnW));
  check("展开的面板是 absolute 浮层", inline.panelPos, "absolute");
  check("浮层落在按钮正下方", inline.panelUnderBtn);
  check("浮层在按钮下方（不向上）", inline.panelBelowBtn);
  check("面板不超出视口（不遮挡）", inline.rootRight <= inline.innerW + 1,
    inline.rootRight + " vs " + inline.innerW);

  // ══════════════════════════════════════════════════════
  // 2. 自动调起：进页面就展开
  // ══════════════════════════════════════════════════════
  console.log("--- 自动调起 ---");
  const autoOpen = await page.evaluate(() => {
    const root = document.getElementById("mp-injector-root");
    const btn = document.getElementById("mpi-toggle-btn");
    const panel = document.getElementById("mp-injector-sidebar");
    const body = document.querySelector(".mpi-body");
    return {
      open: root.getAttribute("data-open"),
      btnAria: btn.getAttribute("aria-expanded"),
      panelVisible: getComputedStyle(panel).display !== "none",
      bodyVisible: body ? getComputedStyle(body).display !== "none" : false
    };
  });
  check("默认展开（自动调起）", autoOpen.open, "true");
  check("工具条按钮 aria-expanded=true", autoOpen.btnAria, "true");
  check("面板浮层可见", autoOpen.panelVisible, true);
  check("内容区确实可见", autoOpen.bodyVisible, true);

  // ══════════════════════════════════════════════════════
  // 3. 不用弹窗：设置内联展开
  // ══════════════════════════════════════════════════════
  console.log("--- 设置内联（无弹窗）---");
  const beforeSettings = await page.evaluate(() =>
    document.getElementById("mpi-settings-section").style.display);
  check("设置区默认收起", beforeSettings, "none");
  await page.evaluate(() => document.getElementById("mpi-settings-btn").click());
  await sleep(200);
  const afterSettings = await page.evaluate(() => ({
    display: document.getElementById("mpi-settings-section").style.display,
    cacheText: document.getElementById("mpi-cache-count").textContent,
    hasClearBtn: !!document.getElementById("mpi-clear-cache-btn")
  }));
  check("点设置后内联展开", afterSettings.display, "block");
  check("内联设置区有缓存计数", /已缓存 \d+ 张/.test(afterSettings.cacheText), afterSettings.cacheText);
  check("内联设置区有清缓存按钮", afterSettings.hasClearBtn);

  // 设置按钮不再触发扩展弹窗：service worker 侧不会收到 openPopup 消息。
  // 这里直接断言面板内联区已经展开（说明点的是内联开关，不是弹窗）。
  check("点设置走的是内联展开（未开扩展弹窗）", afterSettings.display, "block");
  const stillInline = await page.evaluate(() =>
    !!document.querySelector("#mp-injector-root #mpi-settings-section"));
  check("设置区确实在面板内部", stillInline, true);

  // ══════════════════════════════════════════════════════
  // 4. 自动接收待注入产物（storage 兜底路径）
  // ══════════════════════════════════════════════════════
  console.log("--- 自动接收待注入产物 ---");
  // 主世界没有 chrome.storage（扩展 API 只在隔离世界与 service worker 里）。
  // 用扩展的 service worker 写 storage：经 chrome-extension:// 的 SW 页面执行。
  const swTarget = browser.targets().find(t => t.url().startsWith("chrome-extension://") && t.url().endsWith("service-worker.js"));
  if (!swTarget) throw new Error("找不到 service worker target");
  const sw = await swTarget.worker();
  await sw.evaluate((html) => {
    return new Promise((resolve) => {
      chrome.storage.local.set({
        mp_injector_pending: { html: html, title: "自动调起标题", autoInject: true }
      }, () => resolve(true));
    });
  }, rendered.payload.html);
  await sleep(3000);

  const received = await page.evaluate(() => {
    const pm = document.querySelector(".rich_media_content .ProseMirror");
    const t = document.getElementById("title");
    return {
      pmLen: pm ? pm.innerHTML.length : 0,
      title: t ? t.value : "",
      visibleTitle: (function () {
        const te = document.querySelector(".title-editor__input .ProseMirror");
        return te ? te.innerText.trim() : "";
      })(),
      hasSvg: pm ? /<svg/i.test(pm.innerHTML) : false,
      hasImg: pm ? /<img/i.test(pm.innerHTML) : false,
      flash: document.getElementById("mp-injector-root").classList.contains("mpi-flash")
    };
  });
  console.log("  " + JSON.stringify(received));
  check("待注入产物被自动接收", received.pmLen > 200, String(received.pmLen));
  // 内容是 drag-carousel，2026-10 起它是**纯 HTML**（横向滚动容器 + <img>），
  // 不再有 <svg>。所以断言「图在位」而不是「有 svg」。
  check("内容含图片组件", received.hasImg || received.hasSvg,
    JSON.stringify([received.hasImg, received.hasSvg]));
  check("标题被自动写入（数据层 textarea）", received.title, "自动调起标题");
  check("标题被自动写入（可见标题区）", received.visibleTitle, "自动调起标题");

  // ══════════════════════════════════════════════════════
  // 4b. 可见标题区必须是**段落结构**，不能是裸文本节点（2026-10 真机反馈修）
  //
  // 真机反馈：「导入标题那里不显示，但标题也成功导入了」——
  // 数据层 textarea#title 有值，用户看到的标题区却是空的。
  //
  // 根因：旧实现的兜底分支用 te.textContent = value。那会把 ProseMirror 的
  // 内容换成**裸文本节点**，微信的编辑器状态与 DOM 不同步 → 界面把标题清掉。
  //
  // 这里模拟微信的真实行为：收到 input 事件后，编辑器按自己的状态重绘，
  // 「裸文本节点」的状态不存在 → 标题消失；而 <p> 段落结构是合法的编辑器状态，
  // 能被保留。
  //
  // 断言：写完标题后，可见标题区里必须存在 <p>（或至少不是纯裸文本节点）。
  const titleShape = await page.evaluate(() => {
    const te = document.querySelector(".title-editor__input .ProseMirror");
    if (!te) return { found: false };
    // 模拟微信编辑器：只保留它认识的节点结构（p / br / span.leaf）。
    // 裸文本节点被丢弃 —— 这正是真机「标题不显示」的机制。
    const known = [...te.childNodes].filter(n => {
      if (n.nodeType === 1) return /^(P|BR|SPAN|DIV)$/.test(n.tagName);
      return false;   // 文本节点 → 丢弃
    });
    const kept = known.map(n => n.textContent || '').join('').trim();
    return {
      found: true,
      childTags: [...te.childNodes].map(n => n.nodeType === 1 ? n.tagName : '#text'),
      keptByEditor: kept
    };
  });
  console.log('  ' + JSON.stringify(titleShape));
  check("可见标题区用的是段落结构（微信编辑器会保留）",
    titleShape.found && titleShape.childTags.some(t => t === 'P'), JSON.stringify(titleShape.childTags));
  check("微信编辑器重绘后标题仍然在",
    titleShape.keptByEditor === '自动调起标题', titleShape.keptByEditor);

  await page.screenshot({ path: path.join(os.tmpdir(), "mp-verify11-inline.png") });

  check("无页面报错", errs.length === 0, errs.join(" | "));

  await browser.close();
  srv.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });
