// verify15 — 五个组件的**真实点击**验收（真实 Chrome）。
//
// 存在的理由：2026-10-25 之前，组件交互的 bug 一路绿灯通过，因为
//   · 单元测试只断言**字符串结构**（"产物里有 begin=\"click\""）
//   · E2E 里**没有任何一条真的点过组件**
// 结果是三个功能完全失效的 bug 长期潜伏：
//
//   ① <animateTransform> 写在热区 rect **内部** → SMIL 作用于自己的父元素，
//      于是动画的是那个透明热区，画面纹丝不动（tap-slider 点不翻帧）
//   ② reveal 用「动画 height 属性」实现展开 → **Chrome 不会重排
//      <svg>/<rect> 的 height 属性**，画面不动
//   ③ card-flip 的翻转动画挂在 <g> 上但点击命中不到
//
// 所以这个 suite 只做一件事：**真的点一下，看结果变没变**。
// 每个组件都断言「点击前后的可观测状态不同」——不看结构，只看行为。
const puppeteer = require("puppeteer");
const path = require("path");
const fs = require("fs");
const os = require("os");

const SKILL = path.join(__dirname, "..", "..", "skill", "mp-wechat-layout");
const render = require(path.join(SKILL, "lib", "render.js"));

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 用 data URI 当图片，页面不依赖网络
const FRAME = "data:image/svg+xml;base64," + Buffer.from(
  "<svg xmlns='http://www.w3.org/2000/svg' width='750' height='400'>" +
  "<rect width='750' height='400' fill='#123'/></svg>"
).toString("base64");

const IMAGES = [
  { src: FRAME, alt: "A" },
  { src: FRAME, alt: "B" },
  { src: FRAME, alt: "C" }
];

(async () => {
  const browser = await puppeteer.launch({ headless: "new", args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 800, height: 500 });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));

    async function mount(html) {
      const file = path.join(os.tmpdir(), "mpmm-v14-" + Date.now() + ".html");
      fs.writeFileSync(file,
        "<!DOCTYPE html><html><body style='margin:0;background:#fff'>" +
        "<div style='width:600px'>" + html + "</div></body></html>");
      await page.goto("file://" + file, { waitUntil: "load" });
      await sleep(300);
      return file;
    }

    // ── 1. drag-carousel：横向滚动 ──────────────────────────────
    console.log("--- drag-carousel: 横向滚动应可用 ---");
    {
      const html = render.renderBlock({
        type: "drag-carousel", images: IMAGES, height: 300, snap: true
      });
      await mount(html);
      const r = await page.evaluate(async () => {
        const sc = document.querySelector("div > section");
        const before = sc.scrollLeft;
        sc.scrollLeft = 600;
        await new Promise(r => setTimeout(r, 400));
        return { before, after: Math.round(sc.scrollLeft), scrollable: sc.scrollWidth > sc.clientWidth };
      });
      check("drag-carousel: 内容比容器宽（可滚动）", r.scrollable, JSON.stringify(r));
      check("drag-carousel: 能横向滚动 (" + r.before + " → " + r.after + ")", r.after > r.before, r.after);
    }

    // ── 2. swipe-gallery：SMIL 自动播放应推进 ────────────────────
    console.log("--- swipe-gallery: SMIL 应自动推进 ---");
    {
      const html = render.renderBlock({
        type: "swipe-gallery", images: IMAGES, height: 300, perFrame: 0.5, showDots: true
      });
      await mount(html);
      const seen = new Set();
      for (let i = 0; i < 8; i++) {
        await sleep(200);
        const t = await page.evaluate(() => {
          const g = document.querySelector("g");
          const dot = document.querySelector("circle");
          return getComputedStyle(g).transform + "|" + getComputedStyle(dot).opacity;
        });
        seen.add(t);
      }
      check("swipe-gallery: 动画在推进（多帧不同）", seen.size >= 2, seen.size + " 帧");
    }

    // ── 3. tap-slider：点击热点应翻帧 ──────────────────────────
    //
    // ★ 判据为什么从「位移」改成「目标帧点亮 + 点哪切哪」★（2026-11-13）
    //
    // 2026-11-05 起 tap-slider / tap-switch 换掉了「横移条带 + 多条 sibling
    // 动画」的旧结构：Chrome 实测点任何热区都**跳末帧**（多条动画挂在同一条
    // 条带上，引擎分不清哪条该响应这次点击；隔离实验见
    // tests/t_skill_components.js 与 tap-switch.js 头注释）。现在的机制是
    // **帧层叠放**：每帧一个 <g>，层内一条 begin="click" 的 opacity 触发动画，
    // 热区也在该层内 —— 靠 SMIL 的祖先链规则做到「点第 i 个热区只切到第 i 帧」。
    //
    // 于是**组件里根本没有 translate 了**，getComputedStyle(g).transform 恒为
    // "none"：旧判据（transform 变负）测的是已经不存在的机制，不是组件坏了。
    // 新判据换成行为层：
    //   · 「目标帧点亮」  = 点击真的有可见效果（旧判据的等价物）；
    //   · 「点哪切哪」    = 点第 i 个热区只有第 i 帧亮 —— **比旧判据更强**：
    //     旧判据只看 transform 变没变，「跳末帧」那个 bug 它照样绿。
    //
    // 两轮各点一个热区、各自重新 mount：分开测「点第 i 个 → 只有第 i 个亮」，
    // 不受「深层帧亮着时盖住浅层」这条 SMIL 平台限制（同 zone-flip）干扰。
    console.log("--- tap-slider: 点击热点应翻帧 ---");
    {
      const html = render.renderBlock({
        type: "tap-slider", images: IMAGES, height: 300, transition: 0.4
      });

      // 点第 idx 个热区 → 返回点击前后各帧层的 opacity 与圆点信息
      async function tapAndRead(idx) {
        await mount(html);
        return page.evaluate(async (i) => {
          const svg = document.querySelector("svg");
          // 帧层 = svg 的直属 <g> 里带 opacity 触发动画的那些
          // （2026-11-14 起圆点住在帧层内，不再有独立的圆点 <g>）
          const layers = Array.from(svg.querySelectorAll(":scope > g"))
            .filter(g => g.querySelector('animate[attributeName="opacity"]'));
          const rects = Array.from(svg.querySelectorAll("rect")); // 三个透明热区
          const dots = layers.map(g => g.querySelector(":scope > circle"));
          const opac = () => layers.map(g => parseFloat(getComputedStyle(g).opacity));
          // 叠放顺序 = 文档序：最上面那个 opacity > 0.9 的帧层就是视觉上
          // 盖住其它层的那一层（它连同自己的圆点画在更早的层之上）。
          const top = arr => {
            let t = -1;
            arr.forEach((o, k) => { if (o > 0.9) t = k; });
            return t;
          };
          const before = opac();
          const beforeTop = top(before);
          rects[i].dispatchEvent(new MouseEvent("click", { bubbles: true }));
          await new Promise(r => setTimeout(r, 900));
          const after = opac();
          const afterTop = top(after);
          return {
            before, after,
            beforeTop, afterTop,
            layers: layers.length, rects: rects.length,
            dotCx: dots.map(c => c ? c.cx.baseVal.value : null),
            dotOpacity: dots.map(c => c ? parseFloat(getComputedStyle(c).opacity) : null),
            dotPointerEvents: dots.map(c => c ? getComputedStyle(c).pointerEvents : null),
            afterDotCx: dots[afterTop] ? dots[afterTop].cx.baseVal.value : null,
          };
        }, idx);
      }

      const last = await tapAndRead(IMAGES.length - 1);
      check("tap-slider: 帧层数 = 图片数", last.layers === IMAGES.length, last.layers);
      check("tap-slider: 热区数 = 图片数", last.rects === IMAGES.length, last.rects);
      check("tap-slider: 初始只有第 1 帧可见",
        last.before[0] === 1 && last.before.slice(1).every(o => o === 0),
        JSON.stringify(last.before));
      check("tap-slider: 点击后目标帧点亮（最后一帧 " +
        last.before[IMAGES.length - 1] + " → " + last.after[IMAGES.length - 1] + "）",
        last.after[IMAGES.length - 1] === 1, JSON.stringify(last.after));
      check("tap-slider: 点哪切哪（点末帧时中间帧没被点亮）",
        last.after[1] === 0, JSON.stringify(last.after));

      // ── 指示点跟随当前帧（2026-11-14 审计 F1 修复）──
      // 圆点住在各自帧层里、自身恒 opacity:1；视觉可见性由帧层 opacity 决定。
      // 判据 = 最上面那个可见帧层（文档序最后一个 opacity>0.9）的圆点 cx
      // 等于被点击帧的圆点 cx。点击 zone 3（末帧）与 zone 2（中间帧）各验一次。
      check("tap-slider: 每个帧层恰有一个指示圆点（圆点已并入帧层）",
        last.dotCx.length === IMAGES.length && last.dotCx.every(c => c !== null),
        JSON.stringify(last.dotCx));
      check("tap-slider: 圆点自身 opacity 恒为 1（可见性交给帧层动画）",
        last.dotOpacity.every(o => o === 1), JSON.stringify(last.dotOpacity));
      check("tap-slider: 圆点 pointer-events:none（点击穿透到热区）",
        last.dotPointerEvents.every(p => p === "none"), JSON.stringify(last.dotPointerEvents));
      check("tap-slider: 初始最上层可见帧 = 第 1 帧，圆点索引 0",
        last.beforeTop === 0 && last.dotCx[last.beforeTop] === last.dotCx[0],
        JSON.stringify({ top: last.beforeTop, cx: last.dotCx }));
      check("tap-slider: 点 zone 3 后最上层可见帧 = 第 3 帧，圆点索引 2",
        last.afterTop === IMAGES.length - 1
          && last.afterDotCx === last.dotCx[IMAGES.length - 1],
        JSON.stringify({ top: last.afterTop, cx: last.afterDotCx, dots: last.dotCx }));

      // 反向再点一次中间热区：每个热区都归自己的层，不是只有末帧能动
      const mid = await tapAndRead(1);
      check("tap-slider: 点中间热区 → 中间帧点亮、末帧不亮",
        mid.after[1] === 1 && mid.after[2] === 0, JSON.stringify(mid.after));
      check("tap-slider: 点 zone 2 后最上层可见帧 = 第 2 帧，圆点索引 1",
        mid.afterTop === 1 && mid.afterDotCx === mid.dotCx[1],
        JSON.stringify({ top: mid.afterTop, cx: mid.afterDotCx, dots: mid.dotCx }));
    }

    // ── 4. card-flip：点击正面应渐隐 ───────────────────────────
    //
    // 2026-10-29 起动效从 scaleX 翻面改成渐隐（用户要求「更美观一些，
    // 比如只是渐隐」）：正面层整体 opacity 1 → 0，答案层透出来。
    // 判据相应从「transform 变化」改成「opacity 归零」。
    console.log("--- card-flip: 点击正面应渐隐 ---");
    {
      const html = render.renderBlock({
        type: "card-flip",
        frontHtml: "<p>正面</p>",
        backHtml: "<p>背面</p>",
        width: 750, height: 300, dur: 0.4
      });
      await mount(html);
      const r = await page.evaluate(async () => {
        const g = document.querySelector("g");
        const before = parseFloat(getComputedStyle(g).opacity);
        // 2026-10-31：正面层是 rect + 原生 SVG text（无 foreignObject），点 rect
        // ——事件沿祖先链冒泡到 <g>，照样触发渐隐动画。
        g.querySelector("rect").dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await new Promise(r => setTimeout(r, 900));
        return { before, after: parseFloat(getComputedStyle(g).opacity) };
      });
      check("card-flip: 点击后正面淡出 (" + r.before + " → " + r.after + ")", r.after === 0, r.after);
    }

    // ── 4b. auto-carousel：无缝循环 + 指示点同步 ──────────────────
    console.log("--- auto-carousel: 应无缝循环且指示点同步 ---");
    {
      const html = render.renderBlock({
        type: "auto-carousel", images: IMAGES, height: 300, perFrame: 0.4, showDots: true
      });
      await mount(html);

      // 采样 transform 与圆点：帧位移与圆点必须同步
      const samples = [];
      for (let i = 0; i < 10; i++) {
        await sleep(180);
        samples.push(await page.evaluate(() => {
          const g = document.querySelector("g");
          const tx = Math.round(new DOMMatrix(getComputedStyle(g).transform).m41);
          const dots = Array.from(document.querySelectorAll("circle"))
            .map(c => parseFloat(getComputedStyle(c).opacity));
          return { tx, dots };
        }));
      }
      const txs = Array.from(new Set(samples.map(s => s.tx)));
      check("auto-carousel: 帧在推进 (" + txs.join("/") + ")", txs.length >= 3, txs.join("/"));

      // 每一帧都该有且只有一个圆点点亮
      const oneLit = samples.every(s => s.dots.filter(d => d > 0.5).length === 1);
      check("auto-carousel: 指示点与帧同步（始终恰好一个亮）", oneLit,
        JSON.stringify(samples.slice(0, 4).map(s => s.dots)));

      // 无缝：values 首尾相同
      const seamless = await page.evaluate(() => {
        const a = document.querySelector("animateTransform");
        const v = (a.getAttribute("values") || "").split(";");
        return v[0].trim() === v[v.length - 1].trim();
      });
      check("auto-carousel: values 首尾相同（无缝）", seamless);
    }

    // ── 5. reveal：点击应展开（不是平铺淡出）────────────────────
    console.log("--- reveal: 点击应展开 ---");
    {
      const html = render.renderBlock({
        type: "reveal",
        coverLines: ["点击展开"],
        bodyLines: ["正文第一行", "第二行"],
        height: 300, dur: 0.4
      });
      await mount(html);
      const r = await page.evaluate(async () => {
        const s = document.querySelector("svg");
        // 判据看**渲染高度**，不是 height 属性值：Chrome 动画 svg 的 height
        // 属性时属性值不变，但布局真的重排了（getBoundingClientRect 会变）。
        //
        // 2026-10-28：reveal **没有遮罩**了 —— 折叠靠 svg 视口裁切，
        // 展开靠 svg 变高。去掉遮罩的原因：SMIL 的 begin="click" 只对
        // 祖先链生效，遮罩 rect 内部的 animate 不会被「点击封面文字」触发
        // （封面文字是独立的 foreignObject，不在 rect 的后代链上）。
        //
        // 所以现在点**封面文字**本身。
        const before = {
          svgH: Math.round(s.getBoundingClientRect().height),
          hasMask: /<rect\b/.test(s.innerHTML)
        };
        const t = [...s.querySelectorAll("span[leaf]")]
          .find(x => x.textContent.trim().length > 0);
        if (t) {
          const tb = t.getBoundingClientRect();
          t.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        }
        await new Promise(r => setTimeout(r, 900));
        return {
          before,
          after: {
            svgH: Math.round(s.getBoundingClientRect().height),
            hasMask: /<rect\b/.test(s.innerHTML)
          }
        };
      });
      check("reveal: 点击后容器变高 (" + r.before.svgH + " → " + r.after.svgH + ")",
        r.after.svgH > r.before.svgH, r.after.svgH);
      check("reveal: 无遮罩（折叠靠视口裁切）",
        r.after.hasMask === false, r.after.hasMask);
    }

    check("组件交互：无 JS 报错", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    await browser.close();
  }

  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("verify15 crashed:", e); process.exit(2); });
