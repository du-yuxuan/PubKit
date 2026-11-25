// 逐块截图：把预览页的每个 `data-block` 单独存成一张 PNG。
//
// 用法：
//   node shoot.cjs <page.html> <outDir> [--full] [--scale N]
//
// 口径（改这里就等于改基线，必须连 README.md 一起改）：
//   · 视口 1000×800，deviceScaleFactor 1
//   · 缩放强制 1：把 #pv-zoom-inner 的 zoom 钉成 1。**不能**依赖窗口宽度
//     自适应——预览外壳的 __fitZoom 会按 clientWidth 算 ratio，窗口一窄
//     整页缩放，基线就不再是 677 画布的原尺寸。
//   · 远端图换成确定性占位图（见 stubPng）：否则离线跑不了、且 CDN 照片
//     会变，before/after 的差异就混进了与我们的代码无关的噪声。
//   · SMIL 全部 pauseAnimations() + setCurrentTime(0)：这是确定性的来源。
//     auto-carousel / danmaku / parallax / motion-in(loop) 这些是 indefinite
//     动画，截图时刻差几毫秒就是另一帧；seek 到 0 而不是「停在当前」，
//     因为当前时刻取决于机器快慢，换机器复现不了。
//   · 高于 MAX_BLOCK_H 的块只截顶部 MAX_BLOCK_H 像素（记 clipped:true），
//     完整盒子尺寸仍进 index.json 由 compare 侧比。spacer-collapse 在 t=0
//     还没塌陷，盒子是 677×99704——整块存下来既没信息量又撑爆仓库。
//   · 全尺寸 PNG 走 --full（落 outDir/full/）；默认落 --scale 降采样的小图，
//     小图才进得了 git。
'use strict';

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const REPO = path.resolve(__dirname, '..', '..');
const require2 = createRequire(path.join(REPO, 'tests', 'package.json'));
const puppeteer = require2('puppeteer');
const png = require('./png.cjs');

const VIEW_W = 1000, VIEW_H = 800;
// 单块截图的高度上限（CSS px）。超出的块只存顶部这一段。
// 4000 覆盖了 dismiss-overlay 的 1186 与所有正常组件；唯一超限的是
// spacer-collapse 在 t=0 的未塌陷形态（677×99704）。
const MAX_BLOCK_H = 4000;

// URL → 确定性占位图。颜色由 URL 的 FNV-1a 哈希推：同 URL 永远同色，
// 不同 URL 大概率不同色（能区分「引错了图」与「图没变」）。
function stubPng(url) {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
  // 落在中性灰蓝区间（避免出现品牌色被误读成「组件用了强调色」）
  const r = 150 + (h & 0x3f);
  const g = 158 + ((h >>> 6) & 0x3f);
  const b = 166 + ((h >>> 12) & 0x3f);
  const S = 64;
  const buf = Buffer.alloc(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    // 中间加一条对角亮线，让「图有没有铺满盒子」肉眼可判
    const x = i % S, y = Math.floor(i / S);
    const edge = (Math.abs(x - y) < 2) ? 40 : 0;
    buf[i * 4] = Math.min(255, r + edge);
    buf[i * 4 + 1] = Math.min(255, g + edge);
    buf[i * 4 + 2] = Math.min(255, b + edge);
    buf[i * 4 + 3] = 255;
  }
  return png.encode(S, S, buf);
}

// 轮询到「连续 stableFrames 帧几何不变」或超时。返回 { stable, frames }。
async function waitStable(page, frames, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null, same = 0, rounds = 0;
  while (Date.now() < deadline) {
    const snap = await page.evaluate(() => {
      const out = [];
      const blocks = document.querySelectorAll('[data-block]');
      for (const b of blocks) {
        const r = b.getBoundingClientRect();
        out.push([Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100]);
      }
      return out;
    });
    const key = JSON.stringify(snap);
    if (key === last) { same++; } else { same = 0; last = key; }
    rounds++;
    if (same >= frames) return { stable: true, rounds: rounds };
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
  }
  return { stable: false, rounds: rounds };
}

(async () => {
  const args = process.argv.slice(2);
  const page_ = args[0], outDir = args[1];
  const full = args.indexOf('--full') >= 0;
  if (!page_ || !outDir) {
    console.error('用法：node shoot.cjs <page.html> <outDir> [--full]');
    process.exit(2);
  }
  const pagePath = path.resolve(page_);
  if (!fs.existsSync(pagePath)) { console.error('找不到页面：' + pagePath); process.exit(2); }
  fs.mkdirSync(outDir, { recursive: true });

  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: VIEW_W, height: VIEW_H, deviceScaleFactor: 1 });
    // ── 远端图一律换成确定性占位图 ──
    // 两个 demo 页各有 49 处远端 background-image（all-components 走
    // images.unsplash.com，style-demo 走 picsum.photos）。留着它们，基线
    // 就有两个致命问题：① 离线/被墙时 goto 直接 60s 超时（style-demo 就是
    // 这样挂的）；② 即使通了，CDN 返回的照片会变，before/after 的差异就
    // 混进了「照片换了」这种与我们的代码无关的噪声。
    // 所以这里拦掉所有非 file:// 请求，按 URL 哈希回一张**同色不同值**的
    // 占位图：不同图仍可区分（能抓「引错了图」），但完全确定性、可离线复现。
    // 代价：基线记录的是「组件框架 + 排版」，不是照片内容本身。README 已写明。
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.url().startsWith('file://')) { req.continue().catch(() => {}); return; }
      req.respond({ status: 200, contentType: 'image/png', body: stubPng(req.url()) }).catch(() => {});
    });

    // 不用 networkidle0：远端图被拦掉后 network 仍有连接生命周期，
    // networkidle0 在部分环境下不收敛。改成 load + 轮询图片解码完。
    await page.goto('file:///' + pagePath.split(String.fromCharCode(92)).join('/'),
      { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => {
      const imgs = Array.from(document.images);
      return imgs.every((i) => i.complete) && document.readyState === 'complete';
    }, { timeout: 60000 });

    // 缩放强制 1：直接钉 inline style，并读回 computed 值作为证据。
    const zoom = await page.evaluate(() => {
      const inner = document.getElementById('pv-zoom-inner');
      if (inner) inner.style.zoom = '1';
      const z = document.getElementById('pv-zoom');
      if (z) z.style.height = '';
      return {
        hasInner: !!inner,
        innerW: inner ? Math.round(inner.getBoundingClientRect().width) : 0,
        computedZoom: inner ? getComputedStyle(inner).zoom : null,
      };
    });
    console.log('zoom:', JSON.stringify(zoom));

    // 把每棵 SVG 的 SMIL 时钟**钉在 0 并暂停**。
    //
    // 这一步是基线确定性的来源，不是可选优化：auto-carousel / swipe-gallery /
    // danmaku / parallax / motion-in(loop) / auto-motion / zone-flip / frame-anim
    // 这些组件的动画是 `begin="0s"` + `repeatCount="indefinite"`，截图的时刻
    // 差几毫秒就是另一帧。只靠「等几何稳定」抓不到它们——几何本来就不动，
    // 动的是 opacity / transform。
    //  seek 到 0 而不是「停在当前」：当前时刻取决于机器快慢，换了机器就复现不了。
    //  `begin="click"` 的动画在 t=0 仍处于基态（未点击）——正是基线要的形态。
    const paused = await page.evaluate(() => {
      let n = 0;
      for (const s of document.querySelectorAll('svg')) {
        try { s.pauseAnimations(); s.setCurrentTime(0); n++; } catch (e) { /* 非 SVG root */ }
      }
      return n;
    });
    console.log('smil paused at t=0:', paused, '棵');

    const stable = await waitStable(page, 3, 20000);
    console.log('settled:', JSON.stringify(stable));

    // 先量一次几何：零高度的块**不截图**。spacer-collapse 的设计终点就是
    // height 0（display:block + SMIL 把 height 打到 0），给它截图只会拿到
    // puppeteer 的 "Node has 0 height" 异常。这种块的「视觉」等于它的盒子
    // 尺寸，由 index.json 里的 box 记录、compare 侧比几何。
    const boxes = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-block]')).map((e) => {
        const r = e.getBoundingClientRect();
        return { id: e.getAttribute('data-block'), w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100 };
      }));
    const ids = boxes.map((b) => b.id);
    console.log('blocks:', ids.length, '（零高度 ' + boxes.filter((b) => b.w <= 0 || b.h <= 0).map((b) => b.id).join(',') + ' 跳过截图）');

    const fullDir = path.join(outDir, 'full');
    if (full) fs.mkdirSync(fullDir, { recursive: true });
    const scale = Number((args[args.indexOf('--scale') + 1]) || 2);

    const rows = [];
    for (const bx of boxes) {
      const id = bx.id;
      if (bx.w <= 0 || bx.h <= 0) {
        rows.push({ id: id, w: bx.w, h: bx.h, bytes: 0, skipped: 'zero-height' });
        continue;
      }
      const h = await page.$('[data-block="' + id + '"]');
      if (!h) { console.error('block ' + id + ' 找不到'); process.exit(3); }
      let buf, clipped = false;
      if (bx.h > MAX_BLOCK_H) {
        // 只截顶部 MAX_BLOCK_H。clip 是**页面**坐标系；本脚本不滚动页面，
        // 所以页面坐标 = 文档坐标。
        const box = await h.boundingBox();
        buf = await page.screenshot({
          type: 'png',
          clip: { x: box.x, y: box.y, width: box.width, height: MAX_BLOCK_H },
        });
        clipped = true;
      } else {
        buf = await h.screenshot({ type: 'png' });
      }
      const name = 'b' + String(id).padStart(2, '0') + '.png';
      if (full) fs.writeFileSync(path.join(fullDir, name), buf);
      const img = png.decode(buf);
      const small = png.downscale(img, scale);
      fs.writeFileSync(path.join(outDir, name), png.encode(small.width, small.height, small.data));
      rows.push({ id: id, w: img.width, h: img.height, bytes: buf.length, clipped: clipped });
    }
    fs.writeFileSync(path.join(outDir, 'index.json'),
      JSON.stringify({ page: path.basename(pagePath), viewport: [VIEW_W, VIEW_H], deviceScaleFactor: 1, zoom: zoom, settled: stable, smilPausedAtZero: paused, blocks: rows }, null, 2));
    console.log('written:', outDir, '（' + rows.length + ' 块，截图 ' + rows.filter((r) => !r.skipped).length + ' 张）');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
