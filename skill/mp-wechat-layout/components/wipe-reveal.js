// 逐条擦除揭晓（wipe-reveal）—— 内容上盖 N 条不透明带，每点一次擦掉一条。
//
// 平台对照：135编辑器「多次点击竖向擦除换图 / 擦除效果」、壹伴「擦除」。
// 这是唯一一个「跟手擦」做不到、但「点击擦」做得到的形态——SMIL 拿不到
// 手指轨迹，所以一律做成「第几次点击擦第几条」。
//
// ── 机制：<rect> 的 height 动画 ──
//
// 每条带子是一个独立的 <rect>，`<animate attributeName="height">` 当它的
// **直接子元素**（调研 §五#2 给的原生写法）。点哪条，哪条的 height 归零
// → 那条位置的内容露出来。
//
// 为什么是 height 而不是 y：实测 SMIL 里 `<rect>` 上**只有 height / width
// 能被动画**，x / y 动画不生效（写了静默失败）。所以「从下往上擦」，
// 不能「从上往下擦」——想从上往下就用一层盖住整块、点一次整层 height 归零。
//
// 热区天然不重叠：第 i 条占 [i*bandH, (i+1)*bandH)，首尾相接、总和恰为内容高。
// 用 splitZones 分配，避免 750/N 除不尽的四舍五入撞车。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

function wipeReveal(props) {
  props = props || {};
  const height = props.height || 600;
  // ⚠ 不能用 `props.bands || 3`：0 是 falsy，会被悄悄换成默认值 3，
  // 于是 bands:0 这种非法输入永远不抛错（danmaku 的 tracks 踩过同一个坑）。
  const bands = props.bands === undefined ? 3 : props.bands;
  if (!(bands >= 1)) {
    throw new Error('wipe-reveal: bands 必须 ≥ 1（当前 ' + bands + '）');
  }
  const dur = P.fmtSec(props.dur === undefined ? T.motion.dur.switch : props.dur);
  const cover = props.cover || T.color.night.bg;
  const content = props.content || {};
  const times = '0;0.3;1';
  const splines = P.splines(T.motion.curve.inOut, 2);
  const easing = { calcMode: 'spline', keyTimes: times, keySplines: splines };

  // 底层：被擦出来的内容。
  //
  // ★ 文字一律写成原生 SVG <text>，不走 foreignObject ★（2026-10-31 真机反馈
  // 「三条带子那里前面还是没有文字」）：真机上 viewBox svg 里 foreignObject 的
  // HTML **子元素**（p/span 文字）会被丢弃，只剩 section 自己的背景色——
  // 所以文字块 = 一个底色 <rect> + 居中的 <text>（E2 流派同款写法，
  // 参考文章 30 张卡 490 个 text 全是原生 SVG）。
  //
  // 三种写法（按优先级）：
  //   src   一张图 —— P.bgImageLayer（foreignObject + section 背景图，无子元素，
  //          真机正常；为什么走这个结构见 primitive 的注释）
  //   lines 纯文字 —— 原生 SVG <text>
  //   html  调用方写好的 HTML —— ⚠ 在 viewBox svg 里子元素会被真机丢弃，
  //          只建议无 viewBox 的组件用；这里保留兼容但不再推荐
  let contentLayer;
  if (content.src) {
    contentLayer = P.bgImageLayer({ src: content.src, width: P.WECHAT_BODY_WIDTH, height: height, bg: content.bg || T.color.placeholder });
  } else if (content.html !== undefined && content.html !== null && content.html !== '') {
    contentLayer =
      '<foreignObject x="0" y="0" width="' + P.WECHAT_BODY_WIDTH + '" height="' + height + '">' +
      content.html +
      '</foreignObject>';
  } else {
    const lines = content.lines || [];
    const size = content.size || T.type.lead.size;
    const color = content.color || T.color.paper.ink;
    const bg = content.bg || T.color.paper.bg;
    if (!lines.length) {
      throw new Error('wipe-reveal: content.lines 不能为空（要么给 lines，要么给 src）');
    }
    contentLayer =
      '<rect x="0" y="0" width="' + P.WECHAT_BODY_WIDTH + '" height="' + height +
      '" style="fill:' + bg + '"></rect>' +
      P.centeredTextLines({
        lines: lines, size: size, fill: color,
        boxW: P.WECHAT_BODY_WIDTH, boxH: height, gap: 8,
      });
  }

  // 带子：第 i 条占 [i*bandH, (i+1)*bandH)。
  // 注意文档顺序——**最后画的在最上面**。所以要从上往下画：第 0 条在最上面？
  // 不对：擦除顺序应该是「先点上面的还是先点下面的」由调用方定，这里按
  // 从上到下编号（第 0 条在最上面，最后画），点第 i 条擦第 i 条。
  const zones = P.splitZones(bands, height);
  const bandRects = zones.map(function (z, i) {
    return '<rect x="0" y="' + z.x + '" width="' + P.WECHAT_BODY_WIDTH + '" height="' + z.width +
      '" style="fill:' + cover + '">' +
      P.smilAnimate(Object.assign({
        attributeName: 'height',
        values: z.width + ';' + z.width + ';0',
        dur: dur, begin: P.beginOf(props), fill: 'freeze', restart: 'never',
      }, easing)) +
      '</rect>';
    // <animate> 是 <rect> 的直接子元素：点这条 rect 自己就触发，不需要额外热区。
    // 相邻 rect 的 y/height 首尾相接，天然不重叠（§八#5）。
  });

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    width: P.WECHAT_BODY_WIDTH,
    // height 直接写坐标系数值（画布 1:1，缩放比恒 1）：
    // viewBox 宽 = width = 677，微信缩不缩放都是 1:1。
    preserveAspectRatio: 'xMidYMin slice',
    children: contentLayer + bandRects.join(''),
  });

  return svg + P.mpStyleType();
}

module.exports = wipeReveal;
