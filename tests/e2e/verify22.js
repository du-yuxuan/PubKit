// verify22 — 全组件**注入态**交互审计（只读，不修任何源码）。
//
// 与 verify17 的分工：
//   verify17 证明「内容能落进编辑器 + 净化没伤结构」；
//   本 suite 证明「落进编辑器之后，26 类 / 33 个实例的点击与动效**依然工作**」。
//
// 为什么单独做一轮：2026-11-14 的本地预览审计（
// 内部设计记录（未随公开导出提供））只发现 3 个缺陷，
// 与用户反馈「很多涉及点击和动效的组件都还有问题」不符。最可疑的正是**注入态**：
// 插件的 convertStylesToInline / sanitizeSVG / 图片 URL 替换 / ProseMirror 容器
// 都可能改变点击与动画行为，而注入后只有 tap 圆点契约与 spacer 被断言过，
// 其余 24 类没有注入态交互验证。
//
// 方法：
//   ① 注入态：真实 Chrome + 加载 plugin/ + HTTPS 假服务器 + host-resolver 映射
//      mp.weixin.qq.com + spool 注入 → 假编辑器（复用 verify17 的整条链路）。
//   ② 对照态：同一份 skill 产物渲染成的**预览页**（不注入编辑器，直接打开）。
//   ③ 两侧跑同一套探针：真实鼠标点击（page.mouse.click）+ CDP 触摸事件驱动
//      滚动容器；判据一律读 computed 样式 / getBoundingClientRect / SMIL 属性 /
//      svg.getCurrentTime()，不看结构字符串。
//   ④ 每个实例截图留证（文档坐标 clip + captureBeyondViewport）。
//
// 判定：以 references/component-catalog.md 与 docs/COMPONENT_SPEC.md 的预期行为为准，
// 记 PASS / FAIL / UNCERTAIN；两侧结论差异单独标注「注入链路 vs 组件本身」。
//
// 边界（必须写进报告）：假编辑器的 JSAPI 桩是**追加 innerHTML**，不经过微信服务端
// sanitize；本 suite 因此验的是「插件自身 sanitize + 浏览器渲染」，**不能**替代
// 真机服务端过滤。假编辑器也没有真实微信的 .rich_media_content 容器样式。
'use strict';

const puppeteer = require('puppeteer');
const path = require('path');
const https = require('https');
const fs = require('fs');
const os = require('os');
const H = require('./lib/fresh-editor.js');

const EXT = path.join(__dirname, '..', '..', 'plugin');
const SKILL = path.join(__dirname, '..', '..', 'skill', 'mp-wechat-layout');
const HOST = 'mp.weixin.qq.com';
const CERT_DIR = path.join(__dirname, 'certs');
const NL = String.fromCharCode(10);

const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT = path.join(os.tmpdir(), 'mpmm-injected-audit-' + STAMP);
fs.mkdirSync(OUT, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 冒烟/调试开关（不改变判定逻辑，只缩小范围）：
//   MP_AUDIT_BLOCKS=8,11   只跑这些块
//   MP_AUDIT_MODES=plain   只跑对照态
const ONLY = process.env.MP_AUDIT_BLOCKS
  ? process.env.MP_AUDIT_BLOCKS.split(',').map(function (x) { return +x; })
  : null;
const MODES = (process.env.MP_AUDIT_MODES || 'injected,plain').split(',');
function wantMode(m) { return MODES.indexOf(m) >= 0; }
function wantBlock(n) { return !ONLY || ONLY.indexOf(n) >= 0; }

// ── 33 个实例的预期行为表 ───────────────────────────────────────
// 来源：references/component-catalog.md、docs/COMPONENT_SPEC.md、组件头注释。
const PLANS = {
  1: { type: 'drag-carousel', label: '横向滑动（snap）', expect: '触摸拖拽可横向滚动，松手吸附到整帧（帧宽 = 容器宽）' },
  2: { type: 'drag-carousel', label: '吸附防连滑 + 拼缝修复', expect: '触摸拖拽可滚动，snap-stop 一次只过一帧' },
  3: { type: 'reveal', label: '点击展开', expect: '点击封面后 svg 变高（容器变高，不是淡出）' },
  4: { type: 'card-flip', label: '翻牌问答', expect: '点某张牌的正面 → 该牌正面 opacity 1→0，其它牌不变' },
  5: { type: 'swipe-gallery', label: '自动播放', expect: '帧位移随时间推进，指示点与帧同步' },
  6: { type: 'auto-carousel', label: '无缝循环 + 逐帧外链', expect: '帧位移循环推进，values 首尾相同（无缝），圆点同步' },
  7: { type: 'auto-carousel', label: '胶片走带（18 帧）', expect: '18 帧按 perFrame 离散推进，播完归零重播' },
  8: { type: 'tap-slider', label: '指示器切帧', expect: '点第 i 个热区 → 第 i 帧点亮；圆点住在帧层内，最上层可见帧的圆点 cx = 该帧圆点' },
  9: { type: 'layer-reveal', label: '逐层揭开', expect: '点当前层热区 → 该层 opacity→0，露出下一层' },
  10: { type: 'wipe-reveal', label: '逐条擦除', expect: '点某条色带 → 该 rect 高度归 0' },
  11: { type: 'tap-switch', label: '点击切换', expect: '同 tap-slider：点哪切哪，圆点随帧' },
  12: { type: 'frame-anim', label: '序列帧动画', expect: '帧带按离散 values 轮流切换（4 帧循环）' },
  13: { type: 'popup-card', label: '弹出海报', expect: '点触发热区 → 海报层 opacity→1；点返回热区 → 收回' },
  14: { type: 'reveal', label: '回弹展开', expect: '点击后容器变高（到位后过冲再落回终点）' },
  15: { type: 'nested-reveal', label: '展开套展开', expect: '外层先展开（内层仍折叠）；再点内层 → 内层展开、外层高度冻住' },
  16: { type: 'parallax-scroll', label: '自动视差', expect: '各层同时平移且位移量不同（速率不同）' },
  17: { type: 'motion-in', label: '入场动效', expect: '循环重播：跨 cycle 能观测到退场/重入场' },
  18: { type: 'danmaku', label: '图片弹幕', expect: '各条弹幕持续左移且速率不同' },
  19: { type: 'svg-card', label: '纯 SVG 图解卡', expect: '逐条点亮：opacity 在 1 / dim 间循环，无需点击' },
  20: { type: 'svg-card', label: '带底图图解卡', expect: '同上（底图 + 蒙层 + 白字）' },
  21: { type: 'image-card', label: '通栏图卡（fo 载体）', expect: '按 ratio 定高，图落地（静态组件，验渲染不验交互）' },
  22: { type: 'image-card', label: 'SVG 载体图卡', expect: '同上，走根 svg background-image 载体' },
  23: { type: 'snap-gallery', label: '共享画布轮播', expect: '3 个 SVG：画布钉住 + 2 个透明滑帧可横滑并吸附' },
  24: { type: 'ghost-links', label: '隐形外链阵列', expect: '3 个透明热区中心命中对应 <a href>（fo 内 href 按设计存活）' },
  25: { type: 'zone-flip', label: '图上热区切态', expect: '点 zone1 → 状态1；点 zone2 → 状态2（前进切换）' },
  26: { type: 'clip-reveal', label: '超慢裁剪展开', expect: '点击后扩张器 width 从 100% 涨到 expandPct%，块变高' },
  27: { type: 'auto-motion', label: '自动编排动效', expect: '点击切到 B 层（放大 1.2），2.4s 后自动回 A 层' },
  28: { type: 'drag-carousel', label: '纵向滑动', expect: '触摸拖拽可纵向滚动，松手吸附到整帧（帧高 400）' },
  29: { type: 'drag-carousel', label: '一屏多帧 + 预感应', expect: '3 帧各 46%，第二帧露边，可横滑' },
  30: { type: 'layout-box', label: '等分格子横滑', expect: '4 格各 48.5%、8 条 caption、可横滑并吸附' },
  31: { type: 'door-reveal', label: '双开门揭晓', expect: '点左半 → 左门 m41≤-600；点右半 → 右门 m41≥+600；底图仍在位' },
  32: { type: 'spacer-collapse', label: '占位塌陷', expect: '0.3s 后 10ms 内 height 打到 0 并冻结；块高 ≤1px，display:block' },
  33: { type: 'dismiss-overlay', label: '全屏浮层退场', expect: '点击后 width 撑大 + opacity→0 + <g> 左移，热区同步灭区' },
};

// ── 页内探针 ───────────────────────────────────────────────────
// 自包含（不引用 Node 侧作用域）：puppeteer 把函数源码序列化后丢进页面执行，
// 闭包里的外部函数带不过去。
//
// phase:
//   'scan'   —— scrollIntoView + 返回 rect / 点击目标 / before 状态
//   'locate' —— 只重新定位（scrollIntoView / scrollTo(0,0)）+ 返回 rect / 点击目标
//   'step'   —— 返回当前完整状态（每次点击后调一次）
function pv(n, phase) {
  var QA = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var block = document.querySelector('section[data-block="' + n + '"]');
  var out = { n: n, phase: phase, found: !!block };
  if (!block) return out;
  var root = document.querySelector('.rich_media_content .ProseMirror')
    || document.querySelector('.ProseMirror')
    || document.getElementById('pv-zoom-inner')
    || document.body;

  var doScroll = function () {
    if (n === 33) { try { window.scrollTo(0, 0); } catch (e) {} return; }
    try { block.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) {}
  };
  if (phase === 'scan' || phase === 'locate') doScroll();
  var br = block.getBoundingClientRect();
  out.rect = { x: br.left + window.scrollX, y: br.top + window.scrollY, w: br.width, h: br.height };
  out.ctx = {
    containerW: +(root.getBoundingClientRect().width).toFixed(1),
    viewport: { w: window.innerWidth, h: window.innerHeight },
    scrollY: Math.round(window.scrollY),
    shell: !!document.getElementById('pv-zoom-inner'),
  };
  var t0 = Date.now();
  var op = function (el) { return el ? +getComputedStyle(el).opacity : null; };
  var tx = function (el) {
    if (!el) return null;
    var t = getComputedStyle(el).transform;
    if (!t || t === 'none') return 0;
    try { return +new DOMMatrix(t).m41.toFixed(2); } catch (e) { return null; }
  };
  var center = function (el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  // 找块内第一个可滚动容器（scrollWidth > clientWidth）
  var findScroller = function (vertical) {
    var cands = [block].concat(QA('*', block));
    for (var i = 0; i < cands.length; i++) {
      var cs = getComputedStyle(cands[i]);
      var ox = cs.overflowX, oy = cs.overflowY;
      var scrollable = vertical ? (oy === 'scroll' || oy === 'auto') : (ox === 'scroll' || ox === 'auto');
      if (!scrollable) continue;
      if (vertical) { if (cands[i].scrollHeight > cands[i].clientHeight + 1) return cands[i]; }
      else { if (cands[i].scrollWidth > cands[i].clientWidth + 1) return cands[i]; }
    }
    return null;
  };
  var kids = function (el, sel) { return QA(':scope > ' + sel, el); };

  var state = {};
  var targets = [];

  // ── 滚动类（原生 overflow 容器，必须用触摸事件驱动）──
  if (n === 1 || n === 2 || n === 23 || n === 28 || n === 29 || n === 30) {
    var vertical = (n === 28);
    var sc = findScroller(vertical);
    if (sc) {
      var r = sc.getBoundingClientRect();
      var frames = kids(sc, 'section');
      var dragFrom = vertical
        ? { x: r.left + r.width * 0.5, y: r.top + r.height * 0.78 }
        : { x: r.left + r.width * 0.78, y: r.top + r.height * 0.5 };
      var dragTo = vertical
        ? { x: dragFrom.x, y: r.top + r.height * 0.18 }
        : { x: r.left + r.width * 0.18, y: dragFrom.y };
      targets.push({ desc: 'touch-drag', from: dragFrom, to: dragTo, steps: 14 });
      state.scroller = {
        tag: sc.tagName.toLowerCase(),
        snapType: getComputedStyle(sc).scrollSnapType,
        overflowX: getComputedStyle(sc).overflowX,
        overflowY: getComputedStyle(sc).overflowY,
        frames: frames.length,
        clientW: sc.clientWidth, scrollW: sc.scrollWidth,
        clientH: sc.clientHeight, scrollH: sc.scrollHeight,
        scrollLeft: Math.round(sc.scrollLeft), scrollTop: Math.round(sc.scrollTop),
        frameW: frames[0] ? +(frames[0].getBoundingClientRect().width).toFixed(1) : null,
        framePct: frames[0] && sc.clientWidth ? +(frames[0].getBoundingClientRect().width / sc.clientWidth * 100).toFixed(2) : null,
        pCount: sc.querySelectorAll('p').length,
        secondLeftInside: (function () {
          if (frames.length < 2) return null;
          var f1 = frames[1].getBoundingClientRect(), c = sc.getBoundingClientRect();
          return f1.left < c.right + 0.5 && f1.left >= c.left - 0.5;
        })(),
      };
      if (n === 23) {
        var svgs23 = QA('svg', block);
        state.snapGallery = {
          svgCount: svgs23.length,
          fluidFrames: svgs23.filter(function (s) { return !s.hasAttribute('width'); }).length,
          canvasViewBox: (svgs23[0] && svgs23[0].getAttribute('viewBox')) || null,
        };
      }
    }
  }

  // ── reveal / nested-reveal：svg 自身的 height 动画 ──
  if (n === 3 || n === 14) {
    var svg = QA('svg', block)[0];
    if (svg) {
      var cover = QA('foreignObject span[leaf]', svg).filter(function (s) { return s.textContent.trim().length > 0; })[0]
        || QA('span[leaf]', svg)[0];
      if (cover) targets.push({ desc: 'click-cover', at: center(cover), tag: 'span' });
      state.svg = {
        h: +(svg.getBoundingClientRect().height).toFixed(1),
        computedH: getComputedStyle(svg).height,
        time: +svg.getCurrentTime().toFixed(3),
        anims: QA('animate', svg).map(function (a) {
          return { attributeName: a.getAttribute('attributeName'), begin: a.getAttribute('begin'), values: a.getAttribute('values'), dur: a.getAttribute('dur') };
        }),
      };
    }
  }
  if (n === 15) {
    // nested-reveal 的产物就是**一个 reveal**（见组件实现：return reveal({...})），
    // 内层那个 reveal 的 svg 整块塞进外层的 foreignObject 里。
    // 所以外层 = 「自己里面还包着一个 svg」的那个 svg，且自带一条
    // animate[attributeName="height"]；内层 = 它包着的第一个 svg。
    // （早先按「外层有两条 height 动画」找，实际只有一条，于是永远找不到。）
    var outer = QA('svg', block).filter(function (s) {
      return s.querySelector('svg')
        && QA('animate', s).filter(function (a) { return a.getAttribute('attributeName') === 'height' && a.parentElement === s; }).length >= 1;
    })[0];
    if (outer) {
      var inner = QA('svg', outer)[0];
      var oc = QA('foreignObject span[leaf]', outer).filter(function (s) { return s.textContent.trim().length > 0; })[0];
      if (oc) targets.push({ desc: 'click-outer-cover', at: center(oc), tag: 'span' });
      if (inner) {
        var ic = QA('foreignObject span[leaf]', inner).filter(function (s) { return s.textContent.trim().length > 0; })[0];
        if (ic) targets.push({ desc: 'click-inner-cover', at: center(ic), tag: 'span' });
      }
      state.nested = {
        outerH: +(outer.getBoundingClientRect().height).toFixed(1),
        innerH: inner ? +(inner.getBoundingClientRect().height).toFixed(1) : null,
        time: +outer.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── card-flip：每张牌一个 <g>，层内 rect + opacity 动画 ──
  if (n === 4) {
    var flipSvg = QA('svg', block)[0];
    if (flipSvg) {
      var gs = QA(':scope > g', flipSvg).filter(function (g) { return g.querySelector(':scope > animate[attributeName="opacity"]'); });
      if (gs[0]) {
        var rect0 = gs[0].querySelector(':scope > rect');
        if (rect0) targets.push({ desc: 'click-card-1-front', at: center(rect0), tag: 'rect' });
      }
      state.cardFlip = {
        cards: gs.length,
        opacity: gs.map(op),
        time: +flipSvg.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── 轮播家族（swipe / auto-carousel）：外层 <g> 的 animateTransform ──
  if (n === 5 || n === 6 || n === 7) {
    var carSvg = QA('svg', block)[0];
    if (carSvg) {
      var strip = QA(':scope > g', carSvg).filter(function (g) {
        return g.querySelector(':scope > animateTransform[type="translate"]');
      })[0];
      if (strip) {
        var at = strip.querySelector(':scope > animateTransform[type="translate"]');
        var vals = (at.getAttribute('values') || '').split(';').map(function (v) { return v.trim(); });
        state.carousel = {
          tx: tx(strip),
          values: vals,
          firstEqLast: vals.length > 1 && vals[0] === vals[vals.length - 1],
          keyTimes: (at.getAttribute('keyTimes') || '').split(';').length,
          repeatCount: at.getAttribute('repeatCount'),
          calcMode: at.getAttribute('calcMode'),
          frames: QA('foreignObject', strip).length,
          dots: QA('circle', carSvg).map(function (c) { return { cx: c.cx.baseVal.value, opacity: op(c) }; }),
          time: +carSvg.getCurrentTime().toFixed(3),
        };
      }
    }
  }

  // ── tap-slider / tap-switch：帧层叠放 ──
  if (n === 8 || n === 11) {
    var tapSvg = QA('svg', block)[0];
    if (tapSvg) {
      var layers = QA(':scope > g', tapSvg).filter(function (g) {
        return g.querySelector(':scope > animate[attributeName="opacity"]');
      });
      var dots = layers.map(function (g) { return g.querySelector(':scope > circle'); });
      var rects = layers.map(function (g) { return g.querySelector(':scope > rect'); });
      var topIdx = function (arr) { var t = -1; arr.forEach(function (o, k) { if (o > 0.9) t = k; }); return t; };
      var ops = layers.map(op);
      state.tap = {
        layers: layers.length,
        opacity: ops,
        top: topIdx(ops),
        zones: rects.map(function (r2) { return r2 ? { x: r2.getAttribute('x'), w: r2.getAttribute('width'), opacity: r2.getAttribute('opacity') } : null; }),
        dots: dots.map(function (c) { return c ? { cx: c.cx.baseVal.value, cy: c.cy.baseVal.value, opacity: op(c), pe: getComputedStyle(c).pointerEvents } : null; }),
        topDotCx: (function () { var t = topIdx(ops); return dots[t] ? dots[t].cx.baseVal.value : null; })(),
        values: layers.map(function (g) { var a = g.querySelector(':scope > animate[attributeName="opacity"]'); return a ? a.getAttribute('values') : null; }),
        hasFo: !!tapSvg.querySelector('foreignObject'),
        time: +tapSvg.getCurrentTime().toFixed(3),
      };
      // 逐状态点过去：先点第 2 个热区，再点第 3 个
      for (var li = 1; li < rects.length; li++) {
        if (rects[li]) targets.push({ desc: 'click-zone-' + (li + 1), at: center(rects[li]), tag: 'rect' });
      }
    }
  }

  // ── layer-reveal：每层一个 <g>，热区 rect 带 height 灭区动画 ──
  if (n === 9) {
    var lrSvg = QA('svg', block).filter(function (s) {
      return s.querySelector('rect > animate[attributeName="height"]') && s.querySelector('g > animate[attributeName="opacity"]');
    })[0];
    if (lrSvg) {
      var lgs = QA(':scope > g', lrSvg);
      var topG = lgs[lgs.length - 1];
      var hot = topG ? kids(topG, 'rect')[0] : null;
      if (hot) targets.push({ desc: 'click-top-layer', at: center(hot), tag: 'rect' });
      state.layerReveal = {
        layers: lgs.length,
        opacity: lgs.map(op),
        time: +lrSvg.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── wipe-reveal：多条 rect > animate[height] ──
  if (n === 10) {
    var wrSvg = QA('svg', block)[0];
    if (wrSvg) {
      var bands = QA('rect', wrSvg).filter(function (r2) { return r2.querySelector(':scope > animate[attributeName="height"]'); });
      if (bands[0]) targets.push({ desc: 'click-band-1', at: center(bands[0]), tag: 'rect' });
      state.wipe = {
        bands: bands.length,
        heights: bands.map(function (b) { return +(b.getBoundingClientRect().height).toFixed(1); }),
        time: +wrSvg.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── frame-anim：帧带 + 一条 discrete animateTransform ──
  if (n === 12) {
    var faSvg = QA('svg', block)[0];
    if (faSvg) {
      var faStrip = QA(':scope > g', faSvg).filter(function (g) {
        return g.querySelector(':scope > animateTransform[type="translate"][calcMode="discrete"]');
      })[0];
      if (faStrip) {
        var fa = faStrip.querySelector(':scope > animateTransform[type="translate"][calcMode="discrete"]');
        state.frameAnim = {
          tx: tx(faStrip),
          values: (fa.getAttribute('values') || '').split(';').map(function (v) { return v.trim(); }),
          dur: fa.getAttribute('dur'),
          repeatCount: fa.getAttribute('repeatCount'),
          frames: kids(faStrip, 'g').length,
          time: +faSvg.getCurrentTime().toFixed(3),
        };
      }
    }
  }

  // ── popup-card：嵌套两层 g ──
  if (n === 13) {
    var pcSvg = QA('svg', block).filter(function (s) {
      var g = QA('g', s);
      return g.length === 2 && g[1].parentElement === g[0] && s.querySelectorAll('animate[attributeName="opacity"]').length === 2;
    })[0];
    if (pcSvg) {
      var pg = QA('g', pcSvg);
      var trig = kids(pg[0], 'rect')[0];
      if (trig) targets.push({ desc: 'click-trigger', at: center(trig), tag: 'rect' });
      var back = kids(pg[1], 'rect').pop();
      if (back) targets.push({ desc: 'click-back', at: center(back), tag: 'rect' });
      state.popup = {
        P: op(pg[0]), Q: op(pg[1]),
        time: +pcSvg.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── parallax-scroll / danmaku / motion-in / svg-card：自动动画 ──
  if (n === 16 || n === 18) {
    var plSvg = QA('svg', block)[0];
    if (plSvg) {
      var plgs = QA('g', plSvg).filter(function (g) { return g.querySelector('foreignObject'); });
      state.parallax = {
        layers: plgs.length,
        lefts: plgs.map(function (g) { var f = g.querySelector('foreignObject'); return f ? +(f.getBoundingClientRect().left).toFixed(1) : null; }),
        anims: QA('animateTransform', plSvg).map(function (a) {
          return { type: a.getAttribute('type'), values: a.getAttribute('values'), repeatCount: a.getAttribute('repeatCount') };
        }),
        time: +plSvg.getCurrentTime().toFixed(3),
      };
    }
  }
  if (n === 17) {
    var miSvg = QA('svg', block).filter(function (s) {
      var g = QA(':scope > g', s);
      return g.length >= 2 && g.every(function (x) { return x.getAttribute('opacity') === '0'; });
    })[0];
    if (miSvg) {
      var migs = QA(':scope > g', miSvg);
      state.motionIn = {
        items: migs.length,
        opacity: migs.map(op),
        transform: migs.map(function (g) { return getComputedStyle(g).transform; }),
        loops: QA('animate', miSvg).every(function (a) { return a.getAttribute('repeatCount') === 'indefinite'; }),
        time: +miSvg.getCurrentTime().toFixed(3),
      };
    }
  }
  if (n === 19 || n === 20) {
    var sc2 = QA('svg', block)[0];
    if (sc2) {
      var items = QA(':scope > g', sc2).filter(function (g) { return g.querySelector(':scope > animate[attributeName="opacity"]'); });
      state.svgCard = {
        items: items.length,
        opacity: items.map(op),
        values: items.map(function (g) { var a = g.querySelector(':scope > animate[attributeName="opacity"]'); return a ? a.getAttribute('values') : null; }),
        textCount: sc2.querySelectorAll('text').length,
        foCount: sc2.querySelectorAll('foreignObject').length,
        time: +sc2.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── image-card（静态，验渲染）──
  if (n === 21 || n === 22) {
    var icSvg = QA('svg', block)[0];
    var icSec = QA('foreignObject section', block)[0];
    state.imageCard = {
      svgCount: QA('svg', block).length,
      svgRect: icSvg ? { w: +(icSvg.getBoundingClientRect().width).toFixed(1), h: +(icSvg.getBoundingClientRect().height).toFixed(1) } : null,
      foRect: icSec ? { w: +(icSec.getBoundingClientRect().width).toFixed(1), h: +(icSec.getBoundingClientRect().height).toFixed(1) } : null,
      blockH: +(br.height).toFixed(1),
      bg: (block.innerHTML.match(/background-image:url\([^)]*\)/) || [null])[0],
      bgIsMmbiz: /background-image:url\([^)]*mmbiz/.test(block.innerHTML),
    };
  }

  // ── ghost-links：fo 内 <a href> ──
  if (n === 24) {
    var anchors = QA('foreignObject a[href]', block);
    state.ghost = {
      anchors: anchors.length,
      hrefs: anchors.map(function (a) { return a.getAttribute('href'); }),
      outsideFo: QA('a[href]', block).filter(function (a) { return !a.closest('foreignObject'); }).length,
      hits: [],
    };
    anchors.forEach(function (a) { targets.push({ desc: 'probe-anchor', at: center(a), tag: 'a' }); });
  }

  // ── zone-flip：状态层叠 + 透明热区 ──
  if (n === 25) {
    var zfSvg = QA('svg', block)[0];
    if (zfSvg) {
      var rootG = QA(':scope > g', zfSvg)[0];
      // 状态层是**嵌套链**（zone-flip 从最内往外拼：第 n-1 态在最里、第 0 态在最外，
      // 每层 <g> 里只包一个下层 <g>），不是兄弟节点。按链一路走下去数层数，
      // 顺序 = 绘制顺序 = 状态序号（外层=态0=最底）。
      var zstates = [];
      var zcur = rootG;
      while (zcur) {
        var zgs = kids(zcur, 'g');
        var znxt = null;
        for (var zi = 0; zi < zgs.length; zi++) {
          if (zgs[zi].querySelector(':scope > animate[attributeName="opacity"]')) { znxt = zgs[zi]; break; }
        }
        if (!znxt) break;
        zstates.push(znxt);
        zcur = znxt;
      }
      // 每个热区归哪一态：从 rect 往上走到第一个「状态层 <g>」。
      // 必须这么算——zone-flip 的状态层是**嵌套**的，热区写在所属层里，
      // 文档序里外层 <g> 先开标签、它自己的热区反而排在嵌套层**之后**，
      // 所以「文档里第几个 rect」和「它对应第几态」是**反的**。
      var zhot = QA('rect[opacity="0"]', zfSvg).map(function (r2) {
        var owner = null, p = r2.parentElement;
        while (p && p !== zfSvg) {
          var k = zstates.indexOf(p);
          if (k >= 0) { owner = k; break; }
          p = p.parentElement;
        }
        return { el: r2, owner: owner };
      }).filter(function (z) { return z.owner !== null; });
      // 点击顺序按 owner **升序**（由浅入深）。
      // 为什么不能按文档序：状态层嵌套 + begin="click" 只认**祖先链**，
      // 点亮深层时会把沿途所有外层一起点亮（它们都是祖先），
      // 而 restart="never" + 没有任何「关」动画 → 亮过的层再也灭不掉。
      // 于是只有由浅入深点，每一步点完「最深的点亮层」才正好是刚点的那一态；
      // 反过来先点深层，之后再点浅层看到的还是深层（组件已知的平台限制，
      // 见 2026-11-14-component-interaction-audit.md「zone-flip 只能前进」）。
      zhot.sort(function (a, b) { return a.owner - b.owner; });
      state.zoneFlip = {
        states: zstates.length,
        stateOpacity: zstates.map(op),
        zones: zhot.map(function (z) {
          return { owner: z.owner, x: z.el.getAttribute('x'), y: z.el.getAttribute('y'), w: z.el.getAttribute('width'), h: z.el.getAttribute('height') };
        }),
        time: +zfSvg.getCurrentTime().toFixed(3),
      };
      zhot.forEach(function (z, i) { targets.push({ desc: 'click-zone-' + (i + 1), owner: z.owner, at: center(z.el), tag: 'rect' }); });
    }
  }

  // ── clip-reveal：扩张器 svg 的 width 动画 ──
  if (n === 26) {
    var crSvgs = QA('svg', block);
    var expander = crSvgs.filter(function (s) { return s.querySelector(':scope > animate[attributeName="width"]'); })[0];
    if (expander) {
      var hotRect = expander.querySelector('rect');
      if (hotRect) targets.push({ desc: 'click-cover', at: center(hotRect), tag: 'rect' });
      state.clip = {
        expanderW: +(expander.getBoundingClientRect().width).toFixed(1),
        expanderComputedW: getComputedStyle(expander).width,
        blockH: +(br.height).toFixed(1),
        animValues: (function () { var a = expander.querySelector(':scope > animate[attributeName="width"]'); return a ? a.getAttribute('values') : null; })(),
        svgCount: crSvgs.length,
        time: +expander.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── auto-motion：底层 B 静态常显 + 顶层 A 点击淡出、停 hold、自动淡回 ──
  if (n === 27) {
    var amSvg = QA('svg', block)[0];
    if (amSvg) {
      var amAll = QA(':scope > g', amSvg);
      var amAnim = amAll.filter(function (g) { return g.querySelector(':scope > animate[attributeName="opacity"]'); })[0];
      var amHot = amAnim ? (amAnim.querySelector('rect[opacity="0"]') || amAnim.querySelector('rect')) : null;
      if (amHot) targets.push({ desc: 'click-switch', at: center(amHot), tag: 'rect' });
      var scaleEl = (function () {
        var s = amSvg.querySelector('animateTransform[type="scale"]');
        return s ? s.parentElement : null;
      })();
      var matA = function (el) {
        if (!el) return null;
        var t = getComputedStyle(el).transform;
        if (!t || t === 'none') return 1;
        try { return +new DOMMatrix(t).a.toFixed(3); } catch (e) { return null; }
      };
      state.autoMotion = {
        layers: amAll.length,
        opacity: amAll.map(op),
        animatedIdx: amAll.indexOf(amAnim),
        scale: matA(scaleEl),
        hotFill: amHot ? amHot.getAttribute('fill') : null,
        hotOpacity: amHot ? amHot.getAttribute('opacity') : null,
        hotPe: amHot ? getComputedStyle(amHot).pointerEvents : null,
        time: +amSvg.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── door-reveal：两扇门 ──
  if (n === 31) {
    var drSvg = QA('svg', block).filter(function (s) {
      var cs = kids(s, '*');
      if (cs.length !== 3) return false;
      if (cs[0].tagName.toLowerCase() !== 'foreignobject') return false;
      return cs.slice(1).every(function (g) {
        return g.tagName.toLowerCase() === 'g' && g.querySelector(':scope > rect[opacity="0"]')
          && g.querySelector(':scope > animateTransform[type="translate"]');
      });
    })[0];
    if (drSvg) {
      var panels = kids(drSvg, 'g');
      var dr = drSvg.getBoundingClientRect();
      targets.push({ desc: 'click-left-half', at: { x: dr.left + dr.width * 0.25, y: dr.top + dr.height * 0.5 }, tag: 'svg' });
      targets.push({ desc: 'click-right-half', at: { x: dr.left + dr.width * 0.75, y: dr.top + dr.height * 0.5 }, tag: 'svg' });
      state.door = {
        panels: panels.length,
        left: tx(panels[0]), right: tx(panels[1]),
        baseFo: !!drSvg.querySelector(':scope > foreignObject'),
        time: +drSvg.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── spacer-collapse：塌陷后必须收干净 ──
  if (n === 32) {
    var spSvg = QA('svg', block).filter(function (s) {
      return /^0 0 677 100000$/.test((s.getAttribute('viewBox') || '').trim());
    })[0];
    if (spSvg) {
      state.spacer = {
        blockH: +(br.height).toFixed(2),
        svgH: +(spSvg.getBoundingClientRect().height).toFixed(2),
        computedH: getComputedStyle(spSvg).height,
        display: getComputedStyle(spSvg).display,
        time: +spSvg.getCurrentTime().toFixed(3),
      };
    }
  }

  // ── dismiss-overlay：负 margin 拉到文顶的浮层 ──
  if (n === 33) {
    var doSvg = QA('svg', block).filter(function (s) { return s.querySelector(':scope > animate[attributeName="width"]'); })[0];
    if (doSvg) {
      // 浮层盖住第一屏：滚到文顶，点在视口中心（命中的就是浮层）
      if (phase === 'scan') { try { window.scrollTo(0, 0); } catch (e) {} }
      var dg = doSvg.querySelector(':scope > g');
      var dr2 = doSvg.getBoundingClientRect();
      var vx = Math.min(Math.max(window.innerWidth / 2, dr2.left + 20), dr2.right - 20);
      var vy = Math.min(Math.max(window.innerHeight / 2, dr2.top + 20), dr2.bottom - 20);
      targets.push({ desc: 'click-overlay', at: { x: vx, y: vy }, tag: 'svg' });
      // 「退场后文章才可读」的取证点 = **点击点本身**：退场前它归 block 33
      // （开屏卡盖住第一屏，设计如此）；退场后必须不再归 block 33、也不在**这张
      // 浮层自己的 svg** 里（根 svg opacity→0 + pointer-events:none + 热区出画）。
      var ovEl = document.elementFromPoint(Math.round(vx), Math.round(vy));
      var ovOwner = ovEl && ovEl.closest('section[data-block]');
      // ★ 必须是 `doSvg.contains(ovEl)`，不能写 `ovEl.closest('svg')` ★
      // 2026-11-14 实测：文章里 20 来个块自己就是 SVG 组件（card-flip 的 tspan、
      // drag-carousel 的 foreignObject img…），`closest('svg')` 对**任何** svg 都
      // 成立 —— 于是「退场后点到了 block 4 的文字」被判成「仍在浮层 svg 里」，
      // 断言恒真 FAIL。判据要的是「还在**这张**浮层里」，用 contains 比身份。
      var inOverlaySvg = !!(ovEl && doSvg && (ovEl === doSvg || doSvg.contains(ovEl)));
      state.dismiss = {
        svgW: +(doSvg.getBoundingClientRect().width).toFixed(1),
        computedW: getComputedStyle(doSvg).width,
        svgTop: Math.round(dr2.top),
        svgH: +(dr2.height).toFixed(1),
        // ★ F1 修复（2026-11-14）★ 渐隐的靶子是**根 <svg>**，不再是 <g>：
        // 根 svg 的 opacity 作用于整棵子树（fo 底图图层 + 热区），退场后整块
        // 才真正不可见。<g> 现在只装「可见底图 + 灭区热区 + 左移动画」。
        svgOpacity: +getComputedStyle(doSvg).opacity,
        gOpacity: dg ? op(dg) : null,
        tx: dg ? tx(dg) : null,
        foLayers: QA('foreignObject', doSvg).length,
        foBg: (function () { var s2 = doSvg.querySelector('foreignObject section'); return s2 ? getComputedStyle(s2).backgroundImage.slice(0, 24) : null; })(),
        rootBg: getComputedStyle(doSvg).backgroundImage.slice(0, 24),
        pointOwner: ovOwner ? +ovOwner.getAttribute('data-block') : null,
        pointInOverlaySvg: inOverlaySvg,
        pointTag: ovEl ? ovEl.tagName.toLowerCase() : null,
        rectX: (function () { var r3 = doSvg.querySelector('rect'); return r3 ? r3.getAttribute('x') : null; })(),
        time: +doSvg.getCurrentTime().toFixed(3),
      };
    }
  }

  out.targets = targets;
  // ── 落定判据用的两个字段（不进判定，只喂 Node 侧的轮询）──
  // __clock：块内第一个 svg 的 SMIL 文档时钟。慢时钟环境下墙上时间会骗人
  // （读数在动画 17% 处连稳两三次就退出轮询），SMIL 时钟不会。
  // __horizon：该块自己声明的动画地平线 = max(begin 偏置 + 有效 dur)。
  //   有效 dur 要处理「keyTimes 退化小段」编时手（clip-reveal / dismiss-overlay 的
  //   超慢 width：values 3 段 + keyTimes 0;0.0001;1 + dur=30000s，真正的过渡只占
  //   第一段 → 有效时长 = dur × keyTimes[1] = 3.0s，不是 30000s）。
  var clockSvg = QA('svg', block)[0];
  state.__clock = clockSvg ? +clockSvg.getCurrentTime().toFixed(3) : null;
  state.__horizon = (function () {
    var h = 0;
    QA('animate, animateTransform', block).forEach(function (a) {
      if (a.closest && a.closest('foreignObject')) return;
      var b = (a.getAttribute('begin') || '0s').trim();
      var m = /^click(?:\+([\d.]+)s)?$/.exec(b);
      var off = m ? (m[1] ? +m[1] : 0) : (parseFloat(b) || 0);
      var dur = parseFloat(a.getAttribute('dur')) || 0;
      var kt = (a.getAttribute('keyTimes') || '').split(';');
      var eff = dur;
      if (kt.length >= 2 && isFinite(+kt[1]) && +kt[1] > 0 && +kt[1] < 1) eff = dur * (+kt[1]);
      h = Math.max(h, off + eff);
    });
    return Math.min(h, 8);
  })();
  out.state = state;
  out.elapsed = Date.now() - t0;
  return out;
}

// 采样探针：在页内密集采样一段时间，用于自动动画类组件。
// kind: 'carousel' | 'frameAnim' | 'parallax' | 'danmaku' | 'motionIn' | 'svgCard' | 'spacer'
function sample(n, kind, ms, interval) {
  var QA = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var block = document.querySelector('section[data-block="' + n + '"]');
  if (!block) return { found: false };
  var tx = function (el) {
    if (!el) return null;
    var t = getComputedStyle(el).transform;
    if (!t || t === 'none') return 0;
    try { return +new DOMMatrix(t).m41.toFixed(2); } catch (e) { return null; }
  };
  var read = function () {
    var svg = QA('svg', block)[0];
    if (!svg) return null;
    var o = { t: +svg.getCurrentTime().toFixed(3) };
    if (kind === 'carousel' || kind === 'frameAnim') {
      var strip = QA(':scope > g', svg).filter(function (g) {
        return g.querySelector(':scope > animateTransform[type="translate"]');
      })[0];
      o.tx = tx(strip);
      o.dots = QA('circle', svg).map(function (c) { return +getComputedStyle(c).opacity; });
    } else if (kind === 'parallax' || kind === 'danmaku') {
      var gs = QA('g', svg).filter(function (g) { return g.querySelector('foreignObject'); });
      o.lefts = gs.map(function (g) { var f = g.querySelector('foreignObject'); return f ? +(f.getBoundingClientRect().left).toFixed(1) : null; });
    } else if (kind === 'motionIn') {
      var migs = QA(':scope > g', svg).filter(function (g) { return g.getAttribute('opacity') === '0'; });
      o.opacity = migs.map(function (g) { return +getComputedStyle(g).opacity; });
      o.transform = migs.map(function (g) { return getComputedStyle(g).transform; });
    } else if (kind === 'svgCard') {
      var items = QA(':scope > g', svg).filter(function (g) { return g.querySelector(':scope > animate[attributeName="opacity"]'); });
      o.opacity = items.map(function (g) { return +getComputedStyle(g).opacity; });
    }
    return o;
  };
  var samples = [];
  var t0 = Date.now();
  return (async function () {
    while (Date.now() - t0 < ms) {
      samples.push(read());
      await new Promise(function (r) { setTimeout(r, interval); });
    }
    return { found: true, samples: samples };
  })();
}

// ── 注入链路（复用 verify17 的服务器 / 扩展 / spool 注入 / 找新页）──
// 一张 750x500 的 SVG 占位图。
//
// 为什么用 SVG 而不是 PNG：`<img style="width:100%">`（drag-carousel 的帧）
// 与 `background-size:cover` 都靠**内在宽高比**定高；PNG 得按每种比例各生成
// 一张，SVG 直接在 width/height 属性里声明即可，一个文件覆盖全部比例。
//
// 为什么能这么干：spec 里的图在进 render 之前已被改写成 mmbiz.qpic.cn 域名，
// 插件对这类域名「跳过上传、URL 原样保留」（classifyImages 的 skip 分支），
// 于是正文里留下的还是这个地址；再把 mmbiz.qpic.cn 用
// --host-resolver-rules 指到本地假服务器，浏览器就会来这儿取图。
// 图片因此真的落地，布局高度与真机一致——否则 <img> 没有内在尺寸、
// 横向 drag-carousel 的帧高会塌成 16px，滚动探针的量法全部失真。
const PLACEHOLDER_IMG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="750" height="500" viewBox="0 0 750 500">',
  '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">',
  '<stop offset="0" stop-color="#cfe3ff"/><stop offset="1" stop-color="#efe9e4"/>',
  '</linearGradient></defs>',
  '<rect width="750" height="500" fill="url(#g)"/>',
  '<circle cx="375" cy="250" r="120" fill="rgba(18,33,43,0.25)"/>',
  '</svg>'
].join('');

// 假服务器：编辑器页走 editorHtml()，其它路径（图片）走占位图。
function makeServer() {
  return https.createServer({
    key: fs.readFileSync(CERT_DIR + "/key.pem"),
    cert: fs.readFileSync(CERT_DIR + "/cert.pem")
  }, (req, res) => {
    const url = req.url || '/';
    if (/appmsg_edit/.test(url)) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(editorHtml());
      return;
    }
    // 图片请求（mmbiz.qpic.cn 被 host-resolver-rules 指到这里）
    res.writeHead(200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "no-store"
    });
    res.end(PLACEHOLDER_IMG);
  });
}

// 假编辑器页。
//
// ★ .ProseMirror 必须钳到 677px ★（P.WECHAT_BODY_WIDTH，真机微信正文容器宽）。
// 不钳的话正文区跟浏览器视口一样宽（1000px 视口下实测 966px），所有按
// **百分比**表达的几何全部失真：
//   · drag-carousel 的「预感应」帧宽 = (100 - peek) / framesPerView %，
//     966px 下每帧 966px、675px 下每帧 675px——吸附边界、露边比例全变；
//   · dismiss-overlay 用 margin-top:-2092% 把自己拉到文章顶部当开屏卡，
//     负 margin 按**容器宽**解析：966px 下是 -20208px、675px 下是 -14164px，
//     前者直接冲出文档顶部（实测热区落在 viewport y = -2926，点不到），
//     于是「点击后退场」在注入态必然失败——那是假编辑器宽度造成的假失败。
// 钳到 677 之后，注入态与对照态（预览页本来就是 677）几何一致，
// 两侧判定差异才只反映「注入链」本身。
function editorHtml() {
  return [
    "<!DOCTYPE html><html><head><meta charset=utf-8><title>editor</title></head><body>",
    "<textarea id=title></textarea>",
    "<div class=editor_content_placeholder>ph</div>",
    "<div class=rich_media_content><div class=ProseMirror contenteditable=true",
    " style=\"width:677px;margin:0 auto;\">",
    "<section><span leaf=\"\"><br class=ProseMirror-trailingBreak></span></section>",
    "</div></div>",
    H.jsApiStub(),
    "</body></html>"
  ].join(NL);
}

async function launchInjected(renderedHtml) {
  const server = makeServer().listen(0);
  await new Promise(r => server.once("listening", r));
  const port = server.address().port;

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox", "--disable-setuid-sandbox", "--no-proxy-server",
      "--disable-extensions-except=" + EXT, "--load-extension=" + EXT,
      "--ignore-certificate-errors",
      // 微信 CDN 也指到本地假服务器：mmbiz 图被插件跳过上传、URL 原样保留，
      // 浏览器来本地取图 → 图片真的渲染出来，布局高度与真机一致。
      "--host-resolver-rules=MAP " + HOST + " 127.0.0.1:" + port
        + ",MAP mmbiz.qpic.cn 127.0.0.1:" + port,
      "--allow-file-access-from-files",
      // 无头 Chrome 的后台计时器/rAF 节流会把 SMIL 视觉变化拖到 ~1s，
      // 关掉它们让「点击后等 900ms」的判据反映组件真实时序。
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--disable-ipc-flooding-protection",
      // ★ 视口只能靠 --window-size 给，绝不能调 page.setViewport ★
      // 实测（2026-11-14）：对已经注入完正文的假编辑器页调 setViewport 会触发
      // 一次 reload（performance navigation type = 'reload'），正文被重置回
      // 占位符（pm innerHTML 从 67984 掉到 80），33 个 data-block 全没，
      // 于是每个块都报「块未找到」——那是环境假象，不是组件问题。
      // defaultViewport 也不行：Puppeteer 是在**发现新 target 之后**才应用它的，
      // 那时正文已经落地，同样被 reload 抹掉（实测 pmLen 80）。
      // 无头 Chrome 没有窗口装饰，--window-size 给多少视口就是多少。
      "--window-size=1000,800"
    ],
    // Puppeteer 默认给每个新页面套一个 800x600 的 defaultViewport（内部就是
    // setViewport），会把 --window-size 盖掉，而且同样会触发那次致命的 reload。
    // 置空 = 不碰视口，页面用浏览器窗口尺寸。
    defaultViewport: null,
    protocolTimeout: 240000
  });

  const editorPage = await browser.newPage();
  await editorPage.setViewport({ width: 1000, height: 800, hasTouch: true });
  const errors = [];
  editorPage.on("pageerror", e => errors.push("editor pageerror: " + e.message));
  await editorPage.goto(H.editorUrl(), { waitUntil: "load" });
  await sleep(2000);

  const boot = await editorPage.evaluate(() => ({
    root: !!document.getElementById("mp-injector-root"),
    pm: !!document.querySelector(".rich_media_content .ProseMirror")
  }));

  const swTarget0 = browser.targets().find(t => t.type() === "service_worker");
  const extOrigin = swTarget0.url().slice(0, swTarget0.url().indexOf("/background/"));
  const cdp = await editorPage.createCDPSession();
  const created = await cdp.send("Target.createTarget", { url: extOrigin + "/popup/popup.html" });
  await sleep(1200);
  const popupTarget = (await browser.targets()).find(x => (x._targetId || "") === created.targetId);
  const popup = await popupTarget.page();
  await popup.evaluate(() => { window.alert = () => {}; });

  const beforeIds = await H.snapshotEditorIds(browser);
  await popup.evaluate(async (html) => {
    const ta = document.getElementById("quickHtml");
    const btn = document.getElementById("quickInjectBtn");
    ta.value = html;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    btn.click();
    await new Promise(r => setTimeout(r, 8000));
  }, renderedHtml);
  const fresh = await H.waitForFreshEditorPage(browser, beforeIds, 40000);
  const after = fresh ? await H.waitForEditor(fresh, { timeoutMs: 45000 }) : null;
  return { browser, server, page: fresh, boot, pmLen: after ? after.pmLen : 0, errors, port: port };
}

async function launchPlain(pageHtml, port) {
  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox", "--disable-setuid-sandbox",
      // ★ 必须禁系统代理 ★（2026-11-14 实测）
      // 不加 --no-proxy-server 时，mmbiz.qpic.cn 的 62 个图片请求全被系统代理
      // 接走，返回 400 text/plain，一张图都加载不到：对照态截图全是空壳，
      // 主线程负载也和注入态对不上。注入态一直带着这个参数，所以只有对照态中招。
      "--no-proxy-server",
      "--ignore-certificate-errors",
      "--host-resolver-rules=MAP mmbiz.qpic.cn 127.0.0.1:" + port,
      "--allow-file-access-from-files",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows"
    ],
    protocolTimeout: 240000
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 800, hasTouch: true });
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  const file = path.join(OUT, "plain-preview.html");
  fs.writeFileSync(file, pageHtml);
  await page.goto("file://" + file.replace(/\\/g, "/"), { waitUntil: "load" });
  await sleep(1200);
  return { browser, page, errors, file };
}

// ── 单个实例的审计 ─────────────────────────────────────────────
async function auditOne(page, n, cdp, dir) {
  const plan = PLANS[n];
  const rec = {
    block: n, type: plan.type, label: plan.label, expected: plan.expect,
    verdict: 'UNCERTAIN', observed: null, note: '', evidence: path.join(dir, 'b' + String(n).padStart(2, '0')),
    samples: []
  };
  fs.mkdirSync(rec.evidence, { recursive: true });
  try {
    const scan = await page.evaluate(pv, n, 'scan');
    if (process.env.MP_AUDIT_DEBUG_DOM) {
      console.log('    DBG-scan b' + n + ' ' + JSON.stringify({
        rect: scan.rect, ctx: scan.ctx,
        targets: (scan.targets || []).map(function (t) { return { desc: t.desc, at: t.at, from: t.from }; }),
        stateKeys: Object.keys(scan.state || {})
      }));
    }
    rec.ctx = scan.ctx;
    rec.before = scan.state;
    rec.found = scan.found;
    if (!scan.found) { rec.verdict = 'UNCERTAIN'; rec.note = '块未找到'; return rec; }

    // 交互前先确认命中元素是不是本块内的（防邻块遮挡 / 透明热区不可点）
    const hits = [];
    for (const t of (scan.targets || [])) {
      const at = t.at || t.from;
      if (!at) { hits.push({ desc: t.desc, note: 'no point' }); continue; }
      const hit = await page.evaluate((x, y) => {
        const el = document.elementFromPoint(x, y);
        if (!el) return null;
        const blk = el.closest('section[data-block]');
        const svg = el.closest('svg');
        return {
          tag: el.tagName.toLowerCase(),
          inBlock: blk ? +blk.getAttribute('data-block') : null,
          inSvg: !!svg,
          opacity: getComputedStyle(el).opacity,
          pe: getComputedStyle(el).pointerEvents,
          closestA: !!el.closest('a[href]'),
          fill: el.getAttribute && el.getAttribute('fill')
        };
      }, Math.round(at.x), Math.round(at.y));
      hits.push({ desc: t.desc, owner: t.owner, at: { x: Math.round(at.x), y: Math.round(at.y) }, hit: hit });
    }
    rec.hits = hits;
    rec.hitBefore = hits;

    // 截图（点击前）
    await shoot(page, n, path.join(rec.evidence, 'before.png'));

    // 逐个目标交互。每次都重新定位——点击可能让 contenteditable 获得焦点而滚动，
    // 用 scan 时算出的旧坐标会点空。
    const total = (scan.targets || []).length;
    for (let i = 0; i < total; i++) {
      const loc = await page.evaluate(pv, n, 'locate');
      const t = (loc.targets || [])[i];
      if (!t) { rec.note = '第 ' + (i + 1) + ' 个目标重新定位后消失'; break; }
      const at = t.at || t.from;
      if (!at) { rec.note = '第 ' + (i + 1) + ' 个目标没有坐标'; break; }
      const hit = await page.evaluate((x, y) => {
        const el = document.elementFromPoint(x, y);
        if (!el) return null;
        const blk = el.closest('section[data-block]');
        return {
          tag: el.tagName.toLowerCase(),
          inBlock: blk ? +blk.getAttribute('data-block') : null,
          inSvg: !!el.closest('svg'),
          pe: getComputedStyle(el).pointerEvents,
          closestA: !!el.closest('a[href]')
        };
      }, Math.round(at.x), Math.round(at.y));
      hits[i].hitAtClick = hit;
      // 派发前先把渲染主线程的积压排空（见 drainFrames 注释）。
      // 少了这一步，page.mouse.click 只是「把事件交给浏览器」，主线程要过几十秒
      // 才真正处理它，紧随其后的 15s 轮询全落在动画开始之前（审计 H1–H4）。
      await drainFrames(page, 2, 2500);
      let st;
      if (t.from) {
        await touchDrag(cdp, t.from, t.to, t.steps || 14);
        await sleep(700);
        st = await page.evaluate(pv, n, 'step');
      } else {
        await page.mouse.click(Math.round(at.x), Math.round(at.y));
        if (n === 27) {
          // auto-motion 的 cycle = 6s（淡出 + 停 + 淡回 A），固定等 1.1s 读一次，
          // 6s 后再由专门的 'auto-motion-returned' 样本断言自动回位。
          await sleep(1100);
          st = await page.evaluate(pv, n, 'step');
        } else {
          // ★ 轮询到状态落定，不要固定 sleep ★
          // 2026-11-14 实测：整篇 33 块里有 10 来块 repeatCount=indefinite 的
          // SMIL（视差/弹幕/序列帧/入场/逐条点亮）一直在跑，渲染主线程被占满，
          // 输入事件的派发和动画时钟都会比墙上时钟慢一大截——对照态里
          // page.mouse.click 返回后要过 ~850ms 动画才真正开始，固定等 900ms
          // 刚好读到动画 17% 的位置（zone-flip [1,0.166,0]、clip-reveal 块高
          // 只长了 7px、auto-motion opacity 0.9689），全是伪失败。
          //
          // 落定判据（2026-11-14 fix round，改了三版，前两版都被慢负载骗过）：
          //   ① **裁判驱动（主判据）**：每次读数都拿去问 `judge`——「这一下点完，
          //      合同量到终值了吗」。慢负载下唯一可信的信号就是合同量本身：
          //      - v1「固定等 900ms」→ 读到动画 17%（zone-flip [1,0.166,0]）；
          //      - v2「连续 3 次相同 + SMIL 时钟推过地平线」→ **文档时钟按墙上
          //        时间走，动画进度却按渲染帧走**：主线程一卡，时钟推进 0.25s
          //        而 0.3s 的淡入只演到 0.05s，照样读到 1/6
          //        （zone-flip [1,0.16666,0]），且连续三次读到同一个陈旧值。
          //      候选样本在临时 rec 里**放两份**：多步判据（zone-flip / tap-switch）
          //      要求 `steps.length >= 2`，两份相同 = 只校验最后这一步的合同；
          //      需要「前后两步状态不同」的判据（popup-card / door-reveal）两份
          //      相同永远不成立，自动退化成 ② 的兜底——它们本来就靠兜底通过。
          //   ② 兜底：探针没给 `__clock`（纯静态块）时，退化为「连续 3 次读数相同」。
          // 上限 15s：慢负载下 ③ 的 width 动画（有效 3s）实测要折算成几十秒。
          // 慢落定时打一行诊断（`MP_AUDIT_DEBUG_DOM=1` 时逐次打印）——
          // 没有这行数据时分不清「组件没动」和「主线程被拖慢」。
          // ★ 比较键必须剔掉所有时钟读数 ★
          // `__clock` 和每个块探针自带的 `time: +svg.getCurrentTime()` 都是
          // SMIL 文档时钟读数，逐次必变。只剔 `__clock` 时实测 98 次轮询
          // `stable` 恒为 0，落定判据永远不成立，每个交互都白等满 15s 上限
          // （全量两态跑到 50 分钟以上）。剔掉之后静态块才能靠「读数相同」退出。
          const settleKey = (o) => JSON.stringify(o, (k, v) =>
            (k === '__clock' || k === 'time') ? undefined : v);
          // 合同满足了吗：拿候选样本问裁判。judge 会往 rec.note 里写话，
          // 所以必须用一次性对象，不能污染真正的 rec。
          const contractMet = (st2) => {
            try {
              const cand = { after: t.desc, owner: t.owner, state: st2.state, rect: st2.rect };
              return judge(n, plan, rec.before, st2.state,
                { before: rec.before, samples: [cand, cand] }) === true;
            } catch (e) { return false; }
          };
          let prevKey = null, stable = 0, polls = 0;
          const deadline = Date.now() + 15000;
          const dbg = [];
          st = null;
          while (Date.now() < deadline) {
            await sleep(150);
            st = await page.evaluate(pv, n, 'step');
            polls++;
            const key = settleKey(st.state);
            if (key === prevKey) { stable++; } else { stable = 0; }
            prevKey = key;
            const met = contractMet(st);
            if (process.env.MP_AUDIT_DEBUG_DOM) {
              dbg.push({ p: polls, s: stable, met: met });
            }
            if (met) {
              // 合同已满足 → 再等读数稳住，好把终值写进报告（最多再 3s）
              const until = Date.now() + 3000;
              while (Date.now() < until) {
                await sleep(150);
                const st2 = await page.evaluate(pv, n, 'step');
                polls++;
                const k2 = settleKey(st2.state);
                if (k2 === prevKey) { stable++; } else { stable = 0; }
                prevKey = k2;
                st = st2;
                if (stable >= 2) break;
              }
              break;
            }
            if (typeof (st.state && st.state.__clock) !== 'number' && stable >= 3) break;
          }
          if (dbg.length && process.env.MP_AUDIT_DEBUG_DOM) {
            console.log('    DBG-settle b' + n + ' #' + (i + 1) + ' ' + JSON.stringify(dbg));
          }
          if (polls * 150 >= 14000) {
            console.log('    !! 慢落定 b' + n + ' #' + (i + 1) + '：轮询 ' + polls + ' 次仍未满足落定判据'
              + '（clock=' + JSON.stringify(st.state && st.state.__clock)
              + ' horizon=' + JSON.stringify(st.state && st.state.__horizon)
              + ' stable=' + stable + '）——疑似主线程被拖慢，见审计 H1–H4');
          }
          var pollsUsed = polls;
        }
      }
      rec.samples.push({ after: t.desc, owner: t.owner, state: st.state, rect: st.rect, polls: pollsUsed });
      await shoot(page, n, path.join(rec.evidence, 'after-' + i + '.png'));
    }

    // 自动动画：密集采样
    const autoKinds = {
      5: 'carousel', 6: 'carousel', 7: 'carousel', 12: 'frameAnim',
      16: 'parallax', 17: 'motionIn', 18: 'danmaku', 19: 'svgCard', 20: 'svgCard'
    };
    if (autoKinds[n]) {
      const dur = (n === 7) ? 2600 : (n === 17 ? 7000 : (n === 6 ? 5000 : 2600));
      const iv = (n === 12) ? 90 : 250;
      const s = await page.evaluate(sample, n, autoKinds[n], dur, iv);
      rec.samples.push({ after: 'auto-sample', sample: s });
    }

    // spacer 需要等塌陷结束再读一次
    if (n === 32) {
      await sleep(1200);
      const st = await page.evaluate(pv, n, 'step');
      rec.samples.push({ after: 'spacer-settled', state: st.state });
    }
    // auto-motion 需要等它自动回 A 层
    if (n === 27) {
      // switch 的 cycle = 6s（dur 淡出 + hold 停 0 + 剩余淡回），
      // 必须跨完整个 cycle 才能断言「自动回 A 层」。
      await sleep(6000);
      const st = await page.evaluate(pv, n, 'step');
      rec.samples.push({ after: 'auto-motion-returned', state: st.state });
    }

    // final 取「最后一个完整的 pv 状态」，不能无脑取最后一条 sample：
    // 自动动画那条 sample 是 page.evaluate(sample, ...) 的返回值，
    // 形状是 {samples:[...]}，没有 carousel / parallax / frameAnim 这些结构字段，
    // 拿它当 final 会让每个自动动画块都报「未找到帧带 / 未找到视差层」——
    // 那是采样包装器冒充了状态，不是组件坏了。
    let final = rec.before;
    for (let k = rec.samples.length - 1; k >= 0; k--) {
      const st = rec.samples[k] && rec.samples[k].state;
      if (st && !st.samples) { final = st; break; }
    }
    rec.final = final;
    const v = judge(n, plan, rec.before, final, rec);
    rec.verdict = v === true ? 'PASS' : (v === false ? 'FAIL' : v);
  } catch (e) {
    rec.verdict = 'UNCERTAIN';
    var st = (e && e.stack) ? String(e.stack).split(String.fromCharCode(10)).slice(1, 3).join(' | ') : '';
    rec.note = 'probe threw: ' + String(e && e.message) + ' @ ' + st;
  }
  return rec;
}

// 截图：按**视口坐标**截块的可见部分。
//
// 两个坑，都是 2026-11-14 实测踩出来的：
//   ① 文档坐标 + captureBeyondViewport:true 在对照态截出来是**一片白**。
//      注入态碰巧是对的——那边 window.scrollY 恒为 0（编辑器自己滚内层容器），
//      文档坐标恰好等于视口坐标；对照态预览页是真的在滚 window，坐标一对不上
//      就截到空白区。所以一律用视口坐标、不开 captureBeyondViewport。
//   ② 大块 + captureBeyondViewport 会让 Chrome 去栅格化整篇 13k px 的文章，
//      渲染主线程被占满，紧随其后的 page.mouse.click 要排队等它做完——
//      于是「点击后等 1100ms」实际只走到动画的 1/6，判定全成伪失败
//      （实测 zone-flip 读出 [1,0.166,0.166]、auto-motion 读出 0.9689，
//       而同一页面不做截图时 400ms 就播完了）。钳到视口内，截图便宜，
//       输入也不再排队。
// 截图：按**文档坐标**截块的可见部分。
//
// 三个坑，都是 2026-11-14 实测踩出来的：
//   ① clip 走的是**文档坐标**，不是视口坐标。注入态 window.scrollY 恒为 0
//      （编辑器自己滚内层容器），视口坐标恰好等于文档坐标，所以注入态截图
//      一直是对的；对照态预览页是真的在滚 window（block 25 处 scrollY≈10987），
//      再用视口坐标就整篇都截到 scrollY 之前的位置——实测截出来是页面页头
//      + 一片空白，而不是那个块。所以这里一律 +scrollX/+scrollY。
//   ② 对照态必须加 --no-proxy-server，否则 62 张 mmbiz 图全被系统代理挡成
//      400，截图是空壳、主线程负载也和注入态对不上。
//   ③ 大块截图会让渲染主线程忙一大截，紧随其后的 page.mouse.click 要排队，
//      于是「点击后等 900ms」实际只读到动画的前 1/6（实测 zone-flip 读出
//      [1,0.166,0]、auto-motion 读出 0.9689）。根因不是截图本身，而是
//      「固定 sleep 假设动画时钟跟墙上时钟同步」——主线程被 33 块无限 SMIL
//      占满时这个假设不成立。真正的修法见 auditOne 里的轮询落定逻辑，
//      截图这边只把宽高钳住，别让它去栅格化整篇 13k px 的文章。
async function shoot(page, n, file) {
  try {
    const r = await page.evaluate((k) => {
      const b = document.querySelector('section[data-block="' + k + '"]');
      if (!b) return null;
      let el = b;
      let q = b.getBoundingClientRect();
      // dismiss-overlay 这类块的 <section> 自己被负 margin 拉成 0 高，
      // 改截它里面的 svg（那张开屏卡本体）。
      if (q.height <= 2) {
        const sv = b.querySelector('svg');
        if (sv) { el = sv; q = sv.getBoundingClientRect(); }
      }
      return {
        x: q.left + window.scrollX, y: q.top + window.scrollY, w: q.width, h: q.height,
        vw: window.innerWidth, vh: window.innerHeight
      };
    }, n);
    if (!r || !(r.w > 2) || !(r.h > 2)) return;
    const x = Math.max(0, Math.floor(r.x));
    const y = Math.max(0, Math.floor(r.y));
    // 宽度不超过正文宽（677）一点余量，高度钳到 900px：clip-reveal 展开后
    // 块高 2285px、dismiss-overlay 的 svg 高 1382px，整块截既贵又没必要。
    const w = Math.min(Math.ceil(r.w), 700);
    const h = Math.min(Math.ceil(r.h), 900);
    if (!(w > 2) || !(h > 2)) return;
    await page.screenshot({ path: file, clip: { x: x, y: y, width: w, height: h }, captureBeyondViewport: true });
  } catch (e) { /* 截图失败不影响判定 */ }
}

// 交互前把渲染主线程的积压排空（**只等，不改页面**）。
let _drainTimeouts = 0;
//
// 为什么需要（2026-11-14 fix round 第五个 harness 缺陷，纯时序、不碰 DOM）：
// 对照态预览页是 33 个交互组件挂在同一篇里，其中约 10 块挂着
// repeatCount="indefinite" 的 SMIL，再叠加 dismiss-overlay（block 33）退场后
// 仍然留在布局里的 6937×14161 根 svg 盒——主线程长期处于 backlog 状态。此时
// page.mouse.click 的 CDP 调用会**立刻返回**（浏览器只是收下了输入事件），
// 但渲染主线程要过几十秒才真正处理它；于是「点击后轮询 15s」整个落在动画
// 开始之前，读到 1/6 就判 FAIL（审计 H1–H4 的 zone-flip [1,0.16666,0]、
// auto-motion 0.968889 都是这么来的）。
//
// 双 rAF 是最直接的「等主线程排空」信号：rAF 回调排在渲染步骤里，backlog 没
// 消化完它就不会触发。这里**不做任何 DOM 修改**——曾经试过「审计完就把大盒
// display:none 摘掉」（shedDeadWeight），实测反而更糟：它把整篇文档高度砍掉
// 14161px，clip-reveal（block 26）的 1819.1% 扩张动画只跑到 7.5% 就被采样
// （1586.7 vs 基线 12315.3），judge 虽然仍判 PASS，测的却不再是同一个东西。
// 所以改成只等不改。
//
// 兜底：等超过 capMs 就放弃（渲染器真的卡死时不把整轮跑挂在这儿），退回原来的
// 立即派发语义——最坏情况就是现在这样，不会更差。
// ★ 页内兜底不够，必须有 Node 侧硬超时 ★
// 2026-11-14 实测：渲染器彻底不吐帧时 `requestAnimationFrame` 一次都不触发，页内
// 那句 `Date.now() - t0 > capMs` 根本没有机会执行 → `page.evaluate` 的 promise
// 永远 pending，整轮跑死在第一个交互上（表现为 node CPU 0%、chrome CPU 近 0%、
// 日志两分钟不出一行）。所以 Node 侧用 Promise.race 抢跑，超时就当「没排空」继续。
async function drainFrames(page, frames, capMs) {
  const cap = capMs || 2500;
  let timer = null;
  try {
    const inner = page.evaluate((o) => new Promise((res) => {
      const t0 = Date.now();
      let left = o.frames;
      const step = () => {
        if (--left <= 0 || Date.now() - t0 > o.capMs) { res(true); return; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }), { frames: frames || 2, capMs: cap });
    // 被抢跑抛弃的 evaluate 将来可能因 protocolTimeout  reject，不能变成
    // unhandledRejection 把整进程带崩。
    inner.catch(() => {});
    const timeout = new Promise((res) => {
      timer = setTimeout(() => res('timeout'), cap + 500);
    });
    const done = await Promise.race([inner, timeout]);
    if (done === 'timeout') { _drainTimeouts++; return false; }
    return true;
  } catch (e) {
    return false; /* 不影响判定 */
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function touchDrag(cdp, from, to, steps) {
  const pt = (p) => [{ x: Math.round(p.x), y: Math.round(p.y) }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(from) });
  for (let i = 1; i <= steps; i++) {
    const p = { x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(p) });
    await sleep(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// ── 判定 ───────────────────────────────────────────────────────
function judge(n, plan, before, after, rec) {
  const b = before || {}, a = after || {};
  const near = (v, t, tol) => Math.abs(v - t) <= (tol === undefined ? 2 : tol);
  const ok = (cond, note) => { rec.note = note; return cond; };
  switch (n) {
    // 滚动类：scrollLeft/scrollTop 必须真的动，且吸附到整帧
    case 1: case 2: case 29: {
      const s = a.scroller;
      if (!s) return ok(false, '未找到可滚动容器');
      if (s.frames < 2) return ok(false, '帧数 ' + s.frames);
      if (s.scrollW <= s.clientW) return ok(false, '内容不比容器宽（不可滚）');
      if (s.scrollLeft <= 5) return ok(false, '触摸拖拽后 scrollLeft 仍为 ' + s.scrollLeft);
      const fw = s.frameW || s.clientW;
      const maxScroll = s.scrollW - s.clientW;
      const atEnd = near(s.scrollLeft, maxScroll, 3);
      // peek 轮播（一屏多帧 + 预感应）：容器宽不是帧宽的整数倍，
      // 滚动上限 = n*frameW - clientW 一般不是 frameW 的整数倍，
      // 于是末端合法地停在「最大滚动量」而不是某个帧边界。
      // scroll-snap-align:start 的吸附点选不出来时，Chrome 就停在钳位值上。
      if (!near(s.scrollLeft % fw, 0, 3) && !near(s.scrollLeft % fw, fw, 3) && !atEnd) {
        return ok(false, '既没吸附到整帧边界也没到滚动上限：scrollLeft=' + s.scrollLeft
          + ' frameW=' + fw + ' maxScroll=' + maxScroll.toFixed(1));
      }
      return ok(true, 'scrollLeft ' + b.scroller.scrollLeft + ' → ' + s.scrollLeft + '（帧宽 ' + fw
        + (atEnd ? '，已到滚动上限 ' + maxScroll.toFixed(1) + '（peek 轮播末端钳位）' : '，吸附到整帧边界') + '）');
    }
    case 28: {
      const s = a.scroller;
      if (!s) return ok(false, '未找到可滚动容器');
      if (s.frames !== 4) return ok(false, '帧数 ' + s.frames);
      if (near(s.clientH, 400, 2) === false) return ok(false, '视口高 ' + s.clientH);
      if (s.scrollTop <= 5) return ok(false, '触摸拖拽后 scrollTop 仍为 ' + s.scrollTop);
      if (!near(s.scrollTop, 400, 3)) return ok(false, '未吸附到第二帧：scrollTop=' + s.scrollTop);
      return ok(true, 'scrollTop → ' + s.scrollTop + '（吸附到 400）');
    }
    case 30: {
      const s = a.scroller;
      if (!s) return ok(false, '未找到可滚动容器');
      if (s.frames !== 4) return ok(false, '格数 ' + s.frames);
      if (s.pCount !== 8) return ok(false, 'caption 数 ' + s.pCount);
      if (Math.abs(s.framePct - 48.5) > 1.5) return ok(false, '格宽 ' + s.framePct + '%');
      if (s.scrollLeft <= 5) return ok(false, '触摸拖拽后 scrollLeft 仍为 ' + s.scrollLeft);
      return ok(true, '4 格 ' + s.framePct + '%、8 条 caption、scrollLeft → ' + s.scrollLeft);
    }
    case 23: {
      const s = a.scroller, g = a.snapGallery;
      if (!s) return ok(false, '未找到可滚动容器');
      if (!g || g.svgCount !== 3) return ok(false, 'SVG 数 ' + (g && g.svgCount));
      if (g.fluidFrames !== 2) return ok(false, '无 width 属性的滑帧数 ' + g.fluidFrames);
      if (s.scrollLeft <= 5) return ok(false, '触摸拖拽后 scrollLeft 仍为 ' + s.scrollLeft);
      return ok(true, '3 SVG（2 个 fluid 滑帧），scrollLeft → ' + s.scrollLeft);
    }
    // reveal：svg 变高
    case 3: case 14: {
      const s = a.svg;
      if (!s) return ok(false, '未找到 svg');
      if (!(s.h > b.svg.h + 5)) return ok(false, '高度未增长：' + b.svg.h + ' → ' + s.h);
      return ok(true, 'svg 高 ' + b.svg.h + ' → ' + s.h);
    }
    case 15: {
      const s = a.nested;
      if (!s) return ok(false, '未找到嵌套结构');
      const f = rec.samples[0] ? rec.samples[0].state.nested : b.nested;
      if (!(f.outerH > b.nested.outerH + 5)) return ok(false, '外层未展开：' + b.nested.outerH + ' → ' + f.outerH);
      if (f.innerH !== b.nested.innerH) return ok(false, '外层展开时内层高度变了（应仍折叠）');
      if (!(s.innerH > f.innerH + 5)) return ok(false, '内层未展开：' + f.innerH + ' → ' + s.innerH);
      return ok(true, '外层 ' + b.nested.outerH + '→' + f.outerH + '，内层 ' + b.nested.innerH + '→' + s.innerH);
    }
    case 4: {
      const s = a.cardFlip;
      if (!s) return ok(false, '未找到 svg');
      if (s.cards < 2) return ok(false, '牌数 ' + s.cards);
      if (s.opacity[0] !== 0) return ok(false, '点击后正面未淡出：' + JSON.stringify(s.opacity));
      const others = s.opacity.slice(1).every(o => o === 1);
      if (!others) return ok(false, '其它牌被连带翻转：' + JSON.stringify(s.opacity));
      return ok(true, '牌1 正面 1→0，其它牌不变 ' + JSON.stringify(s.opacity));
    }
    // 轮播：采样必须看到推进
    case 5: case 6: case 7: {
      const smp = (rec.samples.find(x => x.after === 'auto-sample') || {}).sample;
      const s = a.carousel;
      if (!s) return ok(false, '未找到帧带');
      if (n === 6 && !s.firstEqLast) return ok(false, 'values 首尾不同（非无缝）');
      if (n === 7 && s.frames !== 18) return ok(false, '走带帧数 ' + s.frames);
      if (!smp || !smp.samples || smp.samples.length < 4) return ok(false, '采样不足');
      const txs = smp.samples.map(x => x.tx);
      if (new Set(txs).size < 2) return ok(false, '采样期内位移无变化：' + JSON.stringify(txs.slice(0, 6)));
      if (n === 7) {
        const exp = s.values.map(v => parseFloat(v));
        const allMatched = txs.every(v => exp.some(e => Math.abs(v - e) <= 0.6));
        if (!allMatched) return ok(false, '位移落在声明值之外：' + JSON.stringify([...new Set(txs)]));
      }
      const dotSets = smp.samples.map(x => (x.dots || []).filter(d => d > 0.5).length);
      if (n !== 7 && dotSets.some(c => c !== 1)) return ok(false, '圆点未与帧同步（点亮数 ' + [...new Set(dotSets)].join('/') + '）');
      return ok(true, '位移序列 ' + JSON.stringify([...new Set(txs)].slice(0, 6)) + '，圆点同步');
    }
    // tap：点哪切哪 + 圆点随帧
    case 8: case 11: {
      const s = a.tap;
      if (!s) return ok(false, '未找到帧层');
      if (s.layers < 3) return ok(false, '帧层数 ' + s.layers);
      if (!s.dots.every(d => d && d.opacity === 1 && d.pe === 'none')) {
        return ok(false, '圆点契约坏：' + JSON.stringify(s.dots));
      }
      const steps = rec.samples.filter(x => x.after && String(x.after).indexOf('click-zone') === 0);
      if (steps.length < 2) return ok(false, '点击步数不足');
      const mid = steps[0].state.tap, last = steps[1] ? steps[1].state.tap : null;
      if (mid.opacity[1] !== 1 || mid.opacity[2] !== 0) return ok(false, '点 zone2 未只亮第2帧：' + JSON.stringify(mid.opacity));
      if (!last || last.opacity[2] !== 1) return ok(false, '点 zone3 未亮第3帧：' + JSON.stringify(last && last.opacity));
      if (mid.top !== 1 || mid.topDotCx !== mid.dots[1].cx) return ok(false, 'zone2 后最上层帧/圆点错：top=' + mid.top + ' cx=' + mid.topDotCx);
      if (last.top !== 2 || last.topDotCx !== last.dots[2].cx) return ok(false, 'zone3 后最上层帧/圆点错：top=' + last.top + ' cx=' + last.topDotCx);
      return ok(true, '帧层 ' + s.layers + '，zone2→top1/cx' + mid.topDotCx + '，zone3→top2/cx' + last.topDotCx);
    }
    case 9: {
      const s = a.layerReveal;
      if (!s) return ok(false, '未找到层结构');
      if (s.layers < 2) return ok(false, '层数 ' + s.layers);
      const changed = s.opacity.some((v, i) => v !== b.layerReveal.opacity[i]);
      if (!changed) return ok(false, '点击后各层 opacity 无变化：' + JSON.stringify(s.opacity));
      if (s.opacity[s.opacity.length - 1] !== 0) return ok(false, '最上层未淡出：' + JSON.stringify(s.opacity));
      return ok(true, '层 opacity ' + JSON.stringify(b.layerReveal.opacity) + ' → ' + JSON.stringify(s.opacity));
    }
    case 10: {
      const s = a.wipe;
      if (!s) return ok(false, '未找到带子');
      if (s.bands < 2) return ok(false, '带子数 ' + s.bands);
      if (!(s.heights[0] < b.wipe.heights[0] - 5)) return ok(false, '带1 未擦掉：' + b.wipe.heights[0] + ' → ' + s.heights[0]);
      return ok(true, '带高 ' + JSON.stringify(b.wipe.heights) + ' → ' + JSON.stringify(s.heights));
    }
    case 12: {
      const smp = (rec.samples.find(x => x.after === 'auto-sample') || {}).sample;
      const s = a.frameAnim;
      if (!s) return ok(false, '未找到帧带');
      if (!smp || smp.samples.length < 8) return ok(false, '采样不足');
      const txs = smp.samples.map(x => x.tx);
      const exp = s.values.map(v => parseFloat(v.split(',')[0]));
      const distinct = [];
      txs.forEach(v => { const h = exp.find(e => Math.abs(v - e) <= 0.6); if (h !== undefined && distinct.indexOf(h) < 0) distinct.push(h); });
      if (distinct.length !== exp.length) return ok(false, '离散帧未全覆盖：' + JSON.stringify([...new Set(txs)]) + ' 期望 ' + JSON.stringify(exp));
      const si = exp.indexOf(distinct[0]);
      const cyclic = distinct.every((v, i) => v === exp[(si + i) % exp.length]);
      if (!cyclic) return ok(false, '未按 values 顺序轮转：' + JSON.stringify(distinct));
      return ok(true, '离散序列 ' + JSON.stringify(distinct) + ' 循环轮转');
    }
    case 13: {
      const s = a.popup;
      if (!s) return ok(false, '未找到弹出结构');
      const steps = rec.samples.filter(x => x.after && String(x.after).indexOf('click-') === 0);
      if (steps.length < 2) return ok(false, '点击步数不足');
      const opened = steps[0].state.popup, closed = steps[1].state.popup;
      if (opened.P !== 1) return ok(false, '点击后海报层未弹出：P=' + opened.P);
      if (closed.Q !== 0) return ok(false, '点击返回后未收回：Q=' + closed.Q);
      return ok(true, 'P ' + b.popup.P + '→' + opened.P + '→' + closed.P + '，Q ' + b.popup.Q + '→' + opened.Q + '→' + closed.Q);
    }
    case 16: {
      const smp = (rec.samples.find(x => x.after === 'auto-sample') || {}).sample;
      const s = a.parallax;
      if (!s) return ok(false, '未找到视差层');
      if (s.layers < 2) return ok(false, '层数 ' + s.layers);
      if (!smp || smp.samples.length < 4) return ok(false, '采样不足');
      const first = smp.samples[0].lefts, last = smp.samples[smp.samples.length - 1].lefts;
      const deltas = first.map((v, i) => Math.abs(last[i] - v));
      if (deltas.some(d => d < 1)) return ok(false, '有层没动：' + JSON.stringify(deltas));
      if (new Set(deltas.map(d => Math.round(d))).size < 2) return ok(false, '各层位移相同（无视差）：' + JSON.stringify(deltas));
      return ok(true, '各层位移 ' + JSON.stringify(deltas));
    }
    case 17: {
      const smp = (rec.samples.find(x => x.after === 'auto-sample') || {}).sample;
      const s = a.motionIn;
      if (!s) return ok(false, '未找到入场结构');
      if (!s.loops) return ok(false, '循环声明丢失');
      if (!smp || smp.samples.length < 4) return ok(false, '采样不足');
      const saw = smp.samples.some(x => x.opacity.some(o => o < 0.999)
        || x.transform.some(t => t !== 'none' && !/^matrix\(1, 0, 0, 1, 0, 0\)$/.test(t)));
      if (!saw) return ok(false, '一个 cycle 内没观测到退场/重入场');
      return ok(true, '循环重播中（跨 cycle 观测到状态偏离终态）');
    }
    case 18: {
      const smp = (rec.samples.find(x => x.after === 'auto-sample') || {}).sample;
      const s = a.parallax;
      if (!s) return ok(false, '未找到弹幕');
      if (!smp || smp.samples.length < 4) return ok(false, '采样不足');
      const first = smp.samples[0].lefts, last = smp.samples[smp.samples.length - 1].lefts;
      const deltas = first.map((v, i) => Math.round(Math.abs(last[i] - v)));
      if (deltas.some(d => d < 1)) return ok(false, '有弹幕没飘：' + JSON.stringify(deltas));
      if (new Set(deltas).size < 2) return ok(false, '各条速率相同：' + JSON.stringify(deltas));
      return ok(true, '各条位移 ' + JSON.stringify(deltas));
    }
    case 19: case 20: {
      const smp = (rec.samples.find(x => x.after === 'auto-sample') || {}).sample;
      const s = a.svgCard;
      if (!s) return ok(false, '未找到图解卡');
      if (s.items < 2) return ok(false, '条目数 ' + s.items);
      if (s.textCount < 1) return ok(false, '原生 text 数 ' + s.textCount);
      if (!smp || smp.samples.length < 4) return ok(false, '采样不足');
      const seen = new Set();
      smp.samples.forEach(x => x.opacity.forEach(o => seen.add(Math.round(o * 100) / 100)));
      if (seen.size < 2) return ok(false, 'opacity 无变化（未逐条点亮）：' + JSON.stringify([...seen]));
      return ok(true, 'opacity 取值集合 ' + JSON.stringify([...seen]));
    }
    case 21: case 22: {
      const s = a.imageCard;
      if (!s) return ok(false, '未找到图卡');
      const h = s.svgRect ? s.svgRect.h : (s.foRect ? s.foRect.h : null);
      if (!h || h < 50) return ok(false, '渲染高度异常：' + JSON.stringify(s));
      if (!s.bg) return ok(false, '没有背景图');
      if (!s.bgIsMmbiz) return ok(false, '背景图不是上传后的 mmbiz 地址：' + s.bg);
      return ok(true, '渲染 ' + JSON.stringify(s.svgRect || s.foRect) + '，图已落地');
    }
    case 24: {
      const s = a.ghost;
      if (!s) return ok(false, '未找到外链阵列');
      if (s.anchors !== 3) return ok(false, '热区锚点数 ' + s.anchors);
      if (s.outsideFo !== 0) return ok(false, 'fo 外还有 ' + s.outsideFo + ' 个 href');
      const bad = (rec.hits || []).filter(h => h.hitAtClick && h.hitAtClick.inBlock !== 24);
      if (bad.length) return ok(false, '热区命中落在别的块：' + JSON.stringify(bad));
      const missed = (rec.hits || []).filter(h => !h.hitAtClick || !h.hitAtClick.closestA);
      if (missed.length) return ok(false, '热区中心未命中 <a>：' + JSON.stringify(missed.map(m => m.hitAtClick)));
      return ok(true, '3 个热区中心均命中对应 <a href>');
    }
    case 25: {
      const s = a.zoneFlip;
      if (!s) return ok(false, '未找到切态结构');
      if (s.states < 2) return ok(false, '状态数 ' + s.states);
      if (s.zones.length < 2) return ok(false, '热区数 ' + s.zones.length);
      const steps = rec.samples.filter(x => x.after && String(x.after).indexOf('click-zone') === 0);
      if (steps.length < 2) return ok(false, '点击步数不足');
      // 初始只有第 0 态亮（其余被 begin="0s" 的一次性动画钉在 0）
      const init = b.zoneFlip.stateOpacity;
      if (init[0] !== 1 || init.slice(1).some(o => o !== 0)) {
        return ok(false, '初始态错（应只有态0亮）：' + JSON.stringify(init));
      }
      // 由浅入深点：每一步点完，刚点的那一态必须亮，
      // 且「最深的点亮态」必须就是它（深的盖在浅的上面，看到的是最深那层）。
      const seq = [init];
      for (let k = 0; k < steps.length; k++) {
        const owner = steps[k].owner;
        const ops = steps[k].state.zoneFlip.stateOpacity;
        seq.push(ops);
        if (owner == null) return ok(false, '第 ' + (k + 1) + ' 个热区没有归属层');
        if (ops[owner] !== 1) {
          return ok(false, '点第 ' + (k + 1) + ' 个热区（归属态 ' + owner + '）后该态未亮：' + JSON.stringify(ops));
        }
        let deepest = -1;
        ops.forEach((o, i) => { if (o > 0.9) deepest = i; });
        if (deepest !== owner) {
          return ok(false, '点热区（归属态 ' + owner + '）后可见的是态 ' + deepest + '：' + JSON.stringify(ops));
        }
      }
      return ok(true, '状态序列 ' + seq.map(x => JSON.stringify(x)).join(' → ')
        + '（由浅入深，每步可见态=所点热区归属态）');
    }
    case 26: {
      const s = a.clip;
      if (!s) return ok(false, '未找到扩张器');
      if (!(s.expanderW > b.clip.expanderW + 20)) return ok(false, '扩张器宽度未增长：' + b.clip.expanderW + ' → ' + s.expanderW);
      if (!(s.blockH > b.clip.blockH + 20)) return ok(false, '块高未增长：' + b.clip.blockH + ' → ' + s.blockH);
      return ok(true, '扩张器宽 ' + b.clip.expanderW + ' → ' + s.expanderW + '，块高 ' + b.clip.blockH + ' → ' + s.blockH);
    }
    case 27: {
      const s = a.autoMotion;
      if (!s) return ok(false, '未找到编排动效');
      const ai = s.animatedIdx;
      if (ai == null || ai < 0) return ok(false, '未找到带点击动画的层');
      const steps = rec.samples.filter(x => x.after && String(x.after).indexOf('click-') === 0);
      if (!steps.length) return ok(false, '没有点击步');
      const switched = steps[0].state.autoMotion;
      const hit = (rec.hits || []).find(h => h.desc === 'click-switch');
      if (switched.opacity[ai] !== 0) {
        return ok(false, '点击后 A 层未淡出（opacity=' + switched.opacity[ai] + '，命中元素=' + JSON.stringify(hit && hit.hit) + '，热区 fill=' + s.hotFill + ' opacity=' + s.hotOpacity + ' pe=' + s.hotPe + '）');
      }
      if (!switched.opacity.some((o, i) => i !== ai && o === 1)) {
        return ok(false, 'A 淡出后没有底层 B 常显：' + JSON.stringify(switched.opacity));
      }
      const back = rec.samples.find(x => x.after === 'auto-motion-returned');
      if (back && back.state.autoMotion.opacity[ai] !== 1) {
        return ok(false, '2.6s 后未自动回 A 层：' + JSON.stringify(back.state.autoMotion.opacity));
      }
      return ok(true, 'A 层 opacity ' + b.autoMotion.opacity[ai] + '→' + switched.opacity[ai] + '→'
        + (back ? back.state.autoMotion.opacity[ai] : '?') + '，scale ' + b.autoMotion.scale + '→' + switched.scale);
    }
    case 31: {
      const s = a.door;
      if (!s) return ok(false, '未找到双开门结构');
      if (s.panels !== 2) return ok(false, '门板数 ' + s.panels);
      if (!s.baseFo) return ok(false, '底图 foreignObject 丢失');
      const steps = rec.samples.filter(x => x.after && String(x.after).indexOf('click-') === 0);
      if (steps.length < 2) return ok(false, '点击步数不足');
      const l = steps[0].state.door, r = steps[1].state.door;
      if (!(l.left <= -600)) return ok(false, '左门未滑出：m41=' + l.left);
      if (Math.abs(l.right) > 1) return ok(false, '点左半时右门被连带触发：m41=' + l.right);
      if (!(r.right >= 600)) return ok(false, '右门未滑出：m41=' + r.right);
      if (!(r.left <= -600)) return ok(false, '右门点击后左门复位了：m41=' + r.left);
      return ok(true, '左门 m41=' + r.left + '，右门 m41=' + r.right);
    }
    case 32: {
      const s = a.spacer;
      if (!s) return ok(false, '未找到塌陷 svg');
      if (s.computedH !== '0px') return ok(false, 'SVG computed height 不是 0px：' + s.computedH);
      if (s.display !== 'block') return ok(false, 'display 不是 block：' + s.display);
      if (!(s.blockH <= 1)) return ok(false, '塌陷后块高残留 ' + s.blockH + 'px');
      return ok(true, '块高 ' + s.blockH + 'px，SVG height ' + s.computedH + '，display ' + s.display);
    }
    case 33: {
      const s = a.dismiss;
      if (!s) return ok(false, '未找到浮层');
      const steps = rec.samples.filter(x => x.after && String(x.after).indexOf('click-') === 0);
      if (!steps.length) return ok(false, '没有点击步');
      const after0 = steps[0].state.dismiss;
      // ★ F1 修复后的契约（2026-11-14）★
      // ① 渐隐打在**根 <svg>** 上，退场后根 svg opacity 必须 →0（旧实现打在 <g> 上，
      //    而 <g> 里只有 opacity:0 的热区 rect = 空 fading，底图恒为 1）；
      // ② 被 fade/slide 的靶子里必须有可见内容：<g> 的第一个子节点是 foreignObject
      //    （P.bgImageLayer 的 fo 底图图层），根 svg 自己不再扛 background-image；
      // ③ ③ 放大 + ② 左移照旧（width 撑大、<g> m41 左移）；
      // ④ 退场后文章才可读：第 1 块内容点的归属从 block 33 变回 block 1。
      if (after0.svgOpacity !== 0) return ok(false, '点击后根 svg 未淡出：opacity=' + after0.svgOpacity);
      if (b.dismiss.svgOpacity !== 1) return ok(false, '点击前根 svg opacity 不是 1：' + b.dismiss.svgOpacity);
      if (!(after0.svgW > b.dismiss.svgW + 20)) return ok(false, '宽度未撑大：' + b.dismiss.svgW + ' → ' + after0.svgW);
      if (!(Math.abs(after0.tx) > 100)) return ok(false, '<g> 未左移：m41=' + after0.tx);
      if (after0.foLayers !== 1) return ok(false, '<g> 内可见底图图层（foreignObject）数量=' + after0.foLayers);
      if (!after0.foBg || after0.foBg === 'none') return ok(false, 'fo 底图图层没有背景图：' + after0.foBg);
      if (after0.rootBg && after0.rootBg !== 'none') return ok(false, '根 svg 仍在扛 background-image（F1 回归）：' + after0.rootBg);
      if (b.dismiss.pointOwner !== 33) return ok(false, '退场前点击点未被开屏卡盖住（owner=' + b.dismiss.pointOwner + '），取证点失效');
      if (after0.pointOwner === 33 || after0.pointInOverlaySvg) {
        return ok(false, '退场后点击点仍归浮层（owner=' + after0.pointOwner + ' inSvg=' + after0.pointInOverlaySvg
          + ' tag=' + after0.pointTag + '），整块仍在遮挡正文');
      }
      return ok(true, '根 svg opacity ' + b.dismiss.svgOpacity + '→' + after0.svgOpacity
        + '，宽 ' + b.dismiss.svgW + '→' + after0.svgW + '，m41 ' + b.dismiss.tx + '→' + after0.tx
        + '，fo 图层 ' + after0.foLayers + '（根 svg 无 background-image），退场后点击点归属 '
        + b.dismiss.pointOwner + '→' + after0.pointOwner + '(' + after0.pointTag + ')');
    }
    default:
      return ok(false, '没有判定规则（block ' + n + '）');
  }
}

// 覆盖图探针：在**任何交互之前**，逐个块算出它的点击目标点，
// 记录那个点当时归哪个 data-block 所有。
//
// 为什么需要它：dismiss-overlay（style-demo 的 block 33）用 -2092% 的负
// margin-top 把自己拉到文章顶部当「开屏卡」，它的热区 rect 带
// pointer-events:painted（覆盖外层 section 的 pointer-events:none），
// 于是文章顶部约 1.4k px 内的第一次点击会被它吞掉。这不是组件缺陷
// （开屏卡就是要盖住第一屏、点一下退场），但审计必须先把它退场，
// 否则后面每个点击组件的「点击无效」都是伪失败。
async function coverageProbe(page, dir) {
  const out = [];
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 1; n <= 32; n++) {
    try {
      const loc = await page.evaluate(pv, n, 'locate');
      if (!loc.found || !loc.targets || !loc.targets.length) { out.push({ n: n, note: 'no targets' }); continue; }
      const rows = [];
      for (const t of loc.targets) {
        const at = t.at || t.from;
        if (!at) continue;
        const hit = await page.evaluate((x, y) => {
          const el = document.elementFromPoint(x, y);
          if (!el) return null;
          const blk = el.closest('section[data-block]');
          return { tag: el.tagName.toLowerCase(), inBlock: blk ? +blk.getAttribute('data-block') : null };
        }, Math.round(at.x), Math.round(at.y));
        rows.push({ desc: t.desc, at: { x: Math.round(at.x), y: Math.round(at.y) }, hit: hit });
      }
      out.push({ n: n, rows: rows });
    } catch (e) { out.push({ n: n, note: String(e && e.message) }); }
  }
  fs.writeFileSync(path.join(dir, 'coverage.json'), JSON.stringify(out, null, 2));
  const stolen = [];
  out.forEach(function (o) {
    (o.rows || []).forEach(function (r) {
      if (r.hit && r.hit.inBlock !== null && r.hit.inBlock !== o.n) stolen.push({ n: o.n, hit: r.hit.inBlock, at: r.at });
    });
  });
  return { stolen: stolen, raw: out };
}

// ── 主流程 ─────────────────────────────────────────────────────
(async () => {
  const R = require(path.join(SKILL, "lib", "render.js"));
  const spec = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "..", "demo", "style-demo.spec.json"), "utf8"));
  // 图片走 mmbiz 域名：插件对这类图「跳过上传直接用」。
  // 与 verify17 同一条理由——picsum 占位图在假环境里传不上去会被丢弃，
  // 那不是组件的问题，是测试环境没有真微信素材库。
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
  const rendered = R.render(spec);
  const bodyHtml = rendered.payload.html;
  const pageHtml = rendered.html;

  console.log("=== ① 注入态（真实 Chrome + 插件 + spool → 假编辑器）===");
  const inj = wantMode('injected') ? await launchInjected(bodyHtml) : { browser: null, server: null, page: null, boot: {}, pmLen: 0, errors: [] };
  console.log("  boot=" + JSON.stringify(inj.boot) + " pmLen=" + inj.pmLen);
  const injResults = new Array(33).fill(null);
  let injCdp = null;
  let injCoverage = null;
  if (inj.page) {
    // 注意：这里**不能**调 setViewport / setTouchEmulationEnabled ——
    // 见 launchInjected 里的注记（对注入后的页面调任一个都会 reload，
    // 正文被重置回占位符）。视口在 launch 的 --window-size 里给；
    // 触摸事件走 CDP Input.dispatchTouchEvent，不依赖触摸模拟开关。
    injCdp = await inj.page.createCDPSession();
    // (1) 覆盖图：在任何交互之前量一次「点击目标点归谁」
    injCoverage = await coverageProbe(inj.page, path.join(OUT, 'injected'));
    console.log("  交互前覆盖图：被别的块吞掉的点击点 " + injCoverage.stolen.length + " 个 -> "
      + JSON.stringify(injCoverage.stolen.map(function (x) { return x.n + '->' + x.hit; })));
    // (2) 先把开屏浮层（block 33）退场，否则文章顶部约 1.4k px 的点击全被它吞掉
    // 开屏浮层必须先退场：它的热区盖住文章顶部约 1.4k px，
    // 不退场的话块 1~4 的「点击无效」全是伪失败（覆盖图证据见 coverage.json）。
    // 本轮不审计它也要退——否则只挑几个块跑时会集体误报。
    if (wantBlock(33)) {
      const r33 = await auditOne(inj.page, 33, injCdp, path.join(OUT, 'injected'));
      injResults[32] = r33;
      console.log("  [33] " + r33.type + " · " + r33.label + " => " + r33.verdict + "  " + (r33.note || '').slice(0, 160));
    } else if (PLANS[33]) {
      await auditOne(inj.page, 33, injCdp, path.join(OUT, 'injected'));
    }
    // (3) 再逐块审计
    for (let i = 1; i <= 32; i++) {
      if (!wantBlock(i)) { injResults[i - 1] = null; continue; }
      const r = await auditOne(inj.page, i, injCdp, path.join(OUT, 'injected'));
      injResults[i - 1] = r;
      console.log("  [" + String(i).padStart(2) + "] " + r.type + " · " + r.label + " => " + r.verdict
        + "  " + (r.note || '').slice(0, 160));
    }
    const errs = await inj.page.evaluate(() => window.__pvErrors || []);
    console.log("  页面错误：" + JSON.stringify(inj.errors.concat(errs || [])));
  } else {
    console.log("  FATAL: 注入失败，无法做注入态审计");
  }

  console.log("");
  console.log("=== ② 对照态（同一份产物渲染成的预览页，不注入编辑器）===");
  const plain = wantMode('plain') ? await launchPlain(pageHtml, inj.port)
    : { browser: null, page: null, errors: [], file: '', port: inj.port };
  const plainResults = new Array(33).fill(null);
  // ★ 2026-11-14 fix round：删掉这里原来那句 setTouchEmulationEnabled ★
  // 对照态开了触摸模拟后，CDP Input.dispatchTouchEvent 在本环境**超时**
  // （`Input.dispatchTouchEvent timed out. Increase the 'protocolTimeout' setting`），
  // 块 28/29/30 全部 UNCERTAIN——全是伪失败。注入态分支刻意没开（开了会 reload、
  // 把注入正文清空），触摸事件走 CDP 派发本来就不依赖这个开关，删掉后两侧一致。
  const plainCdp = plain.page ? await plain.page.createCDPSession() : null;
  let plainCoverage = null;
  if (plain.page) {
    plainCoverage = await coverageProbe(plain.page, path.join(OUT, 'plain'));
    console.log("  交互前覆盖图：被别的块吞掉的点击点 " + plainCoverage.stolen.length + " 个 -> "
      + JSON.stringify(plainCoverage.stolen.map(function (x) { return x.n + '->' + x.hit; })));
    if (wantBlock(33)) {
      const r33 = await auditOne(plain.page, 33, plainCdp, path.join(OUT, 'plain'));
      plainResults[32] = r33;
      console.log("  [33] " + r33.type + " · " + r33.label + " => " + r33.verdict + "  " + (r33.note || '').slice(0, 160));
    } else {
      await auditOne(plain.page, 33, plainCdp, path.join(OUT, 'plain'));
    }
    for (let i = 1; i <= 32; i++) {
      if (!wantBlock(i)) { plainResults[i - 1] = null; continue; }
      const r = await auditOne(plain.page, i, plainCdp, path.join(OUT, 'plain'));
      plainResults[i - 1] = r;
      console.log("  [" + String(i).padStart(2) + "] " + r.type + " · " + r.label + " => " + r.verdict
        + "  " + (r.note || '').slice(0, 160));
    }
  }
  console.log("  页面错误：" + JSON.stringify(plain.errors));

  if (inj.browser) await inj.browser.close();
  if (plain.browser) await plain.browser.close();
  if (inj.server) inj.server.close();

  // ── 汇总 ──
  const tally = (rs) => {
    const live = rs.filter(Boolean);
    return {
      PASS: live.filter(r => r.verdict === 'PASS').length,
      FAIL: live.filter(r => r.verdict === 'FAIL').length,
      UNCERTAIN: live.filter(r => r.verdict === 'UNCERTAIN').length,
      total: live.length
    };
  };
  const diff = [];
  for (let i = 0; i < 33; i++) {
    if (injResults[i] && plainResults[i] && injResults[i].verdict !== plainResults[i].verdict) {
      diff.push({
        block: i + 1, type: PLANS[i + 1].type, label: PLANS[i + 1].label,
        injected: injResults[i].verdict, plain: plainResults[i].verdict,
        injectedNote: injResults[i].note, plainNote: plainResults[i].note
      });
    }
  }
  const report = {
    meta: {
      date: new Date().toISOString(),
      branch: 'pubkit',
      source: 'demo/style-demo.spec.json（33 块 / 26 类组件，33 个实例）',
      injected: {
        env: '真实 Chrome(headless new) + plugin/ 扩展 + HTTPS 假服务器 + host-resolver 映射 + spool 注入 → 假编辑器（verify17 同链路）',
        boot: inj.boot, pmLen: inj.pmLen, errors: inj.errors
      },
      plain: { env: '同一份 render() 产物渲染成的预览页，file:// 直接打开（#pv-preview / #pv-zoom-inner 外壳）', errors: plain.errors },
      viewport: { width: 1000, height: 800 },
      containerWidthInjected: (injResults[0] && injResults[0].ctx && injResults[0].ctx.containerW) || null,
      containerWidthPlain: (plainResults[0] && plainResults[0].ctx && plainResults[0].ctx.containerW) || null,
      coverageBeforeInteraction: {
        injected: injCoverage ? { stolen: injCoverage.stolen } : null,
        plain: plainCoverage ? { stolen: plainCoverage.stolen } : null
      },
      evidenceRoot: OUT,
      boundary: '假编辑器的 JSAPI 桩是追加 innerHTML，不经过微信服务端 sanitize；验的是插件自身 sanitize + 浏览器渲染，不能替代真机服务端过滤。'
    },
    tally: { injected: tally(injResults), plain: tally(plainResults) },
    instances: [],
    injectedVsPlain: diff
  };
  for (let i = 0; i < 33; i++) {
    if (!wantBlock(i + 1)) continue;
    const ir = injResults[i] || {}, pr = plainResults[i] || {};
    const stolenFor = function (cov) {
      if (!cov) return [];
      const flat = [];
      cov.raw.forEach(function (o) {
        if (o.n !== i + 1) return;
        (o.rows || []).forEach(function (r) {
          if (r.hit && r.hit.inBlock !== null && r.hit.inBlock !== o.n) flat.push(r);
        });
      });
      return flat;
    };
    report.instances.push({
      block: i + 1, type: PLANS[i + 1].type, label: PLANS[i + 1].label,
      expected: PLANS[i + 1].expect,
      injected: {
        verdict: ir.verdict || 'UNCERTAIN', observed: ir.note || '',
        ctx: ir.ctx, before: ir.before, final: ir.final,
        hitBefore: ir.hitBefore, evidence: ir.evidence
      },
      plain: {
        verdict: pr.verdict || 'UNCERTAIN', observed: pr.note || '',
        ctx: pr.ctx, before: pr.before, final: pr.final,
        hitBefore: pr.hitBefore, evidence: pr.evidence
      },
      clickStolenBeforeOverlayDismiss: {
        injected: stolenFor(injCoverage),
        plain: stolenFor(plainCoverage)
      }
    });
  }
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log("");
  console.log("注入态：" + JSON.stringify(report.tally.injected));
  console.log("对照态：" + JSON.stringify(report.tally.plain));
  console.log("两侧判定差异 " + diff.length + " 条：" + JSON.stringify(diff.map(d => d.block + ':' + d.type + '(' + d.injected + '/' + d.plain + ')')));
  console.log("证据根目录：" + OUT);
  // drainFrames 的 Node 侧硬超时命中次数：> 0 说明渲染器有彻底不吐帧的时候，
  // 那一轮的落定读数都不可信（见 drainFrames 注释里的 2026-11-14 实测）。
  console.log("渲染排空超时（drainFrames 硬超时命中）：" + _drainTimeouts + " 次");
  // ── run-e2e.js 的契约行 ──
  // 口径 = 实例数（33 注入 + 33 对照 = 66）。UNCERTAIN 计入 failed：它不是
  // 「环境不具备」型 SKIP（那种由 suite 自己判定并输出 `RESULT: SKIPPED`，
  // 如 verify20 的 native messaging 宿主），而是「没读到合同终值」——
  // 按 run-e2e 的语义就是没通过，不该靠 UNCERTAIN 蒙混过关。
  const _v22 = report.tally;
  const _v22pass = _v22.injected.PASS + _v22.plain.PASS;
  const _v22fail = _v22.injected.FAIL + _v22.injected.UNCERTAIN
                 + _v22.plain.FAIL + _v22.plain.UNCERTAIN;
  console.log('RESULT: ' + _v22pass + ' passed, ' + _v22fail + ' failed');
  process.exit(0);
})().catch(e => { console.error("FATAL", e); process.exit(2); });
