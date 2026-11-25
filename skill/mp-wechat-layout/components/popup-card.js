// 弹出海报 / 点击返回（popup-card）—— 底层盖着，点一下弹出来，点返回区收回去。
//
// 平台对照：调研 §五#3「点击弹窗（弹出海报）」、135「弹出/返回」。
// 典型用法：封面上一张海报，点热区弹出大图/长图，看完点「返回」收回。
//
// ── 结构：嵌套两层 <g>，各管一件事 ──
//
//   <svg>
//     底层：封面（不透明 rect + 封面内容）——始终铺着，被弹窗层盖住
//     <g>  ← 弹窗层 P（opacity 动画：0 → 1）
//       <animate opacity 0;0;1  begin=click  restart=never/>   ← 管「弹出」
//       <g>  ← 弹窗内容 Q（opacity 动画：1 → 0）
//         <animate opacity 1;1;0  begin=click  restart=never/> ← 管「返回」
//         <rect 弹窗底板（不透明）/>
//         <foreignObject>弹窗内容</foreignObject>
//         <rect 返回热区（透明）/>                              ← 在 Q 内
//       </g>
//       <rect 触发热区（透明，弹出后缩成 0×0）/>                ← 在 P 内、Q 外
//     </g>
//   </svg>
//
// 触发热区放在 P 的**最后**（画在最上）——它必须盖得住 Q 的满屏内容，
// 否则封面态的点击落进 Q 的子树，弹出与返回一起触发（见下面「为什么必须嵌套」）。
//
// ── 为什么必须嵌套（SMIL 的 click 归属规则）──
//
// `<animate>` 只被「**它父元素的子树内**的点击」触发（事件沿祖先链冒泡）。
// 于是：
//   · 点触发热区（在 P 内、Q 外）→ 触发 P 的弹出动画，**不**触发 Q 的返回动画 ✓
//   · 点返回热区（在 Q 内）→ 触发 Q 的返回动画，也冒泡到 P（P 已冻住，无感）✓
// 把两个热区放在同一个 <g> 里就分不开了——点哪个都会同时触发两条动画。
//
// ── 已知限制（平台限制，不是没做）──
//
// **收回后无法再次弹出。** SMIL 没有「反向播放」：`fill="freeze" 的动画一旦
// 走完就永久停在终值，`restart="always"` 能让它重跑，但重跑会把 P 的 opacity
// 打回 0 再升上来——返回那一刻 P 和 Q 同时在中点，乘积约 0.25，肉眼能看到
// 一次闪烁。两害相权取「不闪」，所以 P 用 restart="never"：
// 弹出 → 返回 → 到底。要再次弹出只能刷新页面。
// （真机上这些海报类组件大多也是一次性的。）
'use strict';

const P = require('../lib/primitives.js');
const T = require('../lib/tokens.js');

function popupCard(props) {
  props = props || {};
  const height = props.height || 800;
  const dur = P.fmtSec(props.dur === undefined ? T.motion.dur.switch : props.dur);
  const coverBg = props.coverBg === undefined ? T.color.night.bg : props.coverBg;
  const coverColor = props.coverColor === undefined ? T.color.night.ink : props.coverColor;
  const coverSize = props.coverSize === undefined ? T.type.title.size : props.coverSize;
  const popupBg = props.popupBg === undefined ? T.color.paper.bg : props.popupBg;
  const popupColor = props.popupColor === undefined ? T.color.paper.ink : props.popupColor;
  const popupSize = props.popupSize === undefined ? T.type.lead.size : props.popupSize;
  const pad = props.pad === undefined ? T.space['2xl'] : props.pad;
  const times = '0;0.3;1';
  const splines = P.splines(T.motion.curve.inOut, 2);
  const easing = { calcMode: 'spline', keyTimes: times, keySplines: splines };
  const begin = P.beginOf(props);

  const coverLines = props.coverLines || [];
  if (!coverLines.length) {
    throw new Error('popup-card: coverLines 不能为空（封面层是点击热区）');
  }
  const popupLines = props.popupLines || [];

  // 底层：封面。始终铺着，被弹窗层盖住。
  //
  // ★ 底色合并进 section，不用独立 <rect> ★（2026-10-31 真机反馈
  // 「翻牌卡片没有字」）：真机上 foreignObject 的内容会被同级的 SVG 图形
  // 盖住/丢弃，只剩纯色块。文字与底色放进同一个 section 就没有可盖它的图形。
  // 底层：封面。底色 rect + 原生 SVG 文字（2026-10-31：viewBox svg 里
  // foreignObject 的 HTML 子元素在真机上被丢弃，只剩背景色——文字改原生
  // SVG <text>，与参考文章同款）。
  const cover =
    '<rect x="0" y="0" width="' + P.WECHAT_BODY_WIDTH + '" height="' + height +
    '" style="fill:' + coverBg + '"></rect>' +
    P.centeredTextLines({
      lines: coverLines, size: coverSize, fill: coverColor,
      boxW: P.WECHAT_BODY_WIDTH, boxH: height, gap: T.space.sm,
    });

  // 弹窗内容（Q 里面那一层）：底板 rect + 原生 SVG 文字 + 返回热区。
  const popupInner =
    '<rect x="0" y="0" width="' + P.WECHAT_BODY_WIDTH + '" height="' + height +
    '" style="fill:' + popupBg + '"></rect>' +
    P.centeredTextLines({
      lines: popupLines, size: popupSize, fill: popupColor,
      boxW: P.WECHAT_BODY_WIDTH, boxH: height, gap: T.space.sm,
    }) +
    // 返回热区：铺满，且自带 height/width → 0 的子动画。
    // 与 layer-reveal 同一个理由：opacity 淡到 0 的元素**仍然挡住点击**，
    // 不把热区失效掉，收回去的弹窗会继续吞掉封面的点击。
    '<rect x="0" y="0" width="' + P.WECHAT_BODY_WIDTH + '" height="' + height + '" fill="' + T.color.media + '" opacity="0">' +
    P.smilAnimate(Object.assign({
      attributeName: 'height',
      values: height + ';' + height + ';0',
      dur: dur, begin: begin, fill: 'freeze', restart: 'never',
    }, easing)) +
    P.smilAnimate(Object.assign({
      attributeName: 'width',
      values: P.WECHAT_BODY_WIDTH + ';' + P.WECHAT_BODY_WIDTH + ';0',
      dur: dur, begin: begin, fill: 'freeze', restart: 'never',
    }, easing)) +
    '</rect>';

  // 弹窗层 P：opacity 0 → 1（弹出）。
  //
  // ★ base opacity="0" 必须写 ★
  // `<animate begin="click">` 在点击**之前**不产生任何值，元素显示的是基值。
  // 不写基值的话，弹窗层初始就是可见的——封面被盖住，整个组件一开始就是展开态。
  //
  // ★ 触发热区必须是 P 的**最后一个子元素** ★（2026-11-05 阶段一修复）
  //   旧结构把热区放在 Q 之前：Q 的满屏内容画在它上面 → 封面态的点击落进
  //   Q 的子树 → 弹出与返回两条动画一起触发 → 观感「点了没反应」。
  //   放到 Q 之后（画在最上）才盖得住 Q 的内容，点击才会命中热区本身。
  //
  // ★ 弹出后热区自己缩成 0×0 ★
  //   热区画在最上，弹窗打开后它会挡住 Q 里的返回热区（返回热区在 Q 内、
  //   画在更下层）→ 返回点不动。所以热区在触发的同时把宽高收到 0
  //   （与 layer-reveal / popup 的返回热区同一手法：opacity 淡到 0 的元素
  //   **仍然挡点击**，靠缩到 0 才真的失效）。缩到 0 之后点击落到 Q 的
  //   内容上 → 触发 Q 的返回动画 ✓
  const popupLayer =
    '<g opacity="0">' +
    P.smilAnimate(Object.assign({
      attributeName: 'opacity',
      values: '0;0;1',
      dur: dur, begin: begin, fill: 'freeze', restart: 'never',
    }, easing)) +
    // 弹窗内容 Q：opacity 1 → 0（返回）。
    '<g>' +
    P.smilAnimate(Object.assign({
      attributeName: 'opacity',
      values: '1;1;0',
      dur: dur, begin: begin, fill: 'freeze', restart: 'never',
    }, easing)) +
    popupInner +
    '</g>' +
    // 触发热区：铺满，在 P 内、Q 外 → 只触发弹出，不触发返回。
    '<rect x="0" y="0" width="' + P.WECHAT_BODY_WIDTH + '" height="' + height + '" fill="' + T.color.media + '" opacity="0">' +
    P.smilAnimate(Object.assign({
      attributeName: 'height',
      values: height + ';' + height + ';0',
      dur: dur, begin: begin, fill: 'freeze', restart: 'never',
    }, easing)) +
    P.smilAnimate(Object.assign({
      attributeName: 'width',
      values: P.WECHAT_BODY_WIDTH + ';' + P.WECHAT_BODY_WIDTH + ';0',
      dur: dur, begin: begin, fill: 'freeze', restart: 'never',
    }, easing)) +
    '</rect>' +
    '</g>';

  const svg = P.svg({
    viewBox: '0 0 ' + P.WECHAT_BODY_WIDTH + ' ' + height,
    width: P.WECHAT_BODY_WIDTH,
    // height 直接写坐标系数值（画布 1:1，缩放比恒 1）：
    // viewBox 宽 = width = 677，微信缩不缩放都是 1:1。
    preserveAspectRatio: 'xMidYMin slice',
    // 封面先画（底层），弹窗层后画（上层）。
    children: cover + popupLayer,
  });

  return svg + P.mpStyleType();
}

module.exports = popupCard;
