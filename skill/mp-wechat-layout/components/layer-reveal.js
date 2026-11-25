// 逐层点击揭晓（layer-reveal）—— N 层内容叠在同一位置，每点一次揭一层。
//
// 平台对照：135编辑器「逐层点击展开 / 层层滑开」、E2「点击-切换任意内容」的
// 连续形态。竞品还有「展开套展开」（嵌套），那需要外层先长高，属于另一类组件。
//
// ── 为什么是这个结构（2026-10-29 实测定的）──
//
// 朴素做法是「第 i 层盖住第 i+1 层，点击把第 i 层淡掉」。问题是：
// **opacity 淡到 0 的元素仍然挡住点击**（opacity 不影响命中测试），
// 于是淡掉的那层会继续吞掉下一层的点击——用户点第二层没反应。
//
// 实测（/tmp 探针，真实 Chrome）确认了三件事，结构照此设计：
//   ① 点击 <g> 内的 rect，会**同时**触发 rect 自己的子动画和 <g> 的子动画
//      （事件沿祖先链冒泡）——所以「热区」和「被动画的层」可以分开写；
//   ② <animate> 当 <rect> 的**直接子元素**能正常触发（调研 §五#2 的原生写法）；
//   ③ 把 <g> 用 animateTransform 挪出 svg 视口后，里面的热区就不再挡点击了
//      （视口外的元素收不到点击）。
//
// 所以每层 = 一个 <g>，里面三样东西：
//   · 内容（foreignObject + HTML）
//   · 淡出动画（<g> 自身 opacity 1 → 0）
//   · 位移动画（<g> 自身 translate 0 → -层高，挪出视口，让热区失效）
//   · 热区 rect（铺满，自带 height/width → 0 的子动画，双保险）
//
// 层的绘制顺序是**反的**：layers[N-1] 画在最下面（最先画），layers[0] 画在
// 最上面（最后画）——所以初始看到的是 layers[0]，点一次揭 layers[1]。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 一层的内容 → **完整的一层**（调用方直接拼，不再套 foreignObject）。
//
// ★ 文字层 = 底色 rect + 原生 SVG <text> ★（2026-10-31 真机反馈「翻牌卡片
// 没有字」「三条带子前面还是没有文字」）：viewBox svg 里 foreignObject 的
// HTML 子元素（p/span 文字）在真机上被丢弃，只剩 section 自己的背景色。
// 文字改原生 SVG（参考文章 30 张卡 490 个 text 同款写法）；
// 图片层继续走 foreignObject + section 背景图（无子元素，真机正常）。
//
// 三种写法（按优先级）：
//   html   调用方写好的 HTML —— ⚠ viewBox svg 里子元素会被真机丢弃，不推荐
//   src    一张图 —— foreignObject + 背景图
//   lines  纯文字 —— rect + 原生 SVG text
function layerContent(item, w, h) {
  if (item.html !== undefined && item.html !== null && item.html !== '') {
    return '<foreignObject x="0" y="0" width="' + w + '" height="' + h + '">' +
      item.html + '</foreignObject>';
  }
  if (item.src) {
    return '<foreignObject x="0" y="0" width="' + w + '" height="' + h + '">' +
      '<section style="width:' + w + 'px;height:' + h + 'px;overflow:hidden;' +
      'max-width:none !important;background-image:url(' + item.src + ');' +
      'background-size:cover;background-position:center;background-repeat:no-repeat;' +
      'background-color:' + (item.bg || T.color.placeholder) + '"></section>' +
      '</foreignObject>';
  }
  const lines = item.lines || [];
  const size = item.size || T.type.lead.size;
  const color = item.color || T.color.paper.ink;
  const bg = item.bg || T.color.paper.bg;
  if (!lines.length) {
    throw new Error('layer-reveal: 每层需要 lines / src / html 之一');
  }
  return '<rect x="0" y="0" width="' + w + '" height="' + h +
    '" style="fill:' + bg + '"></rect>' +
    P.centeredTextLines({
      lines: lines, size: size, fill: color,
      boxW: w, boxH: h, gap: T.space.sm,
    });
}

function layerReveal(props) {
  props = props || {};
  const layers = props.layers || [];
  if (layers.length < 2) {
    throw new Error('layer-reveal: 至少需要 2 层（当前 ' + layers.length +
      ' 层）——只有一层就没有「逐层揭晓」可言');
  }
  const h = props.height || 400;
  const dur = P.fmtSec(props.dur === undefined ? T.motion.dur.switch : props.dur);
  // 前 30% 停住不动：留一点「按住了」的确认感，免得手一抖就连跳两层。
  const times = '0;0.3;1';
  const splines = P.splines(T.motion.curve.inOut, 2);
  const easing = {
    calcMode: 'spline', keyTimes: times, keySplines: splines,
  };

  const body = layers.map(function (item, i) {
    const clickable = i < layers.length - 1;   // 最后一层（最底层）没有下一层可揭
    const anims = clickable ? (
      P.smilAnimate(Object.assign({
        attributeName: 'opacity',
        values: '1;1;0',
        dur: dur, begin: P.beginOf(props), fill: 'freeze', restart: 'never',
      }, easing)) +
      P.smilAnimateTransform({
        type: 'translate',
        values: '0,0;0,0;0,-' + h,
        keyTimes: times, keySplines: splines, calcMode: 'spline',
        dur: dur, begin: P.beginOf(props), fill: 'freeze', restart: 'never',
      })
    ) : '';
    const hotspot = clickable ? (
      // 热区铺满整层，自带 height/width → 0 的子动画。
      // 双保险：<g> 已经挪出视口了，再把热区缩成 0，任何渲染器下都不会再挡点击。
      '<rect x="0" y="0" width="' + P.WECHAT_BODY_WIDTH + '" height="' + h + '" fill="' + T.color.media + '" opacity="0">' +
      P.smilAnimate(Object.assign({
        attributeName: 'height',
        values: h + ';' + h + ';0',
        dur: dur, begin: P.beginOf(props), fill: 'freeze', restart: 'never',
      }, easing)) +
      P.smilAnimate(Object.assign({
        attributeName: 'width',
        values: P.WECHAT_BODY_WIDTH + ';' + P.WECHAT_BODY_WIDTH + ';0',
        dur: dur, begin: P.beginOf(props), fill: 'freeze', restart: 'never',
      }, easing)) +
      '</rect>'
    ) : '';

    return '<g>' + anims +
      layerContent(item, P.WECHAT_BODY_WIDTH, h) +
      hotspot +
      '</g>';
    // 注意顺序：内容在前、热区在后 → 热区画在上面，点得到。
  }).reverse().join('');
  // reverse()：layers[N-1] 先画（最底），layers[0] 最后画（最上）→ 初始看到第一层。

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + h,
    width: P.WECHAT_BODY_WIDTH,
    preserveAspectRatio: 'xMidYMin slice',
    children: body,
  });

  return svg + P.mpStyleType();
}

module.exports = layerReveal;
