// verify9 — drag-carousel 真实触摸拖拽 E2E。
//
// 这条测试存在的原因：项目早期把「微信禁 JS」错误地推断成「没有 touch drag」，
// 于是只做了 SMIL 模拟轮播。实际上横向滚动是浏览器原生能力，纯 CSS 就能拖。
// 本套件用 CDP 派发**真实触摸事件序列**（不是 scrollTo），证明：
//   手指横滑 → 容器真的滚动 → scroll-snap 精确吸附到整帧边界。
//
// 用 CDP Input.dispatchTouchEvent 而不是把 scrollLeft 赋值：后者只能证明
// CSS 写对了，证明不了「拖得动」。
const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const http = require("http");
const fs = require("fs");
const os = require("os");

const EXT = path.join(__dirname, "..", "..", "plugin");
const SKILL = path.join(__dirname, "..", "..", "skill", "mp-wechat-layout");
const HOST = "mp.weixin.qq.com";
const CERT_DIR = path.join(__dirname, "certs");

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 用真实触摸事件把容器从第一帧滑到下一帧。返回滑动后的 scrollLeft。
async function touchSwipe(cdp, box, fromRatio, toRatio) {
  const cy = box.y + box.h / 2;
  const startX = box.x + box.w * fromRatio;
  const endX = box.x + box.w * toRatio;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y: cy }] });
  for (let i = 1; i <= 12; i++) {
    const x = startX + (endX - startX) * (i / 12);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x, y: cy }] });
    await sleep(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(700);
}

async function main() {
  // ── 用真实 skill 渲染一篇含 drag-carousel 的文章页 ──
  const R = require(path.join(SKILL, "lib", "render.js"));
  const doc = {
    title: "拖拽验证",
    blocks: [{
      type: "drag-carousel",
      images: [
        { src: "https://mmbiz.qpic.cn/sz_mmbiz_jpg/dc1/640" },
        { src: "https://mmbiz.qpic.cn/sz_mmbiz_jpg/dc2/640" },
        { src: "https://mmbiz.qpic.cn/sz_mmbiz_jpg/dc3/640" }
      ],
      height: 500
    }]
  };
  const rendered = R.render(doc);
  console.log("--- skill renders a drag-carousel page ---");
  check("compliance clean", rendered.compliance.errors.length === 0,
    JSON.stringify(rendered.compliance.errors.map(e => e.code)));
  check("body has no <script> in the block", /<script/i.test(rendered.payload.html) === false,
    rendered.payload.html.slice(0, 80));

  const articleServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(rendered.html);
  }).listen(0);
  await new Promise(r => articleServer.once("listening", r));
  const articleUrl = "http://127.0.0.1:" + articleServer.address().port + "/";

  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--no-proxy-server"],
    protocolTimeout: 90000
  });
  const page = await browser.newPage();
  // 移动视口 + 触摸，逼近微信内 H5 的真实环境
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errs = [];
  page.on("pageerror", e => errs.push(e.message));
  await page.goto(articleUrl, { waitUntil: "load" });
  await sleep(500);

  // ── 1. 容器真的可滚 ──
  const info = await page.evaluate(() => {
    const outer = [...document.querySelectorAll("section")]
      .find(s => getComputedStyle(s).overflowX === "scroll");
    if (!outer) return { found: false };
    const r = outer.getBoundingClientRect();
    const cs = getComputedStyle(outer);
    return {
      found: true, x: r.x, y: r.y, w: r.width, h: r.height,
      sw: outer.scrollWidth, cw: outer.clientWidth,
      // 2026-10 结构变更：帧**直接**是滚动容器的子元素（inline-block），
      // 不再有中间的轨道层（官方排版 skill 的横向滚动组件就是这么写的）。
      slides: [...outer.children].filter(e => e.tagName === "SECTION").length,
      snap: cs.scrollSnapType,
      overflowX: cs.overflowX,
      // 注意：用 offsetWidth 而不是 getBoundingClientRect。
      // 预览页为了模拟微信对 SVG 的缩放，整块套了 transform:scale(0.5)，
      // getBoundingClientRect 返回的是**缩放后**的尺寸，而 scrollWidth /
      // scrollLeft 是**未缩放**的布局值——两者比例不同，混用会得出错误结论。
      slideW: [...outer.children].filter(e => e.tagName === "SECTION")[0].offsetWidth,
      // 帧必须并排（同一行）且 x 递增——竖排就是滑动失效的直接症状。
      frameTops: [...outer.children].filter(e => e.tagName === "SECTION")
        .map(e => Math.round(e.getBoundingClientRect().top)),
      frameLefts: [...outer.children].filter(e => e.tagName === "SECTION")
        .map(e => Math.round(e.getBoundingClientRect().left))
    };
  });
  console.log("  " + JSON.stringify(info));
  check("scroll container found", info.found);
  check("overflow-x is scroll", info.overflowX, "scroll");
  check("scroll-snap is x mandatory", info.snap, "x mandatory");
  check("3 slides", info.slides, 3);
  check("content wider than viewport", info.sw > info.cw, info.sw + " vs " + info.cw);
  // 帧并排检查（2026-10 真机：竖排 = 滑动失效）
  check("各帧并排在同一行（不是竖排）",
    new Set(info.frameTops || []).size === 1, JSON.stringify(info.frameTops));
  check("各帧 x 递增（横向排列）",
    (info.frameLefts || []).every((x, i) => i === 0 || x > info.frameLefts[i - 1]),
    JSON.stringify(info.frameLefts));
  check("scrollWidth === 3 x frame", Math.abs(info.sw - info.slideW * 3) <= 3,
    info.sw + " vs " + info.slideW * 3);

  // ── 2. 真实触摸左滑 → 吸附到第 2 帧 ──
  const cdp = await page.target().createCDPSession();
  await touchSwipe(cdp, info, 0.85, 0.15);
  const after1 = await page.evaluate(() => {
    const o = [...document.querySelectorAll("section")].find(s => getComputedStyle(s).overflowX === "scroll");
    return o.scrollLeft;
  });
  console.log("  scrollLeft after swipe 1: " + Math.round(after1));
  check("finger swipe actually scrolled", after1 > 10, String(after1));
  check("snapped to frame 2", Math.abs(after1 - info.slideW) <= 4,
    after1 + " vs " + info.slideW);

  // ── 3. 再滑一次 → 第 3 帧 ──
  await touchSwipe(cdp, info, 0.85, 0.15);
  const after2 = await page.evaluate(() => {
    const o = [...document.querySelectorAll("section")].find(s => getComputedStyle(s).overflowX === "scroll");
    return o.scrollLeft;
  });
  console.log("  scrollLeft after swipe 2: " + Math.round(after2));
  check("second swipe advances", after2 > after1, after1 + " -> " + after2);
  check("snapped to frame 3", Math.abs(after2 - info.slideW * 2) <= 4,
    after2 + " vs " + info.slideW * 2);

  // ── 4. 反向滑回前一帧 ──
  await touchSwipe(cdp, info, 0.15, 0.85);
  const after3 = await page.evaluate(() => {
    const o = [...document.querySelectorAll("section")].find(s => getComputedStyle(s).overflowX === "scroll");
    return o.scrollLeft;
  });
  console.log("  scrollLeft after reverse: " + Math.round(after3));
  check("reverse swipe goes back", after3 < after2 + 4, after2 + " -> " + after3);

  // ── 5. 图片确实挂上了 ──
  //
  // 2026-10：drag-carousel 已改成**纯 HTML**（横向滚动容器 + <img>），
  // 不再有 <svg>；图片走 <img src> 且包在 <span leaf=""> 里
  // （SVG 图形上的 CSS background-image 连 Chrome 都不渲染）。
  const bg = await page.evaluate(() => {
    const img = document.querySelector("section section section img");
    return img ? (img.getAttribute("src") || "") + " | " +
      (img.parentElement && img.parentElement.hasAttribute("leaf") ? "leaf-wrapped" : "no-leaf") : "";
  });
  check("first frame carries the image (leaf-wrapped)",
    /mmbiz\.qpic\.cn/.test(bg) && /leaf-wrapped/.test(bg), bg.slice(0, 120));

  check("no page errors", errs.length === 0, errs.join(" | "));

  await browser.close();
  articleServer.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });
