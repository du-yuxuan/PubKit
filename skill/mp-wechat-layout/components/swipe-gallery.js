// 左右滑动图册（swipe-gallery）——用户点名的核心组件。
//
// 微信约束依据（立项调研资料：微信公众号SVG交互实现技术.md）：
//   §三  width="100%" 被忽略 → 每帧必须写死 677px；viewBox 宽 = width = 677 做移动端适配（§六，2026-10-30 画布 1:1）
//   §三  id/class/defs/href 全禁 → SVG <image href> 不可用，图片必须走 foreignObject + HTML <img>
//   §五#5 轮播用 animateTransform translate + calcMode="discrete" 精确跳帧
//   §五#7 横向滑动易误触整页拖动 → 需「定位器组件」限制触摸热区
//   §八#4 触发热区不可重叠、不可过小、编号对应
//
// 关键实现约束（本项目最易做错的一处）：
//   帧平移与指示器圆点必须共享「同一个 dur + 同一套 keyTimes」时钟。discrete 模式下
//   值 j 作用于 [keyTimes[j], keyTimes[j+1])，所以 keyTimes 必须是 N 段（N = 图片数），
//   values 也必须是 N 段——多出来那一段落在 t=1 处没有区间可占，会让圆点与帧错位。
//   primitives.indicatorDots 已按此实现并会校验段数，这里直接把同一个 dur 传给它。
//
// 定位：本组件是 SMIL 模拟的自动播放，**不是**真手指拖拽。
// 真拖拽请用 drag-carousel（原生横向滚动，零 JS）。本组件用于必须嵌在 SVG 内部的场景。
// 滑动体验由「自动轮播 + 指示器点击切帧（tap-slider）」两种形态提供。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 帧平移的 values/keyTimes。N 段，第 i 段平移到 -i*677。
// dur 走 fmtSec 收敛浮点尾差（N*perFrame 会产出 3.5999999999999996 这种值，
// 直接写进 SMIL 属性可能让解析失败）。
function stripTrack(count, perFrame) {
  const values = [];
  for (let i = 0; i < count; i++) values.push((-i * P.WECHAT_BODY_WIDTH) + ',0');
  return {
    values: values.join('; '),
    keyTimes: P.keyTimesFor(count),
    dur: P.fmtSec(count * perFrame),
  };
}

function swipeGallery(props) {
  props = props || {};
  const images = props.images || [];
  if (images.length < 2) {
    throw new Error('swipe-gallery: 至少需要 2 张图片（当前 ' + images.length + ' 张）');
  }
  const height = props.height || 1000;
  const perFrame = props.perFrame === undefined ? T.motion.pace.carousel : props.perFrame;
  const showDots = props.showDots !== false;
  const dotColor = props.dotColor === undefined ? T.color.media : props.dotColor;
  const count = images.length;

  const track = stripTrack(count, perFrame);

  // 图带：每张图一帧，<g> 定位 + <foreignObject> + HTML <img>。
  //
  // 2026-10 真机教训（两条，都由同一根因引起）：
  //   · SVG 图形上的 CSS background-image —— **连 Chrome 都不渲染**（中心像素 = 黑），
  //     真机表现是「图整块消失」；
  //   · <img> 不包 <span leaf=""> —— 微信正文是 ProseMirror，只承认 leaf span
  //     承载行内内容，不包的 <img> 会被踢出定位容器、各自成为独立块，
  //     横向排布塌成竖排（真机：13 张图竖着排一条）。
  //
  // 所以图片只能走 <img>，且必须带 leaf 包裹；<image href> 虽能渲染但 href 被微信禁。
  //
  // 动画挂在**外层 <g>** 上（animateTransform 作用于自己的父元素），
  // foreignObject 只是被带着走。
  const frames = images.map(function (im, i) {
    return P.svgImageFrame({
      src: im.src,
      alt: im.alt || '',
      bg: im.bg,
      width: P.WECHAT_BODY_WIDTH,
      height: height,
      offset: i * P.WECHAT_BODY_WIDTH,
    });
  }).join('');

  const dots = showDots ? P.indicatorDots({
    count: count,
    dur: track.dur,        // 必须与图带同一个 dur，圆点才会和当前帧对齐
    cy: height - 40,
    color: dotColor,
  }) : '';

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    // width 用 677（微信正文容器宽）而不是 750：
    // 写 750 会让微信的「内容结构检测」判「存在溢出问题 / 居中布局不一致」。
    // viewBox 宽跟着也写 677（画布 1:1）——微信对 foreignObject 里的 HTML
    // 不走 viewBox 缩放，viewBox 写 750 会让内容比容器宽出 10.8%。
    //
    // ★ 不传 height ★（2026-10-31 真机反馈「轮播的图片过大」）：微信把 svg
    // 盒钳到正文框宽（~432px）时**不缩高度属性**——写了 height:560，盒子就是
    // 432×560，比内容（432×357）高出一截，背景图被 cover 裁放大 → 图过大。
    // 不写 height，盒子高度按 viewBox 比例随宽度等比缩放，内容刚好铺满。
    width: P.WECHAT_BODY_WIDTH,
    preserveAspectRatio: 'xMidYMin slice',
    children: '<g>' +
      P.smilAnimateTransform({
        type: 'translate',
        values: track.values,
        keyTimes: track.keyTimes,
        calcMode: 'discrete',
        dur: track.dur,
        repeatCount: 'indefinite',
        fill: 'freeze',
      }) +
      frames +
      '</g>' + dots,
  });

  return svg + P.mpStyleType();
}

module.exports = swipeGallery;
