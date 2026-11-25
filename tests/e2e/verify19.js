// verify19 — P1 交互组件的**真实点击**验收（裸 Chrome，verify18 同款路线）。
//
// 为什么值得单开一个 suite：zone-flip 的态切换 / clip-reveal 的 width 扩张 /
// dismiss-overlay 的退场都是「点击驱动 + SMIL 执行」——单测验的是产物字符串，
// 证明不了浏览器里真的动（段数不齐 / 大小写 / keyTimes 小数任一环节出错都是
// **静默失效**：不报错、不降级、就是不动）。verify18 验的是 svg-card 的
// 自动逐条点亮（无需点击）；本 suite 验的是三个**必须点一下才动**的组件：
// 用 page.mouse 真点热区中心（elementFromPoint 先确认命中，不靠文档序猜），
// 再采样 computed 值，证明动画链在跑。
//
// 三个组件的判据物理基础（为什么不是恒真）：
//   zone-flip      嵌套状态层 + 按 target 定深的热区，视觉态 = 最深点亮层。
//                  初始只有态 0 的基值 animate（begin=0s）在跑 → [1,0,0]；
//                  点热区 1 触发它祖先链上的触发 animate（0;1 + linear fade）
//                  → [1,1,0]；点热区 2 → [1,1,1]。若触发动画被浏览器丢弃
//                  （静默失效）或基值没写（非首态一进正文就可见），采样立刻可见。
//   clip-reveal    扩张器 svg 的 width 动画 100%→1819.1%（dur=12000s ×
//                  keyTimes[1]=0.0001 → 有效时长 1.2s）。段数不齐（3 values
//                  只需 2 条 keySplines）或 calcMode 退化成 discrete 时，
//                  宽度不涨或瞬跳——采样序列两者都能区分。
//   dismiss-overlay 点击后四连击：**根 svg** 的 opacity 1→0（**显式 linear**，
//                  a6 实测 +200ms = 0.500；2026-11-14 F1 修复起 fade 的靶子
//                  从 <g> 挪到根 svg）、g 的 translate 左移 -1254、根 svg 的
//                  width 100%→696.9%（有效 3.0s）、热区 rect x→10000 灭区。
//                  灭区后整块 pointer-events 归零 → 原坐标点不到任何交互面。
//
// 采样节奏沿用 verify18 先例（60ms 级）；过渡态采样在页内做（带时间戳），
// 避免 Node↔page 往返 latency 污染斜率。
'use strict';
const puppeteer = require('puppeteer');
const path = require('path');
const R = require(path.join(__dirname, '..', '..', 'skill', 'mp-wechat-layout', 'lib', 'render.js'));

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 图片地址用不可解析的 mmbiz 占位（background-image 加载失败不影响布局，
// 与 verify18 同款）；路径段带语义，供渲染面断言按 src 认层。
const IMG = {
  zf1: 'https://mmbiz.qpic.cn/mmbiz_png/zf-state1/750/800',
  zf2: 'https://mmbiz.qpic.cn/mmbiz_png/zf-state2/750/800',
  zf3: 'https://mmbiz.qpic.cn/mmbiz_png/zf-state3/750/800',
  crCover: 'https://mmbiz.qpic.cn/mmbiz_png/crv-cover/750/140',
  crFull: 'https://mmbiz.qpic.cn/mmbiz_png/crv-full/750/2400',
  doBg: 'https://mmbiz.qpic.cn/mmbiz_png/do-overlay/750/1530',
};

// 线性回归斜率（opacity 单位 / ms）。只用 (0.05, 0.95) 开区间内的样本，
// 常量时间偏移在差分里抵掉，所以不依赖点击时刻的绝对对齐。
function fadeSlopeMs(series) {
  const pts = series.filter(s => s.o > 0.05 && s.o < 0.95);
  if (pts.length < 3) return null;
  const n = pts.length;
  const mt = pts.reduce((a, p) => a + p.t, 0) / n;
  const mo = pts.reduce((a, p) => a + p.o, 0) / n;
  let num = 0, den = 0;
  for (const p of pts) { num += (p.t - mt) * (p.o - mo); den += (p.t - mt) * (p.t - mt); }
  return den === 0 ? null : num / den;
}

// 查找器说明：clip-reveal 的扩张器 / dismiss-overlay 的根 svg 都是「唯一带直接子级
// animate[attributeName="width"] 的 svg」——各 evaluate 内联同款查找（不抽成常量：
// 页内代码走 evaluate 序列化，抽出去反而多一跳间接）。

(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 700, height: 900 });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));

  // ══════════════════ ① zone-flip：点上热区切态 ══════════════════
  const zf = R.render({
    title: 'zone-flip 点击链',
    blocks: [{
      type: 'zone-flip', height: 800, fade: '0.3s',
      states: [{ src: IMG.zf1 }, { src: IMG.zf2 }, { src: IMG.zf3 }],
      zones: [
        { x: 75, y: 600, width: 240, height: 150, target: 1 },
        { x: 360, y: 600, width: 240, height: 150, target: 2 },
      ],
    }],
  }).payload.html;
  await page.setContent('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' + zf + '</body></html>');
  await sleep(300);

  const zfDom = await page.evaluate(() => {
    const svg = document.querySelector('svg');
    const layers = [...svg.querySelectorAll('foreignObject')].map(fo => ({
      el: fo.parentElement,
      bg: (fo.querySelector('section') || {}).style ?
        fo.querySelector('section').style.backgroundImage : '',
    }));
    const rects = [...svg.querySelectorAll('rect')].map(r => ({
      el: r, x: r.getAttribute('x'), y: r.getAttribute('y'),
      w: r.getAttribute('width'), h: r.getAttribute('height'),
    }));
    return {
      layerCount: layers.length,
      bgs: layers.map(l => l.bg),
      opacities: layers.map(l => getComputedStyle(l.el).opacity),
      rects: rects.map(r => ({ x: r.x, y: r.y, w: r.w, h: r.h })),
      animates: svg.querySelectorAll('animate[attributeName="opacity"]').length,
      mpStyleType: document.querySelectorAll('mp-style-type').length,
    };
  });
  // 渲染面：3 个状态层各扛一张状态图（src 对得上）、2 个热区几何与 props 一致、
  // 每层 2 条 opacity animate（基值 + 触发）、文末 mp-style-type 在。
  check('渲染面：3 个状态层、3 张状态图（src 逐一对应）',
    zfDom.layerCount === 3 && zfDom.bgs.length === 3 &&
    zfDom.bgs[0].includes('zf-state1') && zfDom.bgs[1].includes('zf-state2') &&
    zfDom.bgs[2].includes('zf-state3'),
    JSON.stringify(zfDom.bgs));
  check('渲染面：2 个热区（x=75/x=360, y=600, 240×150，与 props 一致）',
    zfDom.rects.length === 2 &&
    JSON.stringify(zfDom.rects) === JSON.stringify([
      { x: '360', y: '600', w: '240', h: '150' },
      { x: '75', y: '600', w: '240', h: '150' }]),
    JSON.stringify(zfDom.rects));
  check('渲染面：6 条 opacity animate（3 基值 + 3 触发）+ 文末 mp-style-type',
    zfDom.animates === 6 && zfDom.mpStyleType === 1,
    'animates=' + zfDom.animates + ' mpStyleType=' + zfDom.mpStyleType);

  const zfLayers = () => page.evaluate(() =>
    [...document.querySelectorAll('svg foreignObject')]
      .map(fo => +getComputedStyle(fo.parentElement).opacity));
  const zfHit = x => page.evaluate(x => {
    const r = [...document.querySelectorAll('svg rect')].find(t => t.getAttribute('x') === String(x));
    const b = r.getBoundingClientRect();
    const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return { hit: el === r, cx: b.left + b.width / 2, cy: b.top + b.height / 2 };
  }, x);

  // 初始只有态 0 亮（基值 animate begin=0s 钉住；非首态一进正文不可见）
  const zfInit = await zfLayers();
  check('初始只有态 0 的层 opacity=1（[1,0,0]）',
    JSON.stringify(zfInit) === '[1,0,0]', JSON.stringify(zfInit));

  const z1 = await zfHit(75);
  const z2 = await zfHit(360);
  check('两个热区中心 elementFromPoint 命中自身（点击面真的在那）',
    z1.hit && z2.hit, 'zone1=' + z1.hit + ' zone2=' + z2.hit);

  // 过渡态采样：页内 20ms 间隔，先起采样器再点（避免往返 latency）。
  const zfFade = page.evaluate(() => new Promise(resolve => {
    const layers = [...document.querySelectorAll('svg foreignObject')].map(fo => fo.parentElement);
    const out = [];
    const iv = setInterval(() => {
      out.push(layers.map(g => +getComputedStyle(g).opacity));
      if (out.length > 30) { clearInterval(iv); resolve(out); }
    }, 20);
  }));
  await sleep(30);
  await page.mouse.click(z1.cx, z1.cy);
  const fadeSeries = await zfFade;
  const midVals = fadeSeries.map(s => s[1]).filter(o => o > 0.05 && o < 0.95);
  const monotone = fadeSeries.every((s, i) => i === 0 || s[1] >= fadeSeries[i - 1][1] - 1e-9);
  check('点热区 1 后态 1 是**线性渐变动画**（采到 ≥5 个中间值且单调不减）',
    midVals.length >= 5 && monotone,
    '中间值 ' + midVals.length + ' 个（min ' + Math.min.apply(null, midVals).toFixed(3) +
    ' / max ' + Math.max.apply(null, midVals).toFixed(3) + '），单调=' + monotone);

  const zfAfter1 = await zfLayers();
  check('点热区 1 → [1,1,0]（嵌套模型：视觉态 = 最深点亮层，态 1 可见）',
    JSON.stringify(zfAfter1) === '[1,1,0]', JSON.stringify(zfAfter1));

  await page.mouse.click(z2.cx, z2.cy);
  await sleep(500);
  const zfAfter2 = await zfLayers();
  check('点热区 2 → [1,1,1]（前进链走到态 2）',
    JSON.stringify(zfAfter2) === '[1,1,1]', JSON.stringify(zfAfter2));

  // 已知平台限制（组件头注释 ③）：回退到更浅态做不到，浅热区是 no-op。
  // 不断言回退，但把「亮过即冻住」钉住——重复点不重放、也不把已亮的层关掉。
  await page.mouse.click(z1.cx, z1.cy);
  await sleep(400);
  const zfAfter3 = await zfLayers();
  check('再点热区 1 不回退不重放（[1,1,1] 不变；target ≤ 当前态 = no-op）',
    JSON.stringify(zfAfter3) === '[1,1,1]', JSON.stringify(zfAfter3));

  // ══════════════════ ② clip-reveal：点击后 width 扩张 ══════════════════
  const cr = R.render({
    title: 'clip-reveal 点击链',
    blocks: [{
      type: 'clip-reveal',
      coverSrc: IMG.crCover, coverH: 126,
      fullSrc: IMG.crFull, fullH: 2166,
    }],
  }).payload.html;
  await page.setContent('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' + cr + '</body></html>');
  await sleep(300);

  const crDom = await page.evaluate(() => {
    const exp = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const host = exp.parentElement;
    const clip = host.parentElement;
    const shell = clip.querySelector('section');
    const base = [...shell.querySelectorAll('svg')];
    const rect = exp.querySelector('rect');
    return {
      baseCount: base.length,
      baseLabels: base.map(s => s.getAttribute('aria-label')),
      baseViewBoxes: base.map(s => s.getAttribute('viewBox')),
      expViewBox: exp.getAttribute('viewBox'),
      widthAnim: (() => { const a = exp.querySelector('animate[attributeName="width"]');
        return { values: a.getAttribute('values'), keyTimes: a.getAttribute('keyTimes'),
                 splines: a.getAttribute('keySplines'), dur: a.getAttribute('dur'),
                 fill: a.getAttribute('fill'), restart: a.getAttribute('restart') }; })(),
      hotRect: !!rect,
      rectPE: rect ? getComputedStyle(rect).pointerEvents : null,
      hostPE: getComputedStyle(host).pointerEvents,
      clipOverflow: getComputedStyle(clip).overflow,
      mpStyleType: document.querySelectorAll('mp-style-type').length,
    };
  });
  // 渲染面：零高壳里 2 张底图（封面 126 / 全图 2166 的 viewBox）、1 个扩张器
  // （viewBox 同封面高，width 动画 3 段值 + 3 段 keyTimes + 2 条 keySplines）、
  // 1 个灭区热区（painted 接点击）、裁剪窗 overflow:hidden。
  check('渲染面：2 张底图（封面 677×126 / 全图 677×2166）+ 1 个扩张器 + 1 个灭区热区',
    crDom.baseCount === 2 &&
    JSON.stringify(crDom.baseLabels) === JSON.stringify(['折叠封面', '展开全图']) &&
    JSON.stringify(crDom.baseViewBoxes) === JSON.stringify(['0 0 677 126', '0 0 677 2166']) &&
    crDom.expViewBox === '0 0 677 126' && crDom.hotRect === true,
    JSON.stringify(crDom));
  check('渲染面：width 动画段数齐（3 values / 3 keyTimes / 2 keySplines）+ 裁剪窗 overflow:hidden',
    crDom.widthAnim.values === '100%;1819.1%;1819.1%' &&
    crDom.widthAnim.keyTimes === '0;0.0001;1' &&
    (crDom.widthAnim.splines.match(/0\.42/g) || []).length === 2 &&
    crDom.widthAnim.fill === 'freeze' && crDom.widthAnim.restart === 'never' &&
    crDom.clipOverflow === 'hidden',
    JSON.stringify(crDom.widthAnim) + ' overflow=' + crDom.clipOverflow);

  const crGeom = () => page.evaluate(() => {
    const exp = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const host = exp.parentElement;
    const clip = host.parentElement;
    const shell = clip.querySelector('section');
    const cover = shell.querySelector('svg');
    const rect = exp.querySelector('rect');
    const b = rect.getBoundingClientRect();
    return {
      expW: +exp.getBoundingClientRect().width.toFixed(1),
      hostW: +host.getBoundingClientRect().width.toFixed(1),
      clipH: +clip.getBoundingClientRect().height.toFixed(1),
      coverW: +cover.getBoundingClientRect().width.toFixed(1),
      coverH: +cover.getBoundingClientRect().height.toFixed(1),
      hit: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === rect,
      cx: b.left + b.width / 2, cy: b.top + b.height / 2,
      hostPE: getComputedStyle(host).pointerEvents,
    };
  });
  const g0 = await crGeom();
  check('初始态：扩张器宽 = 宿主宽（100% 起跳）、封面盒 677×126',
    g0.expW === g0.hostW && g0.coverW === 677 && g0.coverH === 126,
    JSON.stringify({ expW: g0.expW, hostW: g0.hostW, coverW: g0.coverW, coverH: g0.coverH }));
  check('热区中心 elementFromPoint 命中（宿主/扩张器 pointer-events:none，热区 painted 接上）',
    g0.hit && g0.hostPE === 'none' && crDom.rectPE === 'painted',
    'hit=' + g0.hit + ' hostPE=' + g0.hostPE + ' rectPE=' + crDom.rectPE);

  await page.mouse.click(g0.cx, g0.cy);
  await sleep(200);                       // 200ms 起采
  const crSamples = [];
  for (let k = 0; k < 34; k++) {          // 60ms 级采 2s
    crSamples.push(await page.evaluate(() => {
      const exp = [...document.querySelectorAll('svg')]
        .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
      return +exp.getBoundingClientRect().width.toFixed(1);
    }));
    await sleep(60);
  }
  const crMax = Math.max.apply(null, crSamples);
  const crGrow = crSamples.every((w, i) => i === 0 || w >= crSamples[i - 1] - 0.5);
  check('点击后扩张器宽随时间增长：max > 封面宽 3 倍（' + (g0.coverW * 3).toFixed(0) + 'px）',
    crMax > g0.coverW * 3, 'max=' + crMax + ' 首采=' + crSamples[0] + ' 末采=' + crSamples[crSamples.length - 1]);
  check('扩张单调不减（在长大，不是瞬跳）',
    crGrow, JSON.stringify(crSamples.filter((w, i) => i % 4 === 0)));
  const crF1 = await page.evaluate(() => {
    const exp = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    return +exp.getBoundingClientRect().width.toFixed(1);
  });
  await sleep(400);
  const crF2 = await page.evaluate(() => {
    const exp = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    return +exp.getBoundingClientRect().width.toFixed(1);
  });
  const gEnd = await crGeom();
  check('fill=freeze：有效时长（1.2s）过后宽值冻结（两次采样 400ms 间隔相等）',
    crF1 === crF2 && Math.abs(crF2 - crMax) < 1, crF1 + ' vs ' + crF2);
  check('裁剪窗高 > 封面高 3 倍（全图真的被露出来，不只是 svg 在长）',
    gEnd.clipH > gEnd.coverH * 3,
    'clipH=' + gEnd.clipH + ' coverH=' + gEnd.coverH);

  // ══════════════════ ③ dismiss-overlay：点击后退场四连击 ══════════════════
  // 前置一根 10000px 的 spacer：大负 margin-top 按包含块**宽度**解析，
  // 卡片要落在第一屏，自然位置必须先被推到文章很下面（与 demo 里它是最后一块同构）。
  const do_ = R.render({
    title: 'dismiss-overlay 点击链',
    blocks: [{
      type: 'dismiss-overlay',
      src: IMG.doBg, viewH: 1382, growPct: 6.969, growDur: 3.0,
      fadeDur: 0.4, slideX: -1254, slideDelay: 0.4,
    }],
  }).payload.html;
  await page.setContent('<!DOCTYPE html><html><head><meta charset="utf-8"></head>' +
    '<body style="margin:0"><section style="height:10000px"></section>' + do_ + '</body></html>');
  await sleep(300);

  const doDom = await page.evaluate(() => {
    const svg = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const g = svg.querySelector(':scope > g');
    const rect = g.querySelector(':scope > rect');
    const fsec = svg.querySelector('foreignObject section');
    const section = svg.closest('section');
    const anims = [...svg.querySelectorAll('animate, animateTransform')].map(a => ({
      tag: a.tagName.toLowerCase(),
      name: a.getAttribute('attributeName'),
      values: a.getAttribute('values'),
      dur: a.getAttribute('dur'),
      calc: a.getAttribute('calcMode'),
      parent: a.parentElement.tagName.toLowerCase(),
    }));
    return {
      viewBox: svg.getAttribute('viewBox'),
      rootBg: svg.style.backgroundImage,
      foBg: fsec ? fsec.style.backgroundImage : null,
      gChildren: [...g.children].map(c => c.tagName.toLowerCase()),
      svgPE: getComputedStyle(svg).pointerEvents,
      sectionPE: getComputedStyle(section).pointerEvents,
      marginTop: section.style.marginTop,
      rectPE: getComputedStyle(rect).pointerEvents,
      anims: anims,
      mpStyleType: document.querySelectorAll('mp-style-type').length,
    };
  });
  // 渲染面：根 svg 677×1382 当画布（**不再**扛底图）、底图在 <g> 的 foreignObject
  // 里（fo 载体，F1 修复）、1 个 painted 灭区热区、opacity 1;0（显式 linear，
  // 2026-11-14 起挂在**根 svg** 上）+ translate -1254（留在 <g> 上）、根 svg width
  // 3 段值、外层 section 大负 margin-top。
  check('渲染面：浮层 svg 677×1382 当画布 + 底图在 <g> 的 foreignObject 里',
    doDom.viewBox === '0 0 677 1382' && doDom.rootBg === '' &&
    !!doDom.foBg && doDom.foBg.includes('do-overlay') &&
    doDom.gChildren[0] === 'foreignobject' && doDom.gChildren[1] === 'rect' &&
    doDom.svgPE === 'none' && doDom.sectionPE === 'none' &&
    parseFloat(doDom.marginTop) < -1000,
    JSON.stringify({ viewBox: doDom.viewBox, rootBg: doDom.rootBg, foBg: doDom.foBg, gChildren: doDom.gChildren, marginTop: doDom.marginTop }));
  check('渲染面：退场编排 4 条动画（热区 x→10000 灭区 / translate -1254 / opacity 1;0 linear / width 3 段值）+ 热区 painted',
    (() => {
      const kill = doDom.anims.find(a => a.name === 'x');
      const op = doDom.anims.find(a => a.name === 'opacity');
      const tr = doDom.anims.find(a => a.tag === 'animatetransform' && a.name === 'transform');
      const w = doDom.anims.find(a => a.name === 'width');
      return !!kill && kill.values === '10000' && kill.dur === '0.01s' &&
        !!op && op.values === '1;0' && op.calc === 'linear' && op.parent === 'svg' &&
        !!tr && tr.values === '-1254 0' && tr.parent === 'g' &&
        !!w && w.values === '100%;696.9%;696.9%' && w.dur === '30000s' &&
        doDom.rectPE === 'painted' && doDom.mpStyleType === 1;
    })(),
    JSON.stringify(doDom.anims));

  const doGeom = () => page.evaluate(() => {
    const svg = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const g = svg.querySelector(':scope > g');
    const rect = g.querySelector(':scope > rect');
    const r = svg.getBoundingClientRect();
    const b = rect.getBoundingClientRect();
    return {
      svgW: +r.width.toFixed(1), top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1),
      hit: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === rect,
      cx: b.left + b.width / 2, cy: b.top + b.height / 2,
    };
  });
  const d0 = await doGeom();
  // 落点：负 margin 把卡片从文章很下面拉到第一屏（0 ≤ top < 视口高且底边超出视口）
  check('落点：大负 margin-top 把浮层拉进第一屏（盖住视口）',
    d0.top >= 0 && d0.top < 900 && d0.bottom > 900,
    JSON.stringify({ top: d0.top, bottom: d0.bottom, svgW: d0.svgW }));
  check('热区中心 elementFromPoint 命中（点击面在）', d0.hit, 'hit=' + d0.hit);

  // 点击 + 页内 40ms 采样（带时间戳，斜率用差分，不依赖点击时刻绝对对齐）
  // 采样对象是**根 <svg>** 的 opacity：2026-11-14 F1 修复起渐隐打在根 svg 上
  // （根 svg 的 opacity 作用于整棵子树，退场后连 fo 图层带热区一起真正不可见；
  // 挂在 <g> 上时微信管不到 foreignObject 里的 HTML，Chrome 里也会出现
  // 「fade 一个没有可见内容的组」这种空转）。
  const clickAt = Date.now();
  const doFade = page.evaluate(clickAt => new Promise(resolve => {
    const svg = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const t0 = clickAt - performance.timeOrigin;
    const out = [];
    const iv = setInterval(() => {
      out.push({ t: Math.round(performance.now() - t0), o: +getComputedStyle(svg).opacity });
      if (out.length > 25) { clearInterval(iv); resolve(out); }
    }, 40);
  }), clickAt);
  await page.mouse.click(d0.cx, d0.cy);
  const fade = await doFade;

  const ramp = fade.filter(s => s.o > 0.001);
  const lastO = fade[fade.length - 1].o;
  const nonIncreasing = fade.every((s, i) => i === 0 || s.o <= fade[i - 1].o + 1e-9);
  const midBand = fade.some(s => s.o >= 0.2 && s.o <= 0.8);
  const slope = fadeSlopeMs(fade);
  const slopePerSec = slope === null ? null : +(slope * 1000).toFixed(3);
  check('点击后**根 svg** opacity → 0 线性（非增、终值 0、有中间值）',
    nonIncreasing && lastO === 0 && midBand,
    '末值=' + lastO + ' 中间值样本=' + ramp.length + ' 非增=' + nonIncreasing);
  check('fade 斜率 ≈ 1/fadeDur = 2.5 /s（线性，不是 discrete 瞬移也不是不动）',
    slope !== null && Math.abs(slopePerSec + 2.5) < 0.8,
    '斜率=' + slopePerSec + ' /s');

  await sleep(1200);   // 等 slideDelay 0.4s + 放大中段
  const dMid = await page.evaluate(() => {
    const svg = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const g = svg.querySelector(':scope > g');
    return { transform: getComputedStyle(g).transform, svgW: +svg.getBoundingClientRect().width.toFixed(1) };
  });
  check('外层 g transform 含左移 -1254（slideDelay 后跳到终位并冻结；slide 仍挂 <g>：最外层 svg 无 transform 呈现属性）',
    /matrix\(1,\s*0,\s*0,\s*1,\s*-1254(\.\d+)?,\s*0\)/.test(dMid.transform),
    dMid.transform);
  check('根 svg width 在涨（放大的中段：> 初始 700 且 < 终值 696.9%）',
    dMid.svgW > 700 && dMid.svgW < 700 * 6.969,
    'svgW@1.2s=' + dMid.svgW);

  await sleep(2600);   // 放大有效时长 3.0s 走完
  const dEnd = await page.evaluate(() => {
    const svg = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const g = svg.querySelector(':scope > g');
    const rect = g.querySelector(':scope > rect');
    return {
      svgW: +svg.getBoundingClientRect().width.toFixed(1),
      opacity: getComputedStyle(svg).opacity,
      transform: getComputedStyle(g).transform,
      rectX: rect.x.animVal.value,
    };
  });
  check('放大终值 = 696.9% × 初始宽（6.969 倍，1% 容差）',
    Math.abs(dEnd.svgW - 700 * 6.969) < 700 * 6.969 * 0.01,
    'svgW=' + dEnd.svgW + ' 期望≈' + (700 * 6.969).toFixed(1));
  check('热区 rect 灭区（动画 x → 10000，绝对出画）',
    dEnd.rectX === 10000, 'animVal x=' + dEnd.rectX);

  // 灭区后整块 inert：用**点击前的原始热区中心**做命中测试（灭区后 rect 的
  // boundingBox 已被搬到 x=10000 处，拿它算坐标会得到视口外、恒为 null 的假证据）。
  // 命中项必须不是热区、也不在浮层 svg 里；再点一次也不改变任何已冻结的状态。
  const inert = await page.evaluate(pt => {
    const svg = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const g = svg.querySelector(':scope > g');
    const rect = g.querySelector(':scope > rect');
    const el = document.elementFromPoint(pt.x, pt.y);
    return {
      hitRect: el === rect,
      inOverlaySvg: !!el && !!el.closest('svg'),
      hitTag: el ? el.tagName : 'null',
      before: { o: getComputedStyle(svg).opacity, t: getComputedStyle(g).transform,
                w: +svg.getBoundingClientRect().width.toFixed(1) },
    };
  }, { x: d0.cx, y: d0.cy });
  await page.mouse.click(d0.cx, d0.cy);
  await sleep(500);
  const inertAfter = await page.evaluate(() => {
    const svg = [...document.querySelectorAll('svg')]
      .find(s => s.querySelector(':scope > animate[attributeName="width"]'));
    const g = svg.querySelector(':scope > g');
    return { o: getComputedStyle(svg).opacity, t: getComputedStyle(g).transform,
             w: +svg.getBoundingClientRect().width.toFixed(1) };
  });
  check('灭区后整块 inert：原坐标点不到热区/浮层 svg（命中 ' + inert.hitTag + '，在块容器上）',
    !inert.hitRect && !inert.inOverlaySvg,
    'hitRect=' + inert.hitRect + ' inOverlaySvg=' + inert.inOverlaySvg + ' hitTag=' + inert.hitTag);
  check('灭区后二次点击无任何状态变化（不重触发、不重放）',
    inertAfter.o === inert.before.o && inertAfter.t === inert.before.t &&
    inertAfter.w === inert.before.w,
    JSON.stringify({ before: inert.before, after: inertAfter }));

  check('全程无 pageerror', pageErrors.length === 0, JSON.stringify(pageErrors));

  await browser.close();
  console.log('');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error('FATAL', e.message); process.exit(2); });
