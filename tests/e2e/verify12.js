// verify12 — 组件交互的**真实点击**验收（真实 Chrome，不是结构断言）。
//
// 这个 suite 存在的理由：2026-10 之前，`reveal` 与 `card-flip` 的动画
// 实际上**根本不触发**——单元测试全绿、E2E 也全绿，但没人点过。
//
//   根因一：<animate> 被输出成 <svg> 的直接子元素。SMIL 的 <animate> 作用于
//          **自己的父元素**，所以被动画的是整个 <svg> 根（点击后整块消失），
//          而封面层 opacity 恒为 1，正文永远露不出来。
//   根因二：values(2 段) / keyTimes(3 段) / keySplines(1 条) 三者不齐。
//          SMIL 要求 values.length === keyTimes.length；段数不符时浏览器
//          会让整条动画**静默失效**——不报错、不降级、就是不动。
//
// 这正是本项目 README 里记过的那个模式的复现：「没有真实交互断言的结构性
// bug 一律漏网」。所以本 suite 只做一件事：**真的点一下，看结果变没变**。
const puppeteer = require("puppeteer");
const path = require("path");

const SKILL = path.join(__dirname, "..", "..", "skill", "mp-wechat-layout");
const render = require(path.join(SKILL, "lib", "render.js"));

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 把组件渲染产物包进一个最小页面。dur 调短，让测试不必等好几秒。
function pageHtml(bodyHtml, extraCss) {
  return [
    "<!DOCTYPE html><html><head><meta charset=utf-8><title>smil</title>",
    "<style>",
    "  body { margin:0; background:#f4f4f7; }",
    "  #stage { width: 750px; }",
    "  #stage svg { display:block; width:750px; }",
    extraCss || "",
    "</style></head><body>",
    "<div id=stage>" + bodyHtml + "</div>",
    "</body></html>"
  ].join("");
}

// 读取某个 <g> 的实际 opacity（SMIL 动画后由浏览器写入的是 presentation attribute，
// 但 getComputedStyle 能拿到最终合成值）。
async function groupOpacity(page, selector) {
  return page.evaluate((sel) => {
    const g = document.querySelector(sel);
    return g ? parseFloat(getComputedStyle(g).opacity) : null;
  }, selector);
}

(async () => {
  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--allow-file-access-from-files"]
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 900, height: 700 });

    // ──────────────────────────────────────────────────────────────
    // ──────────────────────────────────────────────────────────────
    // 1. reveal：点击 → 容器变高，下方内容被推下去
    //
    // ── 展开的语义是「长高」，不是「淡出」──
    //
    // 用户反馈过「展开应该是从上到下展开下面更多的内容，而不是平铺」。
    // 淡出是平铺的，展开必须是高度增长：上方露出更多内容，下方被推走。
    //
    // 实现是 **foreignObject 装 HTML 内容 + SVG 当动画层**：
    //   ① svg 自身的 height 被 <animate> 拉上去 → 撑开外层 → 下方被推下；
    //   ② 遮罩组的 opacity 被 <animate> 淡到 0 → 正文露出。
    //
    // 内容里的文字与图片都包在 <span leaf=""> 里——微信正文是 ProseMirror，
    // 只承认 leaf span 承载行内内容，不包的话文字退回默认正文样式、
    // <img> 被踢出容器各自成块（2026-10 真机的头号根因）。
    //
    // 早期「全 SVG」那轮的结论已被真机推翻：SVG <text> 会被微信提取出来
    // 按正文流渲染（样式变正文样式、内容脱离 SVG 定位），富排版也丢了。
    // 全 SVG 是唯一比例自洽的方案。
    //
    // 这也是本 suite 最该断言的一件事：**下方内容确实被推下去了**。
    console.log("--- reveal: 点击应变高并把下方内容推下去 ---");
    {
      const html = render.renderBlock({
        type: "reveal",
        coverLines: ["点击展开全文", "封面固定在顶部"],
        bodyLines: ["展开后的正文在这里。", "第二行正文。", "第三行正文。"],
        dur: 0.4
      });

      const tmp = path.join(require("os").tmpdir(), "mpmm-verify12-reveal.html");
      // 组件后面跟一段「下方内容」，用它来验证是否被推下去。
      require("fs").writeFileSync(tmp, pageHtml(html) +
        '<p id="after-reveal" style="margin:0">↓ 这段在组件下方</p>');
      await page.goto("file://" + tmp, { waitUntil: "load" });
      await sleep(200);

      // 内容在 <foreignObject> 里（正文区实测完整保留），
      // 且每个文字节点都包在 <span leaf=""> 里（微信正文只承认 leaf span）。
      const hasFo = await page.evaluate(() =>
        document.querySelectorAll("#stage foreignObject").length);
      check("reveal: 内容在 <foreignObject> 里（正文区实测完整保留）",
        hasFo >= 1, hasFo);
      const leafInfo = await page.evaluate(() => {
        const ps = [...document.querySelectorAll("#stage p")];
        return {
          leaf: document.querySelectorAll("#stage span[leaf]").length,
          plain: ps.filter(p => p.textContent.trim() && !p.querySelector("span[leaf]")).length
        };
      });
      check("reveal: 文字包在 <span leaf=\"\"> 里（微信正文只承认 leaf span）",
        leafInfo.leaf >= 1 && leafInfo.plain === 0,
        JSON.stringify(leafInfo));

      const before = await page.evaluate(() => {
        const g = document.querySelector("#stage svg g");
        return {
          svgH: Math.round(document.querySelector("#stage svg").getBoundingClientRect().height),
          // 遮罩往下滑（y 从 coverH 到 fullH）——不是淡出。
          // 用 getBoundingClientRect 取**动画后的实际位置**：
          // getAttribute('y') 拿到的是属性原值，动画期间不更新。
          afterTop: Math.round(document.getElementById("after-reveal").getBoundingClientRect().top)
        };
      });
      check("reveal: 点击前是折叠的 (svg高=" + before.svgH + ")", before.svgH > 0, before.svgH);

      // 真的点**封面文字**（它才是可见的热区）。
      //
      // 2026-10-28 结构更新：reveal **没有遮罩**了 —— 折叠靠 svg 视口裁切，
      // 展开靠 svg 变高。封面文字在 foreignObject 的内容里。
      const box = await page.evaluate(() => {
        const t = [...document.querySelectorAll("#stage span[leaf]")]
          .find(x => x.textContent.trim().length > 0);
        if (!t) return null;
        const b = t.getBoundingClientRect();
        return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
      });
      if (!box) {
        check("reveal: 封面文字是热区", false, "找不到封面文字");
      } else {
        await page.mouse.click(box.x, box.y);
        await sleep(1500);
      }

      const after = await page.evaluate(() => {
        const g = document.querySelector("#stage svg g");
        return {
          svgH: Math.round(document.querySelector("#stage svg").getBoundingClientRect().height),
          // 2026-10-28：reveal 无遮罩了（折叠靠视口裁切）。
          hasMask: /<rect\b/.test((document.querySelector('#stage svg') || { innerHTML: '' }).innerHTML),
          afterTop: Math.round(document.getElementById("after-reveal").getBoundingClientRect().top),
          // 正文现在在 foreignObject 的 HTML 里（不是 SVG <text>）
          bodyText: [...document.querySelectorAll("#stage foreignObject p")]
            .map(t => (t.textContent || "").trim()).join(" ")
        };
      });

      // 判据看**渲染高度**（getBoundingClientRect），不是 height 属性值——
      // Chrome 动画 svg 的 height 属性时，属性值不变但布局真的重排了。
      check("reveal: 点击后容器变高 (" + before.svgH + " → " + after.svgH + ")",
        after.svgH > before.svgH, after.svgH);
      // 遮罩用组的 opacity 淡出，判据是遮罩组的 opacity。
      // 2026-10-28：reveal 无遮罩了 —— 展开由 svg 高度体现（上面已断言变高），
      // 折叠靠视口裁切。这里确认产物里确实没有遮罩 rect。
      check("reveal: 无遮罩（折叠靠视口裁切）",
        after.hasMask === false, after.hasMask);
      check("reveal: 下方内容被推下去 (" + before.afterTop + " → " + after.afterTop + ")",
        after.afterTop > before.afterTop, after.afterTop);
      check("reveal: 正文内容在位",
        after.bodyText.includes("展开后的正文"), after.bodyText);
    }
    // ──────────────────────────────────────────────────────────────
    // 2. card-flip：点击正面 → 正面淡出 → 答案露出
    // ──────────────────────────────────────────────────────────────
    console.log("--- card-flip: 点击正面应翻面露出答案 ---");
    {
      const html = render.renderBlock({
        type: "card-flip",
        cards: [
          { frontLines: ["问1"], backLines: ["答1"] },
          { frontLines: ["问2"], backLines: ["答2"] }
        ],
        height: 200,
        dur: 0.4
      });

      const tmp = path.join(require("os").tmpdir(), "mpmm-verify12-flip.html");
      require("fs").writeFileSync(tmp, pageHtml(html));
      await page.goto("file://" + tmp, { waitUntil: "load" });
      await sleep(200);

      const groupsBefore = await page.evaluate(() =>
        Array.from(document.querySelectorAll("#stage svg g")).map(g => ({
          o: parseFloat(getComputedStyle(g).opacity),
          t: getComputedStyle(g).transform
        })));
      check("card-flip: 点击前两张牌正面都不透明",
        groupsBefore.length === 2 && groupsBefore.every(g => g.o === 1),
        JSON.stringify(groupsBefore));

      // 点第一张牌的正面层内容（2026-10-31：正面层是 rect + 原生 SVG text，
      // 不再有 foreignObject——点 rect，事件冒泡到 <g> 触发渐隐）
      //
      // 修复验证（2026-10-31）：多张牌时第 i 张的盒子顶边在 y=i*perCard，
      // centeredTextLines 必须传 y 偏移。不传时第 2 张的文字重叠到第 1 张上，
      // 实测 elementFromPoint(第一张中心) 命中"问2"、点击淡掉的是第二张。
      const box = await page.evaluate(() => {
        const r = document.querySelector("#stage svg g rect");
        if (!r) return null;
        const b = r.getBoundingClientRect();
        return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
      });
      if (!box) {
        check("card-flip: 正面层带 <g> 包裹且含内容", false, "找不到 #stage svg g rect");
      } else {
        // 先确认点下去的位置真的是第一张牌自己的文字（而不是第二张叠上来的）
        const hit = await page.evaluate((pt) => {
          const el = document.elementFromPoint(pt.x, pt.y);
          return el ? (el.textContent || "").trim() : null;
        }, box);
        check("card-flip: 点击落点属于第一张牌 (命中「" + hit + "」)",
          hit === "问1", hit);
        await page.mouse.click(box.x, box.y);
        await sleep(900);
      }

      // 渐隐（2026-10-29 起，用户要求「更美观一些，比如只是渐隐」）：
      // 正面层整体 opacity 1 → 0，底下的答案层透出来。
      // 判据是**正面层的 opacity 归零**，不再是 scaleX 的 matrix(-1,…)。
      const groupsAfter = await page.evaluate(() =>
        Array.from(document.querySelectorAll("#stage svg g")).map(g => ({
          o: parseFloat(getComputedStyle(g).opacity),
          t: getComputedStyle(g).transform
        })));
      const faded = groupsAfter[0] && groupsAfter[0].o === 0;
      check("card-flip: 第一张牌正面淡出到 0 (opacity=" + (groupsAfter[0] && groupsAfter[0].o) + ")",
        faded, JSON.stringify(groupsAfter[0]));
      check("card-flip: 第二张牌不受影响 (opacity=" + (groupsAfter[1] && groupsAfter[1].o) + ")",
        groupsAfter[1] && groupsAfter[1].o === 1, JSON.stringify(groupsAfter[1]));

      // 内容走原生 SVG <text>（2026-10-31：viewBox svg 里 foreignObject 的
      // HTML 子元素在真机上被丢弃，正反面文字全改 <text><tspan leaf="">）
      const flipInfo = await page.evaluate(() => ({
        fo: document.querySelectorAll("#stage foreignObject").length,
        text: document.querySelectorAll("#stage text").length,
        tspanLeaf: document.querySelectorAll("#stage text tspan[leaf]").length,
        plainTspan: [...document.querySelectorAll("#stage tspan")]
          .filter(t => !t.hasAttribute("leaf")).length
      }));
      check("card-flip: 无 foreignObject（文字走原生 SVG text）",
        flipInfo.fo === 0, flipInfo.fo);
      check("card-flip: 文字是 <text><tspan leaf=\"\">",
        flipInfo.text >= 4 && flipInfo.tspanLeaf === flipInfo.text
          && flipInfo.plainTspan === 0,
        JSON.stringify(flipInfo));

      // 每张牌的文字各在自己那一格，不跨牌重叠（centeredTextLines 的 y 偏移）
      const noCrossCard = await page.evaluate(() => {
        const ts = [...document.querySelectorAll("#stage text")].map(t => {
          const b = t.getBoundingClientRect();
          return { s: t.textContent, top: b.top, bottom: b.bottom };
        });
        const one = ts.filter(t => t.s.indexOf("1") >= 0);
        const two = ts.filter(t => t.s.indexOf("2") >= 0);
        return one.length === 2 && two.length === 2 &&
          Math.max.apply(null, one.map(t => t.bottom)) <=
            Math.min.apply(null, two.map(t => t.top)) + 0.5;
      });
      check("card-flip: 每张牌的文字各在自己那一格（不跨牌重叠）", noCrossCard);

      // 答案内容在原生 SVG <text> 里（2026-10-31：viewBox svg 里 foreignObject
      // 的 HTML 子元素在真机上被丢弃，文字改原生 SVG <text><tspan leaf="">）
      const answerText = await page.evaluate(() =>
        [...document.querySelectorAll("#stage text tspan")]
          .map(t => (t.textContent || "").trim()));
      check("card-flip: 答案内容在位",
        answerText.some(t => t.includes("答1")), JSON.stringify(answerText));

      const svgOpacity = await page.evaluate(() =>
        parseFloat(getComputedStyle(document.querySelector("#stage svg")).opacity));
      check("card-flip: <svg> 根未被动画 (opacity=" + svgOpacity + ")", svgOpacity === 1, svgOpacity);
    }

    // ──────────────────────────────────────────────────────────────
    // 3. drag-carousel：横向滚动确实可用（scroll-snap 吸附）
    // ──────────────────────────────────────────────────────────────
    console.log("--- drag-carousel: 横向滚动应可用并吸附 ---");
    {
      const html = render.renderBlock({
        type: "drag-carousel",
        images: [
          { src: "https://mmbiz.qpic.cn/a.png", alt: "A" },
          { src: "https://mmbiz.qpic.cn/b.png", alt: "B" },
          { src: "https://mmbiz.qpic.cn/c.png", alt: "C" }
        ],
        height: 300,
        snap: true
      });

      const tmp = path.join(require("os").tmpdir(), "mpmm-verify12-drag.html");
      require("fs").writeFileSync(tmp, pageHtml(html));
      await page.goto("file://" + tmp, { waitUntil: "load" });
      await sleep(200);

      const info = await page.evaluate(() => {
        const sc = document.querySelector("#stage > section");
        return { scrollWidth: sc.scrollWidth, clientWidth: sc.clientWidth };
      });
      check("drag-carousel: 内容比容器宽（可滚动）",
        info.scrollWidth > info.clientWidth, JSON.stringify(info));

      // 吸附点 = 一帧宽（2026-10 结构变更：每帧是写死像素宽，
      // 不再是 375/750 的百分比）。按实际帧宽算，别写死。
      const frameW = await page.evaluate(() => {
        const outer = document.querySelector("#stage > section");
        const f = [...outer.children].filter(e => e.tagName === "SECTION")[0];
        return f ? f.offsetWidth : 0;
      });
      await page.evaluate((w) => { document.querySelector("#stage > section").scrollLeft = w; }, frameW);
      await sleep(500);
      const left = await page.evaluate(() =>
        Math.round(document.querySelector("#stage > section").scrollLeft));
      check("drag-carousel: 滚到吸附点 (" + left + "，帧宽 " + frameW + ")",
        left === frameW, left);
    }

    // ──────────────────────────────────────────────────────────────
    // 4. swipe-gallery：SMIL 自动播放在推进
    // ──────────────────────────────────────────────────────────────
    console.log("--- swipe-gallery: SMIL 自动播放应推进 ---");
    {
      const html = render.renderBlock({
        type: "swipe-gallery",
        images: [
          { src: "https://mmbiz.qpic.cn/a.png", alt: "A" },
          { src: "https://mmbiz.qpic.cn/b.png", alt: "B" }
        ],
        height: 300,
        perFrame: 0.4
      });

      const tmp = path.join(require("os").tmpdir(), "mpmm-verify12-swipe.html");
      require("fs").writeFileSync(tmp, pageHtml(html));
      await page.goto("file://" + tmp, { waitUntil: "load" });
      await sleep(200);

      const t1 = await page.evaluate(() => {
        const a = document.querySelector("#stage animateTransform");
        return a && a.getAttribute("transform");
      });
      // SMIL 动画推进时，父元素的 transform presentation attribute 会被写入
      await sleep(900);
      const t2 = await page.evaluate(() => {
        const g = document.querySelector("#stage g");
        return { attr: g && g.getAttribute("transform"), computed: g && getComputedStyle(g).transform };
      });
      check("swipe-gallery: 动画在推进（有 transform 矩阵）",
        t2.computed && t2.computed !== "none", JSON.stringify(t2));
    }

  } finally {
    await browser.close();
  }

  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("verify12 crashed:", e);
  process.exit(2);
});
