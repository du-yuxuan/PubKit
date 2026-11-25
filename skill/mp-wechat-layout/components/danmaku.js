// 图片弹幕（danmaku）—— 文字 / 图片气泡从右往左飘过，叠加在底图上。
//
// 平台对照：135编辑器「图片弹幕」。常见于开场图、金句页、氛围铺垫。
//
// ── 机制：每条弹幕一个 <g>，各自循环平移 ──
//
// 每条弹幕 = 外层 `<g>`（挂循环平移动画）+ 内层 `<g transform="translate(677, y)">`
// （把内容放到右侧屏幕外）。平移量 = 677 + 自身宽 → 内容刚好完全移出左边界，
// 此时循环归位，肉眼看不见接缝。
//
// ★ 为什么必须嵌套两层 <g> ★
// `<animateTransform>` 会**覆盖**元素自己的 transform 属性（SMIL 默认非 additive）。
// 所以定位用的 transform 和动画用的 transform 不能挂在同一个元素上——
// 与 parallax-scroll 的 tilt/translate 同一个坑。
//
// ── 轨道与节奏 ──
//
// 轨道：第 i 条占第 `i % tracks` 条，垂直均分。
// 节奏：时长 = 基准 × (0.8 + 0.4 × 伪随机)，让各条快慢略有差别，
// 观感更自然（完全同速会像传送带）。**伪随机而不用 Math.random**——
// 产物必须确定性可复现，否则测试没法断言、用户两次构建不一样。
//
// ── 性能注意 ──
//
// 每条弹幕 = 1 个 g + 2 个动画元素 + 1 个 foreignObject。竞品案例有用到几十条的，
// 但在微信的 X5 / WKWebView 上元素越多掉帧越明显。建议 ≤ 12 条，
// 超过就在文档里写明风险（见 references/component-catalog.md）。
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

// 确定性伪随机：同一个 index 永远得到同一个"随机"数。
// 用黄金比例取模——分布够散，又不需要存状态。
function jitter(i) {
  const x = Math.sin((i + 1) * 12.9898) * 43758.5453;
  return x - Math.floor(x);   // [0,1)
}

function danmaku(props) {
  props = props || {};
  const items = props.items || [];
  if (!items.length) {
    throw new Error('danmaku: items 不能为空（至少一条弹幕）');
  }
  const height = props.height || 500;
  const tracks = props.tracks === undefined ? 4 : props.tracks;
  // ⚠ 不能用 `props.tracks || 4`：0 是 falsy，会被悄悄换成默认值 4，
  // 于是 tracks:0 这种非法输入永远不抛错（实测踩过）。
  if (!(tracks >= 1)) {
    throw new Error('danmaku: tracks 必须 ≥ 1（当前 ' + tracks + '）');
  }
  const baseDur = props.dur === undefined ? T.motion.pace.danmaku : props.dur;
  const bg = props.bg || T.color.night.bg;
  const color = props.color || T.color.night.ink;
  const size = props.size || T.type.lead.size;

  // 底图：铺满整块，弹幕飘在它上面。
  // 用背景图不用 <img>（2026-10-31 真机反馈「只能看到一半」）：微信图片组件
  // 会按变换后的容器宽度重算 <img> 大小，foreignObject 里的图被缩两次、
  // 真机只剩 64%。背景图不走图片组件，section 跟着视口变换一次缩到位。
  const bgLayer = props.src
    ? '<section style="width:' + P.WECHAT_BODY_WIDTH + 'px;height:' + height + 'px;overflow:hidden;' +
      'max-width:none !important;background-image:url(' + props.src + ');' +
      'background-size:cover;background-position:center;background-repeat:no-repeat;' +
      'background-color:' + bg + '"></section>'
    : '<section style="width:' + P.WECHAT_BODY_WIDTH + 'px;height:' + height + 'px;background-color:' + bg + '"></section>';
  const background =
    '<foreignObject x="0" y="0" width="' + P.WECHAT_BODY_WIDTH + '" height="' + height + '">' +
    '<section style="width:' + P.WECHAT_BODY_WIDTH + 'px;height:' + height + 'px;overflow:hidden;' +
    'max-width:none !important">' +
    bgLayer +
    '</section>' +
    '</foreignObject>';

  const body = items.map(function (item, i) {
    const text = String(item.text === undefined ? '' : item.text);
    if (!text) throw new Error('danmaku: items[' + i + '].text 不能为空');
    const t = i % tracks;
    // 轨道垂直均分；留出上下各 8% 边距，别贴边。
    const trackH = height * 0.84 / tracks;
    const y = Math.round(height * 0.08 + t * trackH);
    // 气泡宽度：中文一字约一em，英文窄一些；加左右内边距。
    const w = Math.round(text.length * size * 1.05) + size * 2;
    // 节奏：基准 × (0.8 ~ 1.2)，确定性伪随机。
    const dur = P.fmtSec(Math.round(baseDur * (0.8 + 0.4 * jitter(i)) * 1000) / 1000);

    const bubble =
      '<section style="display:inline-block;background-color:' +
      (item.bg || T.color.bubble) + ';color:' + (item.color || color) +
      ';font-size:' + (item.size || size) + 'px;line-height:' +
      Math.round((item.size || size) * 1.6) + 'px;padding:0 ' +
      Math.round((item.size || size)) + 'px;border-radius:' +
      T.radius.pill + ';white-space:nowrap">' +
      '<span leaf="">' + P.escText(text) + '</span>' +
      '</section>';

    return '<g>' +                                   // 外层：动画挂这里
      P.smilAnimateTransform({
        type: 'translate',
        values: '0,0;-' + (P.WECHAT_BODY_WIDTH + w) + ',0',
        keyTimes: '0;1',
        calcMode: 'linear',
        dur: dur,
        begin: '0s',
        repeatCount: 'indefinite',
        fill: 'freeze',
      }) +
      '<g transform="translate(' + P.WECHAT_BODY_WIDTH + ' ' + y + ')">' +   // 内层：定位
      '<foreignObject x="0" y="0" width="' + w + '" height="' +
      Math.round((item.size || size) * 2) + '">' +
      bubble +
      '</foreignObject>' +
      '</g>' +
      '</g>';
  }).join('');

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    width: P.WECHAT_BODY_WIDTH,
    // height 直接写坐标系数值（画布 1:1，缩放比恒 1）：
    // viewBox 宽 = width = 677，微信缩不缩放都是 1:1。
    preserveAspectRatio: 'xMidYMin slice',
    // 底图先画（最底），弹幕后画（飘在图上）。
    children: background + body,
  });

  return svg + P.mpStyleType();
}

module.exports = danmaku;
