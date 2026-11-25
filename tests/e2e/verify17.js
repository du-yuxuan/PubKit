// verify17 — 全组件交互的真机链路验收（走浏览器插件，不是裸 Chrome）。
//
// 与 verify4 的分工：那个证明 popup 快速注入这条链「内容能落进编辑器」；
// 这个证明**落进去之后每个组件的交互在编辑器里依然工作**——
// 用真实的扩展 + 真实的 popup 注入链路，然后在正文区里逐组件点。
//
// 2026-11 旧交接移除：文章页自带按钮 + bridge 已删（verify8/verify10 随之移除），
// 注入入口改为插件既有的 popup 快速注入（mpImport → SW 新开带 token 的编辑器页
// → 分槽投递 → 新页 content script 自动注入）；本 suite 的产物仍走真实
// skill 渲染，payload.html 原样进同一条插件管线。
//
// 为什么必须走插件：插件注入会做 SVG 净化（剥 id/class/href）、图片 URL 替换、
// CSS 内联化。裸 Chrome 里验过的组件，经这一轮管线后行为可能变
// （历史上「本地全绿、真机竖排」就是这么来的）。
//
// 覆盖既有 SVG 组件的点击行为：
//   reveal（展开变高）/ reveal+bounce（过冲回落）/ card-flip（渐隐）/
//   swipe-gallery（自动播放在推进）/ tap-slider + tap-switch（点热区切帧）/
//   layer-reveal（逐层淡出）/ wipe-reveal（逐条擦掉）/ frame-anim（轮流可见）/
//   popup-card（弹出/返回）
//
// 2026-11-13 新增能力的注入后探针（同样只看注入后的编辑器，不读本地 demo 页）：
//   door-reveal（真鼠标点左/右半，门板 computed transform.m41 -677/+677）/
//   drag-carousel 纵向（4 帧 × 400 高、scroll-snap 吸附）/
//   drag-carousel framesPerView:2 + peek:8（帧宽 46%、下一帧露边）/
//   layout-box scroll:true（4 格 × 48.5%、8 条 caption、可横滑）/
//   auto-carousel 逐帧外链（3 个 fo 内 <a>、fo 外 0 个）
const puppeteer = require("puppeteer");
const path = require("path");
const https = require("https");
const fs = require("fs");
const H = require("./lib/fresh-editor.js");

const EXT = path.join(__dirname, "..", "..", "plugin");
const SKILL = path.join(__dirname, "..", "..", "skill", "mp-wechat-layout");
const HOST = "mp.weixin.qq.com";
const CERT_DIR = path.join(__dirname, "certs");
const NL = String.fromCharCode(10);

function editorHtml() {
  return [
    "<!DOCTYPE html><html><head><meta charset=utf-8><title>editor</title></head><body>",
    "<textarea id=title></textarea>",
    "<div class=editor_content_placeholder>ph</div>",
    "<div class=rich_media_content><div class=ProseMirror contenteditable=true>",
    "<section><span leaf=\"\"><br class=ProseMirror-trailingBreak></span></section>",
    "</div></div>",
    // 官方 JSAPI 桩：注入优先走 mp_editor_insert_html（真机同款通道）。
    H.jsApiStub(),
    "</body></html>"
  ].join(NL);
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  PASS " + name); }
  else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  >> " + extra : "")); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  // ── 用真实 skill 渲染全组件 demo ──
  const R = require(path.join(SKILL, "lib", "render.js"));
  const spec = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "..", "demo", "style-demo.spec.json"), "utf8"));
  // 图片走 mmbiz 域名：插件对这类图「跳过上传直接用」。
  // demo 用的是 picsum 占位图，插件会尝试上传，假环境里传不上去 → 图被丢弃，
  // 那不是组件的问题，是测试环境没有真微信素材库。
  // 字段名认四个：多数组件的图在 `src` 里，svg-card 的底图在 `image` 里
  // （P.bgImageLayer 消费的就是它），clip-reveal 的封面/全图在 `coverSrc` /
  // `fullSrc` 里（a6 §5.2 的 props 契约名，不是 src）——只换 src/image 会让
  // 那两张图原样留在正文里，触发「picsum 残留」的假失败。
  let n = 0;
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === "object") {
      for (const k of Object.keys(v)) {
        if ((k === "src" || k === "image" || k === "coverSrc" || k === "fullSrc")
          && typeof v[k] === "string" && /^https?:/.test(v[k])) {
          n++; v[k] = "https://mmbiz.qpic.cn/sz_mmbiz_jpg/testimg" + n + "/640";
        } else walk(v[k]);
      }
      return;
    }
  };
  walk(spec);
  // 阈值是 floor 带余量（本文件既有风格）：实测 50 张（原 47 = 27 块里的存量图 +
  // 走带块 18 帧 + snap-gallery 3 帧；2026-11-02 Task 4 的第二个 drag-carousel 块
  // 再加 3 帧）。2026-11-01 Task 6 加 18 帧走带块后从 14 上调到 18——至少要盖住
  // 新块自身贡献的图片数，否则那块整体丢了都发现不了。
  check("测试规格图片已替换为 mmbiz（" + n + " 张）", n >= 18, String(n));
  const rendered = R.render(spec);

  console.log("--- skill 渲染全组件产物 ---");
  check("产物生成", rendered.html.length > 5000, String(rendered.html.length));
  check("合规干净", rendered.compliance.errors.length === 0,
    JSON.stringify(rendered.compliance.errors.map(e => e.code)));
  // render() 的返回值是 { html, payload, compliance, stats }；
  // 组件清单在 payload.meta.components 里。
  const compList = (rendered.payload && rendered.payload.meta && rendered.payload.meta.components) || [];
  // demo 现 33 块（含 2 个 svg-card 与 2 个 image-card，各出 1 个 SVG；
  // 2026-11-01 加 1 个 ghost-links：底图与 3 个 foreignObject 热区**在同一个
  // svg 里**（fix round 1 结构回移后），所以整块只贡献 1 个 SVG；
  // 2026-11-01 再加 1 个 zone-flip：N 个状态层叠在**同一个** svg 里（状态图走
  // foreignObject + section 背景图，不嵌套 svgBgCard——嵌套 svg 无盒、背景图
  // 不绘制），所以整块也只贡献 1 个 SVG；
  // 2026-11-01 再加 1 个 clip-reveal：三层壳一个不能少——裁剪窗 section +
  // 零高壳（封面 / 全图两张 svgBgCard，各 1 个 SVG）+ 扩张器 svg，整块贡献
  // **3 个** SVG（brief 预期的 +1 是漏数：壳里的两张底图就是两个根 svg）；
  // 2026-11-01 再加 1 个 dismiss-overlay：单图浮层——外层 section + 一个根
  // svg（底图走根 svg 自己的 background-image，同 image-card 的 carrier:'svg'），
  // 整块只贡献 **1 个** SVG（它的 width 动画靶子就是这个根 svg，所以没有
  // 「扩张器」那种额外 svg）；
  // 2026-11-01 再加 1 个 auto-carousel 走带块（seamless:false，18 帧 10fps）：
  // 与既有轮播块同构——一个根 svg + 外层 <g> 的一条 animateTransform + 18 个
  // 帧 foreignObject，整块只贡献 **1 个** SVG（showDots:false，无圆点）。
  // 2026-11-02 再加 1 个 spacer-collapse（a1 效果 6 的占位塌陷）：一个根 svg
  // （viewBox 677×100000、width=677、不写 height 属性）+ 直接子元素上的一条
  // height 动画，整块只贡献 **1 个** SVG。放在 dismiss-overlay 之前——后者必须
  // 是最后一个块（大负 margin-top 要靠文档序靠后绘制在上层）。
  // 2026-11-02 再加 1 个 snap-gallery（a4 的共享画布轮播）：**整块贡献 3 个
  // SVG**——画布一个（svgBgCard，width=677，fixed）+ 滑帧 N-1 个（**不写
  // width 属性**，a4 §2.1 的内在比例机制：帧宽 = 横滚条宽、帧高随 viewBox 比例，
  // 画布与滑帧因此同高，见 SPEC §22）。所以 demo 的 SVG 总数 +3、fluid 宽名单
  // +2（滑帧 svg 无 width 属性，见下方 Minor ⑤ 的名单）。
  // 2026-11-13 再加 1 个 auto-motion（§23 的自动编排动效）：一个根 svg 承载
  // 全部编排层，整块只贡献 **1 个** SVG——所以块数 28→29、SVG 总数 31→32。
  // 同日给 block 24（ghost-links）加了 per-block `style: 'height:500px'`（块包裹
  // 层留出底图高）：不加块、不加 SVG，块数 / SVG 数都不受影响。
  // 2026-11-13 第二批（§24/§25）再加 4 块，块数 29→33：
  //   · 纵向 drag-carousel（direction:'vertical'）——纯 HTML，0 SVG；
  //   · framesPerView/peek drag-carousel——纯 HTML，0 SVG；
  //   · layout-box（§25）——纯 HTML 等分布局盒，0 SVG；
  //   · door-reveal（§24）——一个根 svg（底图 + 两扇门板），1 SVG。
  // 四个新块里只有 door-reveal 出 SVG，所以 SVG 总数 32→33（+1）。
  // drag-carousel 是纯 HTML 不出 SVG（2026-11-02 Task 4 的第二个 drag-carousel 块
  // 显式用 snapStop/seamFix，同样不出 SVG，只把块数 27→28、图数 47→50），而
  // nested-reveal 出 2 个，两者抵消后是 20 + auto-motion 的 1 + ghost-links 的 1 +
  // zone-flip 的 1 + clip-reveal 的 3 + dismiss-overlay 的 1 + 走带的 1 +
  // spacer-collapse 的 1 + snap-gallery 的 3 + door-reveal 的 1 = 33。
  // image-card 两块的 carrier 不同（fo / svg）但都只出 1 个 SVG。
  check("组件块数 = 33", compList.length === 33, JSON.stringify(compList));
  check("svgCount = 33（nested-reveal 出 2 个、auto-motion/ghost-links/zone-flip/dismiss-overlay/走带/spacer-collapse/door-reveal 各出 1 个、clip-reveal 出 3 个、snap-gallery 出 3 个）",
    rendered.compliance.stats.svgCount === 33, String(rendered.compliance.stats.svgCount));

  // ── 起本地 HTTPS 假编辑器 ──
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
      "--no-sandbox", "--disable-setuid-sandbox", "--no-proxy-server",
      "--disable-extensions-except=" + EXT, "--load-extension=" + EXT,
      "--ignore-certificate-errors",
      "--host-resolver-rules=MAP " + HOST + " 127.0.0.1:" + port,
      "--allow-file-access-from-files"
    ],
    protocolTimeout: 180000
  });

  // 先开一个编辑器页（提供 token）
  const editorPage = await browser.newPage();
  const errors = [];
  editorPage.on("pageerror", e => errors.push("editor pageerror: " + e.message));
  await editorPage.goto(H.editorUrl(), { waitUntil: "load" });
  await sleep(2000);

  const boot = await editorPage.evaluate(() => ({
    root: !!document.getElementById("mp-injector-root"),
    pm: !!document.querySelector(".rich_media_content .ProseMirror")
  }));
  check("插件侧边栏注入", boot.root, JSON.stringify(boot));
  check("假编辑器正文区在位", boot.pm, JSON.stringify(boot));

  // ── 走 popup 快速注入链路 ──
  // 旧链路（2026-11 前）是「文章页自带按钮 → bridge → SW」；bridge 移除后，
  // skill 产物经插件既有入口注入：popup 的「注入到编辑器」发 mpImport →
  // SW 总是新开带 token 的编辑器页 → 分槽投递 → 新页 content script 自动注入
  // （与 verify4 同一条链，这里注入的是全组件产物）。
  const swTarget0 = browser.targets().find(t => t.type() === "service_worker");
  const extOrigin = swTarget0.url().slice(0, swTarget0.url().indexOf("/background/"));
  const cdp = await editorPage.createCDPSession();
  const created = await cdp.send("Target.createTarget", { url: extOrigin + "/popup/popup.html" });
  await sleep(1200);
  const popupTarget = (await browser.targets()).find(x => (x._targetId || "") === created.targetId);
  const popup = await popupTarget.page();
  // alert() 会阻塞页面，先 stub 掉（popup 的注入结果是异步回调）。
  await popup.evaluate(() => { window.alert = () => {}; });

  const beforeIds = await H.snapshotEditorIds(browser);
  await popup.evaluate(async (html) => {
    const ta = document.getElementById("quickHtml");
    const btn = document.getElementById("quickInjectBtn");
    ta.value = html;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    btn.click();
    await new Promise(r => setTimeout(r, 6000));
  }, rendered.payload.html);
  const fresh = await H.waitForFreshEditorPage(browser, beforeIds, 30000);
  check("service worker 开出了新的编辑器标签页", !!fresh);
  if (!fresh) {
    await browser.close(); server.close();
    console.log(""); console.log("RESULT: " + pass + " passed, " + fail + " failed");
    process.exit(fail ? 1 : 0);
  }

  const after = await H.waitForEditor(fresh, { timeoutMs: 40000 });
  console.log("  新页正文长度: " + (after ? after.pmLen : "null"));
  check("正文落库", !!after && after.pmLen > 2000, after ? String(after.pmLen) : "null");

  // ── 净化结果：注入后不得残留禁用属性，SVG 必须完整 ──
  const scrub = await fresh.evaluate(() => {
    const pm = document.querySelector(".rich_media_content .ProseMirror");
    const html = pm.innerHTML;
    return {
      svgCount: pm.querySelectorAll("svg").length,
      foCount: pm.querySelectorAll("foreignObject").length,
      animateCount: pm.querySelectorAll("animate, animateTransform").length,
      leafSpan: pm.querySelectorAll("span[leaf]").length,
      idInSvg: /<svg[^>]*\bid=/.test(html),
      classInSvg: /<svg[^>]*\bclass=/.test(html),
      // 全文 href 数与 foreignObject 之外的 href 数都统计出来：
      // 前者是「fo 内 href 按设计存活」的断言对象（Minor ④），后者是
      // 「fo 外一个 href 都不许有」的断言对象——两者合起来钉住「href 只可能
      // 来自 fo 内的 <a>」这条设计裁定。
      hrefAnywhere: /\bhref=/.test(html),
      // fo 外是否还有 href —— 判据是「把 foreignObject 段整段抠掉，
      // 再对剩余全文找 **任意** href」。
      //
      // ★ 2026-11-01 fix round 2 修正 ★
      // 旧判据是 `/<a\b[^>]*\bhref=/`（**只认 <a> 标签**），而同段注释却宣称
      // 「SVG 元素上的 href 照样一个不许有（<image href> 仍被禁）」——注释与
      // 判据相反：`<image href>` 不匹配 `<a`，旧判据根本看不见它（漏检）。
      // 现在判据改为 `/\bhref=/`，与本文件更早的旧判据（全文任意 href）同覆盖，
      // 只多了一道 fo 豁免：fo 内的 href 按设计**不被**插件 scrub
      // （content.js:869-884 的 `!el.closest('foreignObject')`），
      // 所以 fo 段整段抠掉再查，其余部分一个 href 都不许有
      // （`<image href>` / `<a href>` / `xlink:href` 全都算）。
      hrefOutsideFo: /\bhref=/.test(
        html.replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')),
      hrefOutsideFoSamples: (html
        .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
        .match(/<[^>]*\bhref=[^>]*>/g) || []).slice(0, 3),
      // 2026-10-31：图片分两种落地形态——drag-carousel 的 <img>（正文流），
      // 其余组件的 background-image（foreignObject 里，绕开图片组件）。
      // 都必须是上传后的 mmbiz 地址，两类加起来 = 规格里的图片总数。
      imgCount: pm.querySelectorAll("img").length,
      mmbizImg: pm.querySelectorAll('img[src*="mmbiz"]').length,
      mmbizBg: (html.match(/background-image:url\([^)]*mmbiz[^)]*\)/g) || []).length,
      // 原始规格用的是 picsum 外链，全部应被替换成 mmbiz
      leftover: (html.match(/picsum/g) || []).length,
      // svg-card（本批新组件）：过完插件管线后文字与动画层必须在位——
      // 证明 sanitizeSVG 的属性剥除没有伤到原生 text 与 opacity 动画。
      svgCardText: /整卡零 foreignObject 文字/.test(html) && /逐条点亮/.test(html),
      // <g> 不能写成裸的：sanitizeSVG 给每个没有 style 的 SVG 元素补
      // style="outline: none"（Android 点击描边补丁），过完插件后这里是
      // <g style="outline: none"><animate attributeName="opacity" …>。
      // 所以只要求 animate 是某个 <g> 的直接子元素、attributeName 还是
      // opacity —— 动画层本身在位即可。
      //
      // 再锚一个 token 到 values="1;0.25：dim 默认 0.25 且只有 svg-card 用
      // 小数 dim（card-flip 是 1;1;0、frame-anim/motion-in/layer-reveal 全是
      // 0/1 离散值），光匹配 <g><animate attributeName="opacity" 会同时命中
      // 这些同构组件 —— 那样「只毁掉 svg-card 动画层」的改动会被假 PASS。
      // 收紧后全局性 sanitize 损伤（动画元素被删 / attributeName 被改 /
      // values 被剥）依然 FAIL，收窄的只是误报面。
      svgCardAnim: /<g[^>]*><animate attributeName="opacity" values="1;0\.25/.test(html),
    };
  });
  console.log("  " + JSON.stringify(scrub));
  check("33 个 SVG 全部落进正文区", scrub.svgCount === 33, String(scrub.svgCount));
  check("foreignObject 完整保留", scrub.foCount >= 10, String(scrub.foCount));
  check("SMIL 动画元素完整保留", scrub.animateCount >= 20, String(scrub.animateCount));
  check("leaf span 包裹在位", scrub.leafSpan >= 10, String(scrub.leafSpan));
  check("无 id 残留", scrub.idInSvg === false);
  check("无 class 残留", scrub.classInSvg === false);
  // ★ 2026-11-01（ghost-links 落地）收窄：只查 **foreignObject 之外**的 href ★
  //
  // 原判据是全文 `/\bhref=/` 一个都不许有，前提是「href 一律被插件剥掉」。
  // ghost-links 打破了这个前提：它把 `<a href>` 装进 foreignObject，而插件
  // sanitizeSVG 用 `!el.closest('foreignObject')` 把 fo 里的 HTML 整棵排除在
  // scrub 之外（content.js:869-884：「foreignObject carries ordinary HTML that
  // WeChat renders as body content」）——**fo 内 href 活着过插件正是这个组件的
  // 设计前提**，不是漏网。
  //
  // 所以判据从「全文无 href」收窄成「**foreignObject 之外**无 href」：
  // 把 fo 子树整段抠掉，再对剩余全文找任意 href（不只 <a>，<image href>、
  // xlink:href 都算）。收窄不放松原意图——SVG 侧照样一个 href 都不许有。
  //
  // fix round 2：旧判据写成 `/<a\b[^>]*\bhref=/`（只认 <a>），与同段注释
  // 宣称的「<image href> 仍被禁」相反——<image href> 不匹配 <a，压根没被
  // 检查。现已改为 `/\bhref=/`，覆盖与本文件更早的旧判据一致。
  //
  // 仍未收口（写进报告的遗留项）：真实微信编辑器对正文 `<a>` 还有自己的过滤，
  // 假编辑器模拟不了；fo 内 href 在真机上是否保留，要等真机验证。
  check("foreignObject 之外无 href 残留", scrub.hrefOutsideFo === false,
    JSON.stringify(scrub.hrefOutsideFoSamples));
  // Minor ④：fo 内 href 按设计存活（ghost-links 的外链载体）——hrefAnywhere
  // 从「只统计不断言」升级成回归网：全文必须至少有一个 href，而上面刚断言过
  // fo 外一个都没有，所以这个 href 只可能来自 fo 内的 <a>（P1 的设计裁定：
  // 插件 sanitizeSVG 用 !el.closest('foreignObject') 把 fo 里的 HTML 整棵
  // 排除在 scrub 之外，content.js:869-884）。
  check("fo 内 href 按设计存活（ghost-links 外链载体）", scrub.hrefAnywhere === true,
    String(scrub.hrefAnywhere));
  check("svg-card 文字过插件后在位", scrub.svgCardText === true, '');
  check("svg-card 动画层过插件后在位", scrub.svgCardAnim === true, '');
  check("图片全部落地（img + 背景图都换成 mmbiz）",
    scrub.mmbizImg + scrub.mmbizBg >= 16,
    'img=' + scrub.mmbizImg + ' bg=' + scrub.mmbizBg);
  check("没有残留外链图（picsum 应全部被替换）",
    scrub.leftover === 0, String(scrub.leftover));

  // ── 每个 SVG 的渲染宽必须受控（不能溢出正文容器）──
  // 判据分两种 svg（2026-11-01 clip-reveal 落地时细化，之前是「一律 = 677」）：
  //   ① 有 width 属性的（其余全部组件）：宽度是设计值，必须 ≤ 677.6——
  //     钉的是「width 写 750 / viewBox 宽与 width 不一致」那类真溢出；
  //   ② 无 width 属性的（clip-reveal 的扩张器 + dismiss-overlay 的根 svg）：
  //     **fluid by design**。两者的 width 都要从 100% 动画到 expandPct/growPct%，
  //     写死 width 属性会让初始盒与正文框宽不一致（微信 ~432px 框下，677 属性的盒
  //     不被钳、内容渲染基准错位），所以它们不能有 width 属性。对它们的判据
  //     只能是「不超过包含块」：100% 宽的 svg 在任何容器里都不会比容器宽，
  //     真机正文里包含块就是正文框。
  const widthInfo = await fresh.evaluate(() => {
    const pm = document.querySelector(".rich_media_content .ProseMirror");
    const box = pm.getBoundingClientRect();
    const svgs = [...pm.querySelectorAll("svg")].map(s => {
      const r = s.getBoundingClientRect();
      return { w: +r.width.toFixed(1), fixed: s.hasAttribute("width") };
    });
    return {
      fixed: svgs.filter(s => s.fixed).map(s => s.w),
      fluid: svgs.filter(s => !s.fixed).map(s => s.w),
      container: +box.width.toFixed(1),
    };
  });
  const tooWide = widthInfo.fixed.filter(w => w > 677.6);
  check("固定宽 SVG 渲染宽 = 677（无溢出）", tooWide.length === 0,
    JSON.stringify(widthInfo.fixed));
  // Minor ⑤：补 fluid.length === 4——fluid 名单是**封闭的**：demo 里无 width
  // 属性的 svg 恰是 clip-reveal 的扩张器（677×126）、dismiss-overlay 的根 svg
  // （677×1382）与 snap-gallery 的两个滑帧 svg（677×786，a4 §2.1 机制：不写
  // width 属性、按 viewBox 内在比例撑满横滚条，见 SPEC §22）四个（render 后实测
  // 计数）。别的组件丢 width 落进 fluid 放行，或这四个谁被加上了 width 属性，
  // 都会让计数 ≠ 4 而红——防「width 属性被删了反而过」的假 PASS。
  check("fluid 宽 SVG（clip-reveal 扩张器 / dismiss-overlay 根 svg / snap-gallery 滑帧 ×2）不超过包含块",
    widthInfo.fluid.length === 4 && widthInfo.fluid.every(w => w <= widthInfo.container + 0.6),
    JSON.stringify(widthInfo));

  // ── 交互：在正文区里逐组件点 ──
  // 判据一律用「可观测状态变化」，不看结构字符串。
  const inter = await fresh.evaluate(async () => {
    const pm = document.querySelector(".rich_media_content .ProseMirror");
    const svgs = [...pm.querySelectorAll("svg")];
    const out = {};
    const click = el => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    const wait = ms => new Promise(r => setTimeout(r, ms));

    // reveal：第一个有 svg 自身 height 动画的
    const revealSvg = svgs.find(s => [...s.querySelectorAll('animate[attributeName="height"]')]
      .some(a => a.parentElement === s));
    if (revealSvg) {
      const h0 = +revealSvg.getBoundingClientRect().height.toFixed(1);
      click(revealSvg.querySelector("foreignObject p"));
      await wait(3600);
      out.reveal = { before: h0, after: +revealSvg.getBoundingClientRect().height.toFixed(1) };
    }

    // card-flip：有 opacity 动画、且没有 height 动画的
    const flipSvg = svgs.find(s => s.querySelector('animate[attributeName="opacity"]')
      && !s.querySelector('animate[attributeName="height"]'));
    if (flipSvg) {
      const g = flipSvg.querySelector("g");
      const o0 = +getComputedStyle(g).opacity;
      // 2026-10-31：正面层是 rect + 原生 SVG text（无 foreignObject），点 rect
      click(g.querySelector("rect"));
      await wait(1200);
      out.cardFlip = { before: o0, after: +getComputedStyle(g).opacity };
    }

    // swipe-gallery：自动播放 —— 帧位移应随时间变化
    const autoSvg = svgs.find(s => {
      const g = s.querySelector("g");
      return g && g.querySelector('animateTransform[type="translate"]')
        && /indefinite/.test(g.querySelector("animateTransform").getAttribute("repeatCount") || "");
    });
    if (autoSvg) {
      const g = autoSvg.querySelector("g");
      const t0 = getComputedStyle(g).transform;
      // 2026-11-14：原来只等固定 1200ms 再读一次。机器忙时 SMIL 时钟推进慢
      // （审计 H1–H4 同款负载敏感），1.2s 墙上时间里帧可能还没换，读到的
      // t1 与 t0 相同 → 伪失败。改成「最多等 10s，一变就停」：判据不变
      // （位移随时间变化），只是给慢时钟足够的地平线。
      let t1 = t0;
      for (let i = 0; i < 20; i++) {
        await wait(500);
        t1 = getComputedStyle(g).transform;
        if (t1 !== t0) break;
      }
      out.swipeGallery = { moved: t0 !== t1, t0: t0, t1: t1 };
    }

    // tap-slider / tap-switch（2026-11-05 机制：帧层叠放 + 每层一条 opacity 触发动画）
    //
    // ★ 为什么不再找 animateTransform ★
    // 2026-11-05 起两个组件走同一套实现（tap-slider.js 头注释：直接委托给
    // tap-switch）：每帧一个**并列**的直接子 <g>，层内四样东西——
    //   · 一条 begin="click" 的 opacity 触发动画（首帧 values="1"、其余 "0;1"）；
    //   · 一个 pointer-events:none 的内容 <g>（图片帧是 foreignObject + 背景图，
    //     文字帧是原生 rect + <text>）；
    //   · 一个透明热区 <rect>（无子动画）；
    //   · 一个指示圆点 <circle>（2026-11-14 起从独立圆点行搬进帧层：圆点自身
    //     恒 opacity:1，可见性由所在帧层的 opacity 动画控制，跟着当前帧亮）。
    // 组件里**没有任何 translate**——旧判据（找 ≥2 条 animateTransform[type=translate]）
    // 实际命中的是 parallax-scroll 的倾斜包层（0 个直接子 rect → zones 0），
    // 从未碰到这两个组件。
    //
    // 判据与 verify15.js 2026-11-13 的行为级探针同源（其 99-170 行）：
    //   · ≥2 个直接子 <g> 帧层，每层有直接子 animate[attributeName=opacity]
    //     [begin=click]，values 恰为 "1" / "0;1"；层内热区 rect 不带子动画、
    //     层内无 animateTransform；
    //   · 每层恰有一个直接子 <circle>，自身 opacity=1、pointer-events:none；
    //   · **不再有**独立的圆点 <g>（旧结构的签名：一个没有触发动画、直接装
    //     circle 的直接子 <g>）——发现它即不认。
    // 这同时排除 layer-reveal（values="1;1;0"、热区 rect 带 height 动画、无圆点）
    // 与 zone-flip（状态层嵌套，不是 svg 的直接子 <g>）。
    const tapLayersOf = (s) => [...s.querySelectorAll(':scope > g')].filter(g =>
      g.querySelector(':scope > animate[attributeName="opacity"][begin="click"]'));
    const isTapSvg = (s) => {
      const layers = tapLayersOf(s);
      if (layers.length < 2) return false;
      const separateDotRow = [...s.querySelectorAll(':scope > g')]
        .some(g => !g.querySelector(':scope > animate[attributeName="opacity"][begin="click"]')
          && g.querySelector(':scope > circle'));
      if (separateDotRow) return false;
      return layers.every(g => {
        const a = g.querySelector(':scope > animate[attributeName="opacity"][begin="click"]');
        const v = (a.getAttribute('values') || '').trim();
        const rect = g.querySelector(':scope > rect');
        const dots = [...g.querySelectorAll(':scope > circle')];
        return (v === '1' || v === '0;1') && !!rect
          && !rect.querySelector('animate')        // 热区本身不带灭区动画
          && !g.querySelector('animateTransform')  // 层内没有位移（旧结构残留即不认）
          && dots.length === 1                     // 每层恰有一个指示圆点
          && +getComputedStyle(dots[0]).opacity === 1
          && getComputedStyle(dots[0]).pointerEvents === 'none';
      });
    };
    // 逐组件独立探针（两个 svg 同页互不影响：SMIL 的 click 只沿祖先链触发）：
    // 初始只有首帧亮 → 点中间热区（0.4s 过渡 + fill freeze，等 900ms）后
    // **只有中间帧亮**（"点哪切哪"；旧实现点谁跳末帧，这条会红）→ 再点末热区，
    // 末帧亮。demo 两个组件各 3 项（style-demo.spec.json）。
    //
    // 圆点判据：帧层按文档序叠放，最上面那个 opacity>0.9 的层就是视觉上盖住
    // 其它层的那一层；它的圆点 cx 必须等于被点击帧的圆点 cx（2026-11-14 F1/F2）。
    async function probeTap(svg) {
      const layers = tapLayersOf(svg);
      const rects = layers.map(g => g.querySelector(':scope > rect'));
      const dots = layers.map(g => g.querySelector(':scope > circle'));
      const opac = () => layers.map(g => +getComputedStyle(g).opacity);
      const top = arr => {
        let t = -1;
        arr.forEach((o, k) => { if (o > 0.9) t = k; });
        return t;
      };
      const initial = opac();
      const initialTop = top(initial);
      if (rects[1]) { click(rects[1]); await wait(900); }
      const mid = opac();
      const midTop = top(mid);
      if (rects[2]) { click(rects[2]); await wait(900); }
      const last = opac();
      const lastTop = top(last);
      return {
        layers: layers.length, zones: rects.filter(Boolean).length,
        initial, mid, last,
        dots: dots.map(c => c ? +c.cx.baseVal.value : null),
        dotOwnOpacity: dots.map(c => c ? +getComputedStyle(c).opacity : null),
        dotPointerEvents: dots.map(c => c ? getComputedStyle(c).pointerEvents : null),
        initialTop, midTop, lastTop,
        midDotCx: dots[midTop] ? +dots[midTop].cx.baseVal.value : null,
        lastDotCx: dots[lastTop] ? +dots[lastTop].cx.baseVal.value : null,
      };
    }
    // 按帧内容分类、不依赖文档序：图片帧（foreignObject）是 tap-slider，
    // 原生 <text> 文字帧是 tap-switch。
    const tapSvgs = svgs.filter(isTapSvg);
    const sliderSvg = tapSvgs.find(s => s.querySelector('foreignObject'));
    const switchSvg = tapSvgs.find(s => !s.querySelector('foreignObject'));
    if (sliderSvg) out.tapSlider = await probeTap(sliderSvg);
    if (switchSvg) out.tapSwitch = await probeTap(switchSvg);

    // layer-reveal：有 height→0 热区动画的（每层一个 g）
    const lrSvg = svgs.find(s => s.querySelector('rect > animate[attributeName="height"]')
      && s.querySelector('g > animate[attributeName="opacity"]'));
    if (lrSvg) {
      const gs = [...lrSvg.querySelectorAll("g")];
      const before = gs.map(g => +getComputedStyle(g).opacity);
      // 点最上层那个 <g> 里的热区 rect（dispatchEvent 即可，不需要真鼠标）
      const topG = gs[gs.length - 1];
      const hot = [...topG.querySelectorAll(":scope > rect")][0];
      if (hot) click(hot);
      await wait(1000);
      out.layerReveal = { before, after: gs.map(g => +getComputedStyle(g).opacity) };
    }

    // wipe-reveal：rect 的直接子 animate（多条带子）
    const wrSvg = svgs.find(s => s.querySelectorAll('rect > animate[attributeName="height"]').length >= 2
      && !s.querySelector('g > animate[attributeName="opacity"]'));
    if (wrSvg) {
      // 只点**带子**（自带 height 动画的 rect）——2026-10-31 起内容层也有
      // 一个底色 rect（不带动画），点它没反应
      const rects = [...wrSvg.querySelectorAll("rect")]
        .filter(r => r.querySelector('animate[attributeName="height"]'));
      const before = rects.map(x => +x.getBoundingClientRect().height.toFixed(1));
      if (rects.length) { click(rects[0]); await wait(900); }
      out.wipeReveal = { before, after: rects.map(x => +x.getBoundingClientRect().height.toFixed(1)) };
    }

    // frame-anim（机制：帧带横排 + 唯一一条 discrete animateTransform，见
    // frame-anim.js 头注释；demo 4 帧 × perFrame 0.35 = 1.4s 一圈，
    // values="0,0; -677,0; -1354,0; -2031,0"）。
    //
    // ★ 2026-11-13 重写判据 ★ 旧判据找「无 animateTransform + ≥2 条 indefinite
    // opacity + values 里 ≥3 个分号」，实际命中的是 motion-in：它停留段占 6s
    // cycle 的 88%，隔 900ms 采两次样基本不变（changed:false）；真正的
    // frame-anim 因为有 animateTransform 被旧判据直接排除。
    //
    // 结构唯一识别：svg 的直接子 <g>（帧带）带一条直接子
    // animateTransform[type=translate][calcMode=discrete]，帧带下 ≥2 个直接子
    // <g> 帧，且每帧无 foreignObject、含原生 <text>——轮播家族的帧是
    // foreignObject+img（swipe-gallery / auto-carousel），motion-in 没有
    // animateTransform，都被排除。
    const faStripOf = (s) => [...s.querySelectorAll(':scope > g')].find(strip => {
      if (!strip.querySelector(':scope > animateTransform[type="translate"][calcMode="discrete"]')) {
        return false;
      }
      const frames = [...strip.querySelectorAll(':scope > g')];
      return frames.length >= 2
        && frames.every(f => !f.querySelector('foreignObject') && f.querySelector('text'));
    });
    const faSvg = svgs.find(s => !!faStripOf(s));
    if (faSvg) {
      const strip = faStripOf(faSvg);
      const anim = strip.querySelector(':scope > animateTransform[type="translate"][calcMode="discrete"]');
      // values 形如 "0,0; -677,0; …"：每段取第一个分量（x）即离散偏移序列。
      const expected = (anim.getAttribute('values') || '').split(';')
        .map(v => parseFloat(v.trim())).filter(v => !isNaN(v));
      // 读帧带当前位移：优先 computed transform（verify15 的 auto-carousel 已用
      // 同一条读数验证过），读不到再退到 SMIL animVal / CTM 差。
      const readTx = () => {
        const cs = getComputedStyle(strip).transform;
        if (cs && cs !== 'none') {
          try { return new DOMMatrix(cs).m41; } catch (e) { /* 落到下面的回退 */ }
        }
        try {
          const av = strip.transform.animVal;
          if (av && av.numberOfItems) return av.getItem(0).matrix.e;
        } catch (e) { /* 落到下面的回退 */ }
        try { return strip.getCTM().e - faSvg.getCTM().e; } catch (e) { return NaN; }
      };
      // 采 2.07s（> 1.4s 一圈），90ms 一次：每帧停留 350ms，四帧都应被采到。
      const samples = [];
      for (let k = 0; k < 24; k++) { samples.push(readTx()); await wait(90); }
      // 离散跳帧：每个采样必须落在某个声明偏移 ±0.6 内（不允许插值中间态）。
      const hitOf = v => expected.find(e => Math.abs(v - e) <= 0.6);
      const allMatched = samples.length > 0 && samples.every(v => hitOf(v) !== undefined);
      // 首次出现顺序去重后，必须是 expected 的**循环轮转**（从任意帧起按序推进）。
      const distinct = [];
      samples.forEach(v => {
        const h = hitOf(v);
        if (h !== undefined && !distinct.some(d => d === h)) distinct.push(h);
      });
      const startIdx = expected.indexOf(distinct[0]);
      const cyclic = distinct.length > 0 && distinct.every((v, i) =>
        v === expected[(startIdx + i) % expected.length]);
      out.frameAnim = {
        expected, samples, distinct, allMatched, cyclic, distinctCount: distinct.length
      };
    }

    // popup-card：嵌套两层 g，两条 opacity 动画
    const pcSvg = svgs.find(s => {
      const gs = [...s.querySelectorAll("g")];
      return gs.length === 2 && gs[1].parentElement === gs[0]
        && s.querySelectorAll('animate[attributeName="opacity"]').length === 2;
    });
    if (pcSvg) {
      const gs = [...pcSvg.querySelectorAll("g")];
      const p0 = +getComputedStyle(gs[0]).opacity, q0 = +getComputedStyle(gs[1]).opacity;
      // 触发热区 = 外层 g 的直接子 rect
      const trigger = [...gs[0].querySelectorAll(':scope > rect')][0];
      if (trigger) { click(trigger); await wait(900); }
      const p1 = +getComputedStyle(gs[0]).opacity, q1 = +getComputedStyle(gs[1]).opacity;
      // 返回热区 = 内层 g 的最后一个 rect
      const back = [...gs[1].querySelectorAll(':scope > rect')].pop();
      if (back) { click(back); await wait(900); }
      out.popupCard = {
        before: { P: p0, Q: q0 }, opened: { P: p1, Q: q1 },
        closed: { P: +getComputedStyle(gs[0]).opacity, Q: +getComputedStyle(gs[1]).opacity }
      };
    }

    // danmaku：每条弹幕各自循环平移，且速率不同。
    const dmSvg = svgs.find(s => {
      const anims = [...s.querySelectorAll("animateTransform")];
      return anims.length >= 2 && anims.every(a =>
        (a.getAttribute("repeatCount") || "") === "indefinite"
        && (a.getAttribute("type") || "") === "translate"
        && /,0$/.test(a.getAttribute("values") || ""));
    });
    if (dmSvg) {
      const gs = [...dmSvg.querySelectorAll("g")].filter(g => g.querySelector("foreignObject"));
      const pos = () => gs.map(g => {
        const fo = g.querySelector("foreignObject");
        return fo ? +fo.getBoundingClientRect().left.toFixed(1) : null;
      });
      const p0 = pos();
      await wait(1500);
      out.danmaku = { p0, p1: pos() };
    }

    // motion-in：默认 loop（循环重播）。
    // 验两件注入后仍可观测的事：循环声明还在（repeatCount=indefinite）、
    // 以及**循环真的在跑**——隔一个 cycle 再采样，至少有一项的 opacity
    // 不再是 1（说明它退场重播了）。这直接对应「滚到哪儿都看得到入场」。
    //
    // ★ 只认 svg 的直接子 <g> ★（2026-10-31 修复）：motion-in 每项是
    // 外层 `<g opacity="0">`（挂动画）+ 内层 `<g transform="translate(x 0)">`
    // （静态定位）。用 querySelectorAll("g") 会把内层也数进来，内层没有
    // opacity 属性 → every(g=>opacity==="0") 永远不成立，组件整个匹配不上。
    // frame-anim 的首帧没有 base opacity，所以不会被这个 finder 误认。
    const miSvg = svgs.find(s => {
      const gs = [...s.querySelectorAll(":scope > g")];
      return gs.length >= 2 && gs.every(g => g.getAttribute("opacity") === "0");
    });
    if (miSvg) {
      const gs = [...miSvg.querySelectorAll(":scope > g")];
      const loops = [...miSvg.querySelectorAll("animate")].every(a =>
        (a.getAttribute("repeatCount") || "") === "indefinite");
      // 不能只采两次样：停留段占 cycle 的 88%，两次都撞上的概率约 0.88^6 ≈ 46%，
      // 那样的断言是抛硬币。改成跨一个 cycle **密集采样**，只要出现过
      // 「opacity<1 或 transform 非单位矩阵」就证明循环在跑。
      const deviates = () => gs.some(g => {
        if (+getComputedStyle(g).opacity < 0.999) return true;
        const t = getComputedStyle(g).transform;
        return t !== "none" && !/^matrix\(1, 0, 0, 1, 0, 0\)$/.test(t);
      });
      let sawMotion = false;
      for (let k = 0; k < 24 && !sawMotion; k++) {
        if (deviates()) sawMotion = true;
        else await wait(300);
      }
      out.motionIn = { loops: loops, cycle: 6, sawMotion: sawMotion };
    }

    // parallax-scroll：各层位移速率必须不同——这是视差的定义。
    // 跟手视差做不到（SMIL 读不到手指位置），所以这里只验自动播放式。
    const plSvg = svgs.find(s => {
      const anims = [...s.querySelectorAll("animateTransform")].filter(a => a.getAttribute("type") === "translate");
      return anims.length >= 2 && anims.every(a => (a.getAttribute("repeatCount") || "") === "indefinite");
    });
    if (plSvg) {
      const gs = [...plSvg.querySelectorAll("g")].filter(g => g.querySelector("foreignObject"));
      const pos = () => gs.map(g => {
        const fo = g.querySelector("foreignObject");
        return fo ? +fo.getBoundingClientRect().left.toFixed(1) : null;
      });
      const p0 = pos();
      await wait(1500);
      const p1 = pos();
      out.parallax = { p0, p1 };
    }

    // nested-reveal（展开套展开）：两步手势。
    // 第一个有「两条 height 动画且内外层都是 svg 直接子元素」的 svg 就是它。
    const nrSvg = svgs.find(s => {
      const anims = [...s.querySelectorAll("animate")].filter(a => a.getAttribute("attributeName") === "height");
      if (anims.length !== 2) return false;
      // 两条都必须是某个 svg 的直接子元素（外层一条、内层一条）
      return anims.every(a => a.parentElement.tagName.toLowerCase() === "svg");
    });
    if (nrSvg) {
      const innerSvg = nrSvg.querySelector("svg");
      const outerH = () => +nrSvg.getBoundingClientRect().height.toFixed(1);
      const innerH = () => +(innerSvg ? innerSvg.getBoundingClientRect().height : 0).toFixed(1);
      const s0 = { outer: outerH(), inner: innerH() };
      // 第一步：点外层封面
      click(nrSvg.querySelector("foreignObject p"));
      await wait(4000);
      const s1 = { outer: outerH(), inner: innerH() };
      // 第二步：点内层封面
      if (innerSvg) click(innerSvg.querySelector("foreignObject p"));
      await wait(4000);
      out.nestedReveal = { folded: s0, outerOpen: s1, innerOpen: { outer: outerH(), inner: innerH() } };
    }

    return out;
  });
  console.log("  " + JSON.stringify(inter));

  check("reveal: 点击后容器变高", !!inter.reveal && inter.reveal.after > inter.reveal.before,
    inter.reveal ? inter.reveal.before + " -> " + inter.reveal.after : "未找到");
  check("card-flip: 点击后正面淡出到 0", !!inter.cardFlip && inter.cardFlip.after === 0,
    inter.cardFlip ? inter.cardFlip.before + " -> " + inter.cardFlip.after : "未找到");
  check("swipe-gallery: 自动播放在推进", !!inter.swipeGallery && inter.swipeGallery.moved);
  // tap-slider / tap-switch（2026-11-05 帧层叠放机制的行为级断言）：
  // 帧层/热区数 = demo 项数 3、初始只有首帧可见、点中间热区只亮中间帧
  // （"点哪切哪"，旧实现跳末帧时这条会红）、再点末热区末帧亮。
  // 2026-11-14 追加圆点契约（审计 F1/F2）：每层恰有一个圆点、圆点自身
  // opacity=1 / pointer-events:none；最上层可见帧 = 被点击的帧，且其圆点 cx
  // 就是该帧的圆点（圆点跟着当前帧亮，不再恒亮第一个）。
  const tapOk = (r) => !!r
    && r.layers === 3 && r.zones === 3
    && r.initial.length === 3 && r.initial[0] === 1 && r.initial[1] === 0 && r.initial[2] === 0
    && r.mid.length === 3 && r.mid[1] === 1 && r.mid[2] === 0
    && r.last.length === 3 && r.last[2] === 1
    && r.dots.length === 3 && r.dots.every(c => c !== null)
    && r.dotOwnOpacity.every(o => o === 1)
    && r.dotPointerEvents.every(p => p === 'none')
    && r.initialTop === 0
    && r.midTop === 1 && r.midDotCx === r.dots[1]
    && r.lastTop === 2 && r.lastDotCx === r.dots[2];
  check("tap-slider: 点中间/末热区后对应帧点亮（帧层叠放，点哪切哪）",
    tapOk(inter.tapSlider),
    inter.tapSlider ? JSON.stringify(inter.tapSlider) : "未找到");
  check("tap-switch: 点中间/末热区后对应帧点亮（帧层叠放，点哪切哪）",
    tapOk(inter.tapSwitch),
    inter.tapSwitch ? JSON.stringify(inter.tapSwitch) : "未找到");
  check("layer-reveal: 点击后当前层淡出",
    !!inter.layerReveal && inter.layerReveal.after.some((v, i) => v !== inter.layerReveal.before[i]),
    inter.layerReveal ? JSON.stringify(inter.layerReveal) : "未找到");
  check("wipe-reveal: 点击后带子被擦掉",
    !!inter.wipeReveal && inter.wipeReveal.after[0] === 0 && inter.wipeReveal.before[0] > 0,
    inter.wipeReveal ? JSON.stringify(inter.wipeReveal) : "未找到");
  // frame-anim：采样窗口 2.07s（> 1.4s 一圈），要求 4 个离散偏移全部出现、
  // 且按 values 顺序循环轮转（4 帧 × 350ms，90ms 采样稳定覆盖）。
  check("frame-anim: 帧带按离散 values 轮流切换（4 帧循环）",
    !!inter.frameAnim && inter.frameAnim.allMatched
      && inter.frameAnim.distinctCount === 4 && inter.frameAnim.cyclic,
    inter.frameAnim
      ? JSON.stringify({ expected: inter.frameAnim.expected,
          distinct: inter.frameAnim.distinct, samples: inter.frameAnim.samples })
      : "未找到");
  // 弹幕：各条都在向左飘，且位移量不同（速率不同才自然）
  check("danmaku: 各条弹幕都在自动左移",
    !!inter.danmaku && inter.danmaku.p1.every((v, i) => v !== inter.danmaku.p0[i]),
    inter.danmaku ? JSON.stringify(inter.danmaku) : "未找到");
  check("danmaku: 各条速率不同（不是传送带）",
    !!inter.danmaku && new Set(inter.danmaku.p1.map((v, i) =>
      Math.abs(v - inter.danmaku.p0[i]))).size >= 2,
    inter.danmaku ? JSON.stringify(inter.danmaku) : "未找到");
  // 入场动效：循环声明在注入后保留，且循环真的在跑（跨 cycle 有项不在终态）
  check("motion-in: 循环声明经插件注入后保留",
    !!inter.motionIn && inter.motionIn.loops,
    inter.motionIn ? JSON.stringify(inter.motionIn) : "未找到");
  check("motion-in: 循环真的在重播（一个 cycle 内观测到退场/重入场）",
    !!inter.motionIn && inter.motionIn.sawMotion,
    inter.motionIn ? JSON.stringify(inter.motionIn) : "未找到");
  // 视差：两层都在动，且位移量不同（速率不同才有景深感）
  check("parallax-scroll: 各层都在自动平移",
    !!inter.parallax && inter.parallax.p1.every((v, i) => v !== inter.parallax.p0[i]),
    inter.parallax ? JSON.stringify(inter.parallax) : "未找到");
  check("parallax-scroll: 各层速率不同（视差）",
    !!inter.parallax && inter.parallax.p1.some((v, i) =>
      Math.abs(v - inter.parallax.p0[i]) !== Math.abs(inter.parallax.p1[0] - inter.parallax.p0[0])),
    inter.parallax ? JSON.stringify(inter.parallax) : "未找到");
  // 展开套展开：外层先长高（内层仍折叠），再点内层 → 内层也长高，外层冻住不再动
  check("nested-reveal: 外层先展开、内层仍折叠",
    !!inter.nestedReveal
      && inter.nestedReveal.outerOpen.outer > inter.nestedReveal.folded.outer
      && inter.nestedReveal.outerOpen.inner === inter.nestedReveal.folded.inner,
    inter.nestedReveal ? JSON.stringify(inter.nestedReveal) : "未找到");
  check("nested-reveal: 再点内层 → 内层展开，外层高度冻住",
    !!inter.nestedReveal
      && inter.nestedReveal.innerOpen.inner > inter.nestedReveal.outerOpen.inner
      && inter.nestedReveal.innerOpen.outer === inter.nestedReveal.outerOpen.outer,
    inter.nestedReveal ? JSON.stringify(inter.nestedReveal) : "未找到");
  check("popup-card: 点触发热区弹出、点返回热区收回",
    !!inter.popupCard
      && inter.popupCard.before.P === 0 && inter.popupCard.opened.P === 1
      && inter.popupCard.closed.Q === 0,
    inter.popupCard ? JSON.stringify(inter.popupCard) : "未找到");

  // ── 2026-11-13 新增能力的注入后探针 ──
  // 四个新块（纵向 drag-carousel / framesPerView+peek / layout-box / door-reveal）
  // 与 auto-carousel 的逐帧外链都已在 demo 里渲染并通过注入链路；这里补的是
  // 「过完插件管线之后行为还在」——判据一律读注入后的 computed 值/几何，
  // 本地 demo 页的测量值只作为预期范围的来源。
  //
  // 结构定位优先用组件自己的签名（scroll-snap 方向、直接子帧数、门板结构），
  // 不按 data-block 序号——块重排后探针仍然命中同一个组件。
  const extra = await fresh.evaluate(async () => {
    const pm = document.querySelector(".rich_media_content .ProseMirror");
    const out = {};
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const kids = (el, sel) => [...el.children].filter(c => c.matches(sel));

    // ① 纵向 drag-carousel（block 28）：computed scroll-snap-type 含 y，
    // 4 个直接子 section 帧，视口高 400 / 内容高 1600（4×400）。
    // 然后 scrollTop=200：若 scroll-snap 在注入后仍生效，浏览器会吸附到
    // 帧边界。注意 200 恰好是 0/400 的中点，Chrome 的 tie-break 会选 0
    // （本机实测 scrollTopAfter200=0，与 ego 的 ~400 不同，属吸附点平局）；
    // 因此再设 300（明确偏向第二帧）验证吸附确实前进到 ≈400。
    const vCar = [...pm.querySelectorAll("section")].find(s => {
      const cs = getComputedStyle(s);
      return cs.scrollSnapType.split(/\s+/).indexOf("y") >= 0
        && cs.overflowY === "scroll";
    });
    if (vCar) {
      const frames = kids(vCar, "section");
      const clientHeight = vCar.clientHeight;
      const scrollHeight = vCar.scrollHeight;
      vCar.scrollTop = 200;
      await wait(700);
      const scrollTopAfter200 = +vCar.scrollTop.toFixed(1);
      vCar.scrollTop = 300;
      await wait(700);
      out.verticalCarousel = {
        frames: frames.length,
        clientHeight,
        scrollHeight,
        scrollTopAfter200,
        scrollTopAfter: +vCar.scrollTop.toFixed(1),
      };
    }

    // ② framesPerView:2 + peek:8（block 29）：横向 snap 容器、3 个直接子帧，
    // 帧宽 = (100-8)/2 = 46%。既有横向 drag-carousel 也是 3 帧，但帧宽 100%，
    // 用「首帧 < 60% 容器宽」把它排除。第二帧左缘必须落在容器可视区内
    // （peek 的物理意义：下一帧探出一条边），scrollWidth 必须大于 clientWidth。
    const splitCar = [...pm.querySelectorAll("section")].find(s => {
      const cs = getComputedStyle(s);
      if (cs.scrollSnapType.split(/\s+/).indexOf("x") < 0) return false;
      const frames = kids(s, "section");
      if (frames.length !== 3 || !frames[0]) return false;
      return frames[0].getBoundingClientRect().width / s.clientWidth < 0.6;
    });
    if (splitCar) {
      const frames = kids(splitCar, "section");
      const cw = splitCar.clientWidth;
      const cont = splitCar.getBoundingClientRect();
      const rects = frames.map(f => f.getBoundingClientRect());
      out.framesPerView = {
        frames: frames.length,
        containerWidth: cw,
        framePcts: rects.map(r => +(r.width / cw * 100).toFixed(2)),
        secondLeftPct: +((rects[1].left - cont.left) / cw * 100).toFixed(2),
        secondLeftInside: rects[1].left < cont.right && rects[1].left >= cont.left,
        scrollWidth: splitCar.scrollWidth,
        clientWidth: cw,
      };
    }

    // ③ layout-box scroll:true（block 30）：横向 snap 容器、4 个直接子格、
    // 每格「图 + 标题 + 说明」→ 8 条 <p>。格宽 = (100-3)/2 = 48.5%。
    // scrollLeft 设成第一格宽：最近吸附点是第二格起点（≈51.5%），必须 > 0。
    const box = [...pm.querySelectorAll("section")].find(s => {
      const cs = getComputedStyle(s);
      if (cs.scrollSnapType.split(/\s+/).indexOf("x") < 0) return false;
      return kids(s, "section").length === 4
        && s.querySelectorAll(":scope > section p").length === 8;
    });
    if (box) {
      const cells = kids(box, "section");
      const cw = box.clientWidth;
      const widths = cells.map(c => +(c.getBoundingClientRect().width / cw * 100).toFixed(2));
      const scrollWidth = box.scrollWidth;
      box.scrollLeft = cells[0].getBoundingClientRect().width;
      await wait(700);
      out.layoutBox = {
        cells: cells.length,
        widths,
        pCount: box.querySelectorAll("p").length,
        scrollWidth,
        clientWidth: cw,
        scrollLeftAfter: +box.scrollLeft.toFixed(1),
      };
    }

    // ④ auto-carousel 逐帧外链（block 6）：3 个 foreignObject 内的 loop-N
    // 锚点；fo 之外（SVG 图层/块内其它位置）一个 <a href> 都不许有。
    const loopSvg = [...pm.querySelectorAll("svg")].find(s =>
      s.querySelector('foreignObject a[href^="https://example.com/loop-"]'));
    if (loopSvg) {
      const block = loopSvg.closest("[data-block]") || loopSvg.parentElement;
      const inFo = [...block.querySelectorAll(
        'foreignObject a[href^="https://example.com/loop-"]')];
      const outsideFo = [...block.querySelectorAll("a[href]")]
        .filter(a => !a.closest("foreignObject"));
      out.autoCarouselLinks = {
        inFo: inFo.length,
        hrefs: inFo.map(a => a.getAttribute("href")),
        outsideFo: outsideFo.length,
        outsideSamples: outsideFo.slice(0, 3).map(a => a.getAttribute("href")),
      };
    }

    // ⑤ spacer-collapse（2026-11-14 审计 F3）：塌陷后版面必须真正收干净。
    // 结构签名：viewBox="0 0 677 100000" 的根 svg（组件唯一产物）。
    // 0.3s 延迟 + 0.01s 动画早已结束（本 evaluate 之前已经跑了几十秒交互），
    // 这里再等 1s 兜底，然后量：
    //   · svg 的 computed height 必须是 0px（height 动画终态）；
    //   · 它所在块（注入后是 [data-block] 包裹层，没有就退到父元素）的
    //     getBoundingClientRect().height 必须 ≤ 1px——修复前 inline SVG 会留下
    //     line-height:normal 的行盒（16px 字体约 21px），这条会红。
    const spacerSvg = [...pm.querySelectorAll("svg")].find(s =>
      /^0 0 677 100000$/.test((s.getAttribute("viewBox") || "").trim()));
    if (spacerSvg) {
      const block = spacerSvg.closest("[data-block]") || spacerSvg.parentElement;
      await wait(1000);
      out.spacerCollapse = {
        blockHeight: +block.getBoundingClientRect().height.toFixed(2),
        svgHeight: +spacerSvg.getBoundingClientRect().height.toFixed(2),
        svgComputedHeight: getComputedStyle(spacerSvg).height,
        display: getComputedStyle(spacerSvg).display,
      };
    }

    return out;
  });
  console.log("  " + JSON.stringify(extra));

  const vc = extra.verticalCarousel;
  check("drag-carousel 纵向: 4 帧、视口高 400、内容高 1600",
    !!vc && vc.frames === 4
      && Math.abs(vc.clientHeight - 400) <= 1
      && Math.abs(vc.scrollHeight - 1600) <= 4,
    vc ? JSON.stringify(vc) : "未找到");
  check("drag-carousel 纵向: scrollTop=300 被 scroll-snap 吸附到第二帧（≈400）",
    !!vc && Math.abs(vc.scrollTopAfter - 400) <= 2,
    vc ? JSON.stringify(vc) : "未找到");

  const fpv = extra.framesPerView;
  check("drag-carousel framesPerView:2 + peek:8: 3 帧各 46%±1.5、第二帧露边、可横滑",
    !!fpv && fpv.frames === 3
      && fpv.framePcts.length === 3
      && fpv.framePcts.every(p => Math.abs(p - 46) <= 1.5)
      && fpv.secondLeftInside === true
      && fpv.scrollWidth > fpv.clientWidth,
    fpv ? JSON.stringify(fpv) : "未找到");

  const lb = extra.layoutBox;
  check("layout-box scroll:true: 4 格各 48.5%±1.5、8 条 caption、可横滑",
    !!lb && lb.cells === 4
      && lb.widths.length === 4
      && lb.widths.every(w => Math.abs(w - 48.5) <= 1.5)
      && lb.pCount === 8
      && lb.scrollWidth > lb.clientWidth,
    lb ? JSON.stringify(lb) : "未找到");
  check("layout-box scroll:true: scrollLeft 设为格宽后被吸附前进（>0）",
    !!lb && lb.scrollLeftAfter > 0,
    lb ? String(lb.scrollLeftAfter) : "未找到");

  const acl = extra.autoCarouselLinks;
  check("auto-carousel 逐帧外链: 3 个 fo 内 loop 链接、fo 外 0 个",
    !!acl && acl.inFo === 3
      && acl.hrefs.every(h => /^https:\/\/example\.com\/loop-[123]$/.test(h))
      && acl.outsideFo === 0,
    acl ? JSON.stringify(acl) : "未找到");

  // spacer-collapse（审计 F3）：display:block 让 inline SVG 的行盒消失，
  // 塌陷结束后块高必须 ≤ 1px；SVG computed height 必须已经是 0px。
  const spc = extra.spacerCollapse;
  check("spacer-collapse: 塌陷后 SVG computed height = 0px",
    !!spc && spc.svgComputedHeight === "0px",
    spc ? JSON.stringify(spc) : "未找到");
  check("spacer-collapse: display:block 生效（inline SVG 行盒已消失）",
    !!spc && spc.display === "block",
    spc ? JSON.stringify(spc) : "未找到");
  check("spacer-collapse: 塌陷后块高 ≤ 1px（版面收干净）",
    !!spc && spc.blockHeight <= 1,
    spc ? JSON.stringify(spc) : "未找到");

  // ── door-reveal（block 31）：必须用 page.mouse 真点，不能 dispatchEvent ──
  // 组件靠 SMIL begin="click"（事件目标语义：动画只监听父 <g> 上的点击）。
  // 结构签名：根 svg 的直接子元素 = 底图 foreignObject + 两扇门 <g>；
  // 每扇门 = foreignObject（半宽背景）+ rect[opacity=0]（透明热区）+
  // animateTransform[type=translate]（滑走动画）。
  //
  // 点左半（25% 宽 / 50% 高）→ 左门 computed transform.m41 ≤ -600（设计值 -677），
  // 右门仍为 0；再点右半（75% 宽）→ 右门 m41 ≥ +600。底图 foreignObject
  // 在两次点击后都必须还在（门滑走露出的是它）。
  const doorGeom = await fresh.evaluate(() => {
    const pm = document.querySelector(".rich_media_content .ProseMirror");
    const svg = [...pm.querySelectorAll("svg")].find(s => {
      const cs = [...s.children];
      if (cs.length !== 3) return false;
      if (cs[0].tagName.toLowerCase() !== "foreignobject") return false;
      return cs.slice(1).every(g =>
        g.tagName.toLowerCase() === "g"
        && g.querySelector(":scope > foreignObject")
        && g.querySelector(':scope > rect[opacity="0"]')
        && g.querySelector(':scope > animateTransform[type="translate"]'));
    });
    if (!svg) return { found: false };
    svg.scrollIntoView({ block: "center", inline: "nearest" });
    const r = svg.getBoundingClientRect();
    const panels = [...svg.children].slice(1);
    const tx = g => {
      const t = getComputedStyle(g).transform;
      if (!t || t === "none") return 0;
      try { return +new DOMMatrix(t).m41.toFixed(1); } catch (e) { return NaN; }
    };
    const cx = r.left + r.width * 0.25;
    const cy = r.top + r.height * 0.5;
    const hit = document.elementFromPoint(cx, cy);
    return {
      found: true,
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      baseFo: !!svg.querySelector(":scope > foreignObject"),
      panels: panels.length,
      leftBefore: tx(panels[0]),
      rightBefore: tx(panels[1]),
      cx, cy,
      hitInside: !!hit && (hit === svg || svg.contains(hit)),
      hitTag: hit ? hit.tagName.toLowerCase() : null,
    };
  });

  // 重复读门板状态：每次 evaluate 都重新按结构签名找同一个 svg
  // （Node 与 page 之间不能传 DOM 引用；结构签名保证找到的是同一块）。
  const readDoor = () => fresh.evaluate(() => {
    const pm = document.querySelector(".rich_media_content .ProseMirror");
    const svg = [...pm.querySelectorAll("svg")].find(s => {
      const cs = [...s.children];
      if (cs.length !== 3) return false;
      if (cs[0].tagName.toLowerCase() !== "foreignobject") return false;
      return cs.slice(1).every(g =>
        g.tagName.toLowerCase() === "g"
        && g.querySelector(":scope > foreignObject")
        && g.querySelector(':scope > rect[opacity="0"]')
        && g.querySelector(':scope > animateTransform[type="translate"]'));
    });
    if (!svg) return { found: false };
    const panels = [...svg.children].slice(1);
    const tx = g => {
      const t = getComputedStyle(g).transform;
      if (!t || t === "none") return 0;
      try { return +new DOMMatrix(t).m41.toFixed(1); } catch (e) { return NaN; }
    };
    return {
      found: true,
      baseFo: !!svg.querySelector(":scope > foreignObject"),
      panels: panels.length,
      left: tx(panels[0]),
      right: tx(panels[1]),
    };
  });

  check("door-reveal: 底图 foreignObject + 两扇门结构在位（注入后）",
    !!doorGeom.found && doorGeom.baseFo === true && doorGeom.panels === 2
      && doorGeom.leftBefore === 0 && doorGeom.rightBefore === 0,
    JSON.stringify(doorGeom));

  // 等门板滑到目标位置（或超时）。超时也返回最后一次读到的值，让断言按
  // **真实数值**失败，而不是因为「没等到」而被误判成没动。
  //
  // 为什么不再用固定 sleep(900)：door-reveal 的滑走是 dur=0.6s 的 SMIL
  // animateTransform，begin="click" 到第一帧之间有调度延迟；而注入后的编辑器
  // 页带着 33 个 SVG 组件，headless 下每帧都很贵。2026-11-14 实测两次全量
  // E2E，900ms 分别落在动画中段的 -94（第一次点击）与 +140.3（第二次点击），
  // 同一份代码换个时序就换个断言红——这是 harness 在跟渲染调度赌运气，不是
  // 组件缺陷。设计值 -677/+677 与 -600/+600 的断言口径一字未改。
  const waitDoor = async (pred, timeoutMs) => {
    const t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < (timeoutMs == null ? 20000 : timeoutMs)) {
      last = await readDoor();
      if (last && last.found && pred(last)) return last;
      await sleep(250);
    }
    return last;
  };

  let doorL = null, doorR = null;
  if (doorGeom.found) {
    await fresh.mouse.click(doorGeom.cx, doorGeom.cy);
    doorL = await waitDoor(d => d.left <= -600);
    await fresh.mouse.click(
      doorGeom.rect.left + doorGeom.rect.width * 0.75,
      doorGeom.rect.top + doorGeom.rect.height * 0.5);
    doorR = await waitDoor(d => d.right >= 600 && d.left <= -600);
  }
  console.log("  " + JSON.stringify({ doorGeom, doorL, doorR }));
  check("door-reveal: 点左半 → 左门 m41 ≤ -600、右门不动、底图仍在位",
    !!doorL && doorL.found && doorL.baseFo
      && doorL.left <= -600 && Math.abs(doorL.right) < 1,
    doorL ? JSON.stringify(doorL) : "未找到");
  check("door-reveal: 点右半 → 右门 m41 ≥ +600（左门保持滑出）",
    !!doorR && doorR.found
      && doorR.right >= 600 && doorR.left <= -600,
    doorR ? JSON.stringify(doorR) : "未找到");

  check("editor page clean", errors.length === 0, errors.join(" | "));

  await browser.close();
  server.close();
  console.log("");
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("FATAL", e); process.exit(2); });
